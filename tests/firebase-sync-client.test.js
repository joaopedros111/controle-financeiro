import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { snapshotConfirmed, recordEntityKey, validConflictRecord, validSyncIdentity, unicodeWellFormed } from "../sync-core.js";

const source = (await readFile(new URL("../firebase-sync-entry.js", import.meta.url), "utf8"))
    .replace(/^import .*;\r?\n/gm, "").replace("export function criarFirebaseSync", "function criarFirebaseSync");

// The production factory and transaction callbacks run unchanged; SDK I/O is local.
function harness() {
    const data = new Map(), listeners = [], auth = { currentUser: { uid: "alice" }, authStateReady: async()=>{} };
    const stamp = { seconds: 10, nanoseconds: 0 };
    const snapshot = (key) => {
        const present = data.has(key), value = structuredClone(data.get(key));
        return { exists: () => present, data: () => structuredClone(value), metadata: { fromCache: false, hasPendingWrites: false } };
    };
    let lock = Promise.resolve(), failWrite = false;
    const context = vm.createContext({ snapshotConfirmed, validConflictRecord, recordEntityKey, validSyncIdentity, unicodeWellFormed, console,
        initializeApp: () => ({}), initializeAuth: (_app,options) => { context.authOptions=options; return auth; }, GoogleAuthProvider: class {},
        browserLocalPersistence: {type:'LOCAL'}, indexedDBLocalPersistence: {type:'LOCAL-IDB'}, browserSessionPersistence: {type:'SESSION'}, browserPopupRedirectResolver: {},
        localStorage: {setItem:(k,v)=>data.set(k,v),getItem:k=>data.get(k)??null,removeItem:k=>data.delete(k)},
        initializeFirestore: (_app, options) => { context.firestoreOptions = options; return {}; },
        memoryLocalCache: () => ({ memory: true }),
        persistentLocalCache: (options) => ({ persistent: options }),
        persistentMultipleTabManager: () => ({ multiTab: true }),
        waitForPendingWrites: async () => { context.aguardouPendentes = true; },
        doc: (...parts) => parts.filter((part) => typeof part === "string").join("/"),
        collection: (...parts) => parts.filter((part) => typeof part === "string").join("/"),
        getDocFromServer: async (key) => snapshot(key),
        getDocsFromServer: async (key) => {
            const docs = [...data].filter(([path]) => path.startsWith(key + "/") && !path.slice(key.length + 1).includes("/"))
                .map(([path, value]) => ({ id: path.split("/").at(-1), data: () => structuredClone(value), metadata: { hasPendingWrites: false } }));
            return { metadata: { fromCache: false, hasPendingWrites: false }, docs, size: docs.length };
        },
        setDoc: async (key, value) => { if (failWrite) { failWrite = false; throw new Error("write unavailable"); } data.set(key, structuredClone(value)); },
        onSnapshot: (key, options, callback) => { assert.equal(options.includeMetadataChanges, true); const entry = { key, callback }; listeners.push(entry); return () => { entry.stopped = true; }; },
        serverTimestamp: () => stamp, Timestamp: { now: () => stamp },
    });
    vm.runInContext(source, context);
    return { client: context.criarFirebaseSync({}), context, data, listeners, auth,
        failNextWrite: () => { failWrite = true; } };
}
const value = (valor = 10) => ({ month: "2026-10", type: "receitas", id: "r1", record: { id: "r1", nome: "Receita", valor }, deleted: false });

test("Auth persistido continua acessível quando redirect falha somente por estar offline", async () => {
    const h = harness(); h.context.browserLocalPersistence = {};
    h.context.setPersistence = async () => {};
    h.context.navigator = { onLine: false };
    h.context.getRedirectResult = async () => { throw Object.assign(new Error("offline"), { code: "auth/network-request-failed" }); };
    assert.equal((await h.client.ready()).uid, "alice");
});

test('Google popup success preserves existing session and does not use redirect', async()=>{
    const h=harness();let calls=0;h.context.signInWithPopup=async auth=>{calls++;return {user:auth.currentUser};};
    h.context.signInWithRedirect=()=>{throw new Error('unexpected redirect');};
    assert.equal((await h.client.login()).user.uid,'alice');assert.equal(calls,1);
});
for(const code of ['auth/popup-closed-by-user','auth/popup-blocked','auth/network-request-failed']) test('Google popup propagates '+code+' without clearing session',async()=>{
    const h=harness();h.context.signInWithPopup=async()=>{throw Object.assign(new Error(code),{code});};
    await assert.rejects(h.client.login(),error=>error.code===code);assert.equal(h.auth.currentUser.uid,'alice');assert.equal(h.data.size,0);
});
test('ready restores existing session even when no redirect result exists',async()=>{
    const h=harness();h.context.setPersistence=async()=>{};h.context.browserLocalPersistence={};h.context.getRedirectResult=async()=>null;
    assert.equal((await h.client.ready()).uid,'alice');
});

 test('Auth bootstrap declares one consistent hierarchy and preserves browser popup resolver',()=>{
  const h=harness(),options=h.context.authOptions;
  assert.equal(options.persistence[0],h.context.browserLocalPersistence);
  assert.equal(options.persistence[1],h.context.indexedDBLocalPersistence);
  assert.equal(options.persistence[2],h.context.browserSessionPersistence);
  assert.equal(options.popupRedirectResolver,h.context.browserPopupRedirectResolver);
  assert.equal(h.data.size,0,'probe leaves no keys');
 });
 test('ready waits for restored Auth without changing its persistence',async()=>{
  const h=harness();let release,redirectCalls=0;h.auth.authStateReady=()=>new Promise(r=>release=r);
  h.context.setPersistence=()=>{throw new Error('late persistence switch');};
  h.context.getRedirectResult=async()=>{redirectCalls++;return null;};
  const ready=h.client.ready();await Promise.resolve();assert.equal(redirectCalls,0);
  release();assert.equal((await ready).uid,'alice');assert.equal(redirectCalls,1);
 });
 test('incompatible prior Auth initialization fails without replacing or signing out the user',()=>{
  const h=harness();h.context.initializeAuth=()=>{throw Object.assign(new Error('different options'),{code:'auth/already-initialized'});};
  assert.throws(()=>h.context.criarFirebaseSync({}),e=>e.code==='auth/already-initialized');assert.equal(h.auth.currentUser.uid,'alice');
 });
 test('unavailable local persistence fails closed before Auth bootstrap and can retry without clearing existing keys',()=>{
  const h=harness();h.data.set('existing-auth-source','preserve');let calls=0;
  const original=h.context.initializeAuth;h.context.initializeAuth=(...args)=>{calls++;return original(...args);};
  const set=h.context.localStorage.setItem;h.context.localStorage.setItem=()=>{throw new Error('blocked');};
  assert.throws(()=>h.context.criarFirebaseSync({}),e=>e.code==='auth/web-storage-unsupported');assert.equal(calls,0);assert.equal(h.data.get('existing-auth-source'),'preserve');
  h.context.localStorage.setItem=set;assert.ok(h.context.criarFirebaseSync({}));assert.equal(calls,1);
 });
 test('persistence revoked before ready prevents redirect and preserves the restored user',async()=>{
  const h=harness();let redirects=0;h.context.getRedirectResult=async()=>{redirects++;};
  h.context.localStorage.setItem=()=>{throw new Error('blocked');};
  await assert.rejects(h.client.ready(),e=>e.code==='auth/web-storage-unsupported');assert.equal(redirects,0);assert.equal(h.auth.currentUser.uid,'alice');
 });


test('recordsV2/settingsV3: cache persistente sempre ativo, sem transação nem métodos legados', async () => {
    const h = harness();
    assert.equal(h.context.firestoreOptions.localCache.persistent.tabManager.multiTab, true);
    for (const legacy of ['list', 'getSettings', 'saveSettings', 'listen', 'listenSettings',
        'listenConflicts', 'resolveConflict', 'commit', 'saveAutomaticHistory',
        'listAutomaticHistory', 'verifyOperation'])
        assert.equal(h.client[legacy], undefined, legacy);
    const registro = { ...value(10), updatedAtMs: 5000 };
    const chave = recordEntityKey(registro);
    await h.client.writeRecordV2('alice', chave, registro);
    const gravado = structuredClone(h.data.get('users/alice/recordsV2/' + chave));
    assert.equal(gravado.updatedAtMs, 5000);
    assert.equal(gravado.record.valor, 10);
    const recebidos = [];
    const parar = h.client.listenRecordsV2('alice', docs => recebidos.push(docs));
    assert.equal(h.listeners[0].key, 'users/alice/recordsV2');
    h.listeners[0].callback({ docs: [{ id: chave, data: () => registro,
        metadata: { hasPendingWrites: false } }],
        metadata: { fromCache: false, hasPendingWrites: false } });
    assert.equal(recebidos[0][0]._docId, chave);
    parar();
    const config = { version: 3, categories: ['Casa'], budgets: { padrao: {}, meses: {} },
        theme: 'claro', updatedAtMs: 6000 };
    await h.client.writeSettingsV3('alice', config);
    assert.equal(structuredClone(h.data.get('users/alice/settingsV3/finance')).updatedAtMs, 6000);
    await assert.rejects(async () => h.client.writeRecordV2('bob', chave, registro), /autenticado/);
});

test('localMigrationSnapshot lê recordsV2/settingsV3 do servidor no formato da migração', async () => {
    const h = harness();
    const registro = { ...value(10), updatedAtMs: 5000, updatedAt: { seconds: 5, nanoseconds: 0 } };
    const lapide = { month: '2026-10', type: 'despesas', id: 'd1', deleted: true,
        updatedAtMs: 7000, updatedAt: { seconds: 7, nanoseconds: 0 } };
    h.data.set('users/alice/recordsV2/' + recordEntityKey(registro), registro);
    h.data.set('users/alice/recordsV2/' + recordEntityKey(lapide), lapide);
    h.data.set('users/alice/settingsV3/finance', { version: 3, categories: ['Casa'],
        budgets: { padrao: { Casa: 0.29 }, meses: {} }, theme: 'claro', updatedAtMs: 6000 });
    const snapshot = await h.client.localMigrationSnapshot('alice');
    assert.equal(snapshot.generation, 'recordsV2');
    assert.equal(snapshot.records.length, 2);
    assert.equal(snapshot.records.find(r => r.id === 'r1').revision, '5000');
    assert.equal(snapshot.records.find(r => r.id === 'd1').deleted, true);
    assert.equal(snapshot.settings.categories[0], 'Casa');
    assert.equal(snapshot.settings.revision, '6000');
    assert.equal(snapshot.conflicts.length, 0);
    assert.equal(snapshot.metadata.fromCache, false);
    await assert.rejects(h.client.localMigrationSnapshot('bob'), /autenticado/);
});

// Só as regras publicadas têm recordsV2/settingsV3; as de integridade são
// candidatas do modelo antigo e negam essas coleções.
for (const rulesFile of ['firestore.rules']) test(`cliente de produção recordsV2/settingsV3: ${rulesFile}`, {
    skip: !process.env.FIRESTORE_EMULATOR_HOST && "Requires Firestore Emulator"
}, async () => {
    const sdk = await import("firebase/firestore");
    const { initializeTestEnvironment } = await import("@firebase/rules-unit-testing");
    const [host, port] = process.env.FIRESTORE_EMULATOR_HOST.split(":");
    assert.match(host, /^(127\.0\.0\.1|localhost)$/, "Somente o Emulator local pode receber os testes.");
    const rules = await readFile(new URL(`../${rulesFile}`, import.meta.url), "utf8");
    const env = await initializeTestEnvironment({ projectId: rulesFile === 'firestore.rules' ? 'demo-sync-client-contract' : 'demo-sync-client-integrity', firestore: { host, port: Number(port), rules } });
    await env.clearFirestore();
    const dependencies = { ...sdk, snapshotConfirmed, validConflictRecord, recordEntityKey, validSyncIdentity, unicodeWellFormed,
        initializeApp: () => ({}), initializeAuth: () => ({ currentUser: { uid: "alice" } }), GoogleAuthProvider: class {},
        browserLocalPersistence: {},indexedDBLocalPersistence:{},browserSessionPersistence:{},browserPopupRedirectResolver:{},
        localStorage: {setItem(k,v){this[k]=v;},getItem(k){return this[k]??null;},removeItem(k){delete this[k];}},
        initializeFirestore: () => env.authenticatedContext("alice").firestore(),
        memoryLocalCache: () => ({}), persistentLocalCache: () => ({}), persistentMultipleTabManager: () => ({}) };
    const factory = Function(...Object.keys(dependencies), `${source}\nreturn criarFirebaseSync;`)(...Object.values(dependencies));
    try {
        const client = factory({});
        const registro = { ...value(10), updatedAtMs: 5000 };
        await client.writeRecordV2('alice', recordEntityKey(registro), registro);
        await client.writeSettingsV3('alice', { version: 3, categories: ['Casa'],
            budgets: { padrao: {}, meses: {} }, theme: 'claro', updatedAtMs: 6000 });
        const recebidos = await new Promise((resolve, reject) => {
            const parar = client.listenRecordsV2('alice', docs => {
                if (docs.length) { parar(); resolve(docs); }
            }, reject);
        });
        assert.equal(recebidos[0].record.valor, 10);
        const config = await new Promise((resolve, reject) => {
            const parar = client.listenSettingsV3('alice', value => {
                if (value) { parar(); resolve(value); }
            }, reject);
        });
        assert.equal(config.theme, 'claro');
        await assert.rejects(async () => client.writeRecordV2('bob', recordEntityKey(registro), registro), /autenticado/);
    } finally { await env.cleanup(); }
});
