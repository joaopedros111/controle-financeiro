import { initializeApp } from "firebase/app";
import { snapshotConfirmed, validConflictRecord, recordEntityKey, validSyncIdentity, unicodeWellFormed } from "./sync-core.js";
import { initializeAuth, browserPopupRedirectResolver, GoogleAuthProvider, browserLocalPersistence, indexedDBLocalPersistence, browserSessionPersistence, signInWithPopup, getRedirectResult, onAuthStateChanged, signOut } from "firebase/auth";
import { initializeFirestore, persistentLocalCache, persistentMultipleTabManager, memoryLocalCache, collection, doc, getDocFromServer, getDocsFromServer, onSnapshot, serverTimestamp, setDoc, waitForPendingWrites } from "firebase/firestore";

// Cliente Firebase do único caminho de sincronização (recordsV2/settingsV3).
// O modelo antigo (records/settingsV2/operations/conflicts, outbox, recibos
// e CAS) foi removido na 1.1.43; as coleções antigas no Firestore ficam
// como arquivo e não são lidas nem escritas aqui.

// Check only a unique probe owned by this call; never remove an Auth or financial key.
function verificarPersistenciaAuth() {
    const key = '__controle_financeiro_auth_probe__' + Date.now() + '-' + Math.random();
    let persistenceStorage;
    try {
        persistenceStorage = localStorage;
        persistenceStorage.setItem(key, key);
        if (persistenceStorage.getItem(key) !== key) throw new Error('Storage unavailable');
    } catch {
        throw Object.assign(new Error('O navegador bloqueou a persistencia da sessao. Permita o armazenamento e tente novamente.'), { code: 'auth/web-storage-unsupported' });
    } finally {
        try { persistenceStorage?.removeItem(key); } catch { /* Probe cleanup only. */ }
    }
}

export function criarFirebaseSync(config, runtime = {}) {
    // Optional SDK construction only. Data methods stay real.
    const allowed = ['createApp', 'createAuth', 'createFirestore', 'checkAuthPersistence', 'getRedirectResult'];
    if (!runtime || typeof runtime !== 'object' || Array.isArray(runtime) || Object.entries(runtime).some(([key, value]) => !allowed.includes(key) || typeof value !== 'function')) throw new TypeError('Runtime Firebase inválido.');
    const checkAuthPersistence = runtime.checkAuthPersistence || verificarPersistenciaAuth;
    const readRedirect = runtime.getRedirectResult;
    const app = (runtime.createApp || initializeApp)(config);
    checkAuthPersistence();
    // Local storage is the definitive first choice. Legacy backends remain in
    // the SDK hierarchy for session recovery, without switching persistence in ready().
    // initializeAuth reuses identical options and rejects incompatible prior initialization.
    const auth = (runtime.createAuth || initializeAuth)(app, {
        persistence: [browserLocalPersistence, indexedDBLocalPersistence, browserSessionPersistence],
        popupRedirectResolver: browserPopupRedirectResolver
    });
    const ensureUser = (uid) => { if (auth.currentUser?.uid !== uid) throw new Error("Conta não corresponde ao usuário autenticado."); };
    const provider = new GoogleAuthProvider();
    let db;
    if (runtime.createFirestore) db = runtime.createFirestore(app);
    else {
        // A fila offline durável é a do próprio SDK. Sem IndexedDB
        // utilizável, cai para memória e o estado local continua sendo a
        // cópia de trabalho; nada é publicado às cegas por causa disso.
        try {
            db = initializeFirestore(app, { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) });
        } catch (cause) {
            console.warn('Cache persistente indisponível, usando memória.', cause?.code || cause?.name || 'unknown');
            db = initializeFirestore(app, { localCache: memoryLocalCache() });
        }
    }
    return {
        protocolVersion: 2,
        async ready() {
            await auth.authStateReady();
            checkAuthPersistence();
            try { await (readRedirect || getRedirectResult)(auth); }
            catch (error) {
                if (globalThis.navigator?.onLine !== false || error?.code !== "auth/network-request-failed") throw error;
            }
            return auth.currentUser;
        },
        onUser: (callback) => onAuthStateChanged(auth, callback),
        // Called directly from the click gesture: do not await initialization here.
        login: () => signInWithPopup(auth, provider),
        logout: () => signOut(auth),
        authenticatedUser: () => auth.currentUser,
        // Snapshot confirmado pelo servidor para a revisão de fontes locais
        // antigas (account-local-migration): lê recordsV2/settingsV3 e
        // devolve no formato que a análise de migração espera. Somente
        // leitura; nunca escreve nas coleções antigas.
        async localMigrationSnapshot(uid) {
            ensureUser(uid);
            const [recordsSnap, settingsSnap] = await Promise.all([
                getDocsFromServer(collection(db, 'users', uid, 'recordsV2')),
                getDocFromServer(doc(db, 'users', uid, 'settingsV3', 'finance'))
            ]);
            ensureUser(uid);
            if (!snapshotConfirmed(recordsSnap.metadata) || !snapshotConfirmed(settingsSnap.metadata)) {
                throw Object.assign(new Error('Snapshot ainda não confirmado pelo servidor.'), { code: 'unavailable' });
            }
            const records = recordsSnap.docs.filter((entry) => {
                // Documento malformado é ignorado como no sync, em vez de
                // invalidar a revisão inteira com revision "undefined".
                const value = entry.data();
                return value && validConflictRecord(value) && validSyncIdentity(value.id)
                    && entry.id === recordEntityKey(value)
                    && Number.isSafeInteger(value.updatedAtMs) && value.updatedAtMs >= 0;
            }).map((entry) => {
                const value = entry.data();
                const record = { month: value.month, type: value.type, id: value.id,
                    deleted: value.deleted === true,
                    revision: String(value.updatedAtMs), updatedAt: value.updatedAt,
                    _docId: entry.id, hasPendingWrites: entry.metadata.hasPendingWrites };
                if (!record.deleted) record.record = value.record;
                return record;
            });
            let settings = null;
            if (settingsSnap.exists()) {
                const value = settingsSnap.data();
                if (!value || !Array.isArray(value.categories) || typeof value.theme !== 'string'
                    || !value.budgets || typeof value.budgets !== 'object'
                    || !Number.isSafeInteger(value.updatedAtMs) || value.updatedAtMs < 0)
                    throw Object.assign(new Error('Configurações remotas inválidas.'), { code: 'sync/invalid-remote' });
                settings = { version: 3, categories: value.categories, theme: value.theme,
                    budgets: value.budgets, revision: String(value.updatedAtMs),
                    updatedAt: value.updatedAt };
            }
            return { uid, generation: 'recordsV2', protocol: 2, records, settings,
                conflicts: [], metadata: { fromCache: false, hasPendingWrites: false } };
        },
        listenRecordsV2(uid, callback, failure) {
            ensureUser(uid);
            return onSnapshot(collection(db, 'users', uid, 'recordsV2'), { includeMetadataChanges: true },
                (snapshot) => callback(snapshot.docs.map((entry) => ({ ...entry.data(), _docId: entry.id,
                    hasPendingWrites: entry.metadata.hasPendingWrites })), snapshot.metadata), failure);
        },
        writeRecordV2(uid, entityKey, value) {
            ensureUser(uid);
            if (!value || typeof value !== 'object' || Array.isArray(value)
                || Object.keys(value).some((key) => !['month', 'type', 'id', 'record', 'deleted', 'updatedAtMs'].includes(key))
                || !validConflictRecord(value) || !validSyncIdentity(value.id)
                || entityKey !== recordEntityKey(value)
                || !Number.isSafeInteger(value.updatedAtMs) || value.updatedAtMs < 0 || value.updatedAtMs > 4102444800000) {
                throw new TypeError('Documento recordsV2 inválido; os dados locais foram preservados.');
            }
            return setDoc(doc(db, 'users', uid, 'recordsV2', entityKey), { ...value, updatedAt: serverTimestamp() });
        },
        listenSettingsV3(uid, callback, failure) {
            ensureUser(uid);
            return onSnapshot(doc(db, 'users', uid, 'settingsV3', 'finance'), { includeMetadataChanges: true },
                (snapshot) => callback(snapshot.exists() ? snapshot.data() : null, snapshot.metadata), failure);
        },
        writeSettingsV3(uid, value) {
            ensureUser(uid);
            const budgets = value?.budgets;
            if (!value || typeof value !== 'object' || Array.isArray(value)
                || Object.keys(value).some((key) => !['version', 'categories', 'theme', 'budgets', 'updatedAtMs'].includes(key))
                || value.version !== 3
                || !Array.isArray(value.categories) || value.categories.length > 1000
                || value.categories.some((name) => typeof name !== 'string' || !name.trim() || name.length > 40 || !unicodeWellFormed(name))
                || new Set(value.categories).size !== value.categories.length
                || !['claro', 'escuro', 'rosa', 'floresta', 'pangolim'].includes(value.theme)
                || !budgets || typeof budgets !== 'object' || Array.isArray(budgets)
                || Object.keys(budgets).some((key) => !['padrao', 'meses'].includes(key))
                || !Number.isSafeInteger(value.updatedAtMs) || value.updatedAtMs < 0 || value.updatedAtMs > 4102444800000) {
                throw new TypeError('Configurações settingsV3 inválidas; os dados locais foram preservados.');
            }
            return setDoc(doc(db, 'users', uid, 'settingsV3', 'finance'), { ...value, updatedAt: serverTimestamp() });
        },
        waitForPendingWrites() {
            return waitForPendingWrites(db);
        }
    };
}
