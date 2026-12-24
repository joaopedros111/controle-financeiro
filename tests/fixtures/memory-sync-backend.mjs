// In-memory test doubles for the live synchronizer and atomic service.
// Only SDK I/O and local persistence are modeled; business rules run in the
// real modules. Replaces the former experimental-vault fixtures.
import { normalizarEstado, validarBackup } from '../../finance-core.js';
import { financeSettings } from '../../automatic-sync-policy.js';
import { AutomaticFinanceSync } from '../../automatic-finance-sync.js';
import { ServicoFinanceiroAtomico } from '../../financial-atomic-service.js';
import { withFinanceGenerations } from '../../finance-generation-transport.js';
import { makeOperation, recordEntityKey, validConflictRecord, functionalSettings, operationId } from '../../sync-core.js';

export const owner = { projectId: 'demo-memory-sync', uid: 'synthetic-memory-A' };
export const month = '2026-11';

export function documents(uid = owner.uid) {
    const state = normalizarEstado({ versao: 3, categorias: ['Casa'], meses: { [month]: { receitas: [], despesas: [] } } });
    return { [`estado:${uid}`]: { revisao: 0, dados: state }, [`fila:${uid}`]: { generation: 'legacy', initialized: true, automaticPolicyInitialized: true,
        outbox: [], conflicts: [], remoteRevisions: {}, attempted: {}, recoveryKeys: [], settingsBaseline: financeSettings(state), automaticSettingsDirty: false } };
}

// Simulated remote protocol; never initializes an SDK or performs network I/O.
export function syntheticRemote() {
    const accounts = new Map(); let failure = null, lost = false;
    function state(o) {
        if (!o.projectId.startsWith('demo-') || !o.uid.startsWith('synthetic-')) throw new Error('Synthetic owner required');
        const key = JSON.stringify([o.projectId, o.uid]);
        if (!accounts.has(key)) accounts.set(key, { records: new Map(), receipts: new Map(), settings: null, writes: 0 });
        return accounts.get(key);
    }
    function preflight() { if (failure) { const code = failure; failure = null; throw Object.assign(new Error('Synthetic server rejection'), { code }); } }
    function deliver(result) { if (lost) { lost = false; throw Object.assign(new Error('Synthetic lost ACK'), { code: 'unavailable' }); } return structuredClone(result); }
    function replay(s, op) { const receipt = s.receipts.get(op.id); if (!receipt) return null; if (receipt.payload !== JSON.stringify(op)) throw new Error('Divergent idempotency payload'); return receipt.result; }
    return {
        failNext(code = 'unavailable') { failure = code; }, loseNextAck() { lost = true; },
        async commit(o, op) {
            preflight(); const s = state(o);
            if (!validConflictRecord(op.value) || recordEntityKey(op.value) !== op.entityKey) throw new Error('Invalid operation');
            const prior = replay(s, op); if (prior) return deliver(prior);
            const remote = s.records.get(op.entityKey), conflict = (remote?.revision || null) !== (op.baseRevision || null) || remote?.deleted && !op.value.deleted;
            const result = { acknowledged: true, conflict: !!conflict, revision: conflict ? remote?.revision || null : op.id, ...(conflict ? { remote: remote || null } : {}) };
            if (!conflict) { s.records.set(op.entityKey, { ...structuredClone(op.value), revision: op.id }); s.writes++; }
            s.receipts.set(op.id, { payload: JSON.stringify(op), result: structuredClone(result) }); return deliver(result);
        },
        async commitSettings(o, op) {
            preflight(); const s = state(o), value = functionalSettings(op.value); if (!value) throw new Error('Invalid settings');
            const prior = replay(s, op); if (prior) return deliver(prior);
            const conflict = (s.settings?.revision || null) !== (op.baseRevision || null);
            const result = { acknowledged: true, conflict, revision: conflict ? s.settings.revision : op.id, ...(conflict ? { remote: structuredClone(s.settings) } : {}) };
            if (!conflict) { s.settings = { ...value, revision: op.id }; s.writes++; }
            s.receipts.set(op.id, { payload: JSON.stringify(op), result: structuredClone(result) }); return deliver(result);
        },
        inspect(o) { const s = state(o); return structuredClone({ records: [...s.records], receipts: [...s.receipts], settings: s.settings, writes: s.writes }); }
    };
}

export function contractClient(o) {
    const remote = syntheticRemote(), data = new Map(); let chain = Promise.resolve(), failed = false;
    const stamp = { seconds: 100, nanoseconds: 0 }, snap = key => ({ exists: () => data.has(key), data: () => structuredClone(data.get(key)), metadata: { fromCache: false, hasPendingWrites: false } });
    const children = key => [...data].filter(([p]) => p.startsWith(key + '/') && !p.slice(key.length + 1).includes('/'));
    const sdk = {
        doc: (...p) => p.filter(x => typeof x === 'string').join('/'), collection: (...p) => p.filter(x => typeof x === 'string').join('/'),
        getDocFromServer: async k => snap(k), getDocsFromServer: async k => { const docs = children(k).map(([p]) => ({ id: p.split('/').at(-1), data: () => structuredClone(data.get(p)) })); return { docs, size: docs.length, metadata: { fromCache: false, hasPendingWrites: false } }; },
        onSnapshot: () => () => {}, serverTimestamp: () => stamp, Timestamp: { now: () => stamp },
        runTransaction(_db, callback) {
            const pending = chain.then(async () => {
                const writes = []; const result = await callback({ get: async k => snap(k), set: (k, v) => writes.push([k, structuredClone(v)]), update: (k, v) => writes.push([k, { ...data.get(k), ...structuredClone(v) }]) });
                if (failed && writes.length) { failed = false; throw Object.assign(new Error('Synthetic interruption'), { code: 'unavailable' }); }
                writes.forEach(([k, v]) => data.set(k, v)); return result;
            }); chain = pending.catch(() => {}); return pending;
        }
    };
    const guard = uid => { if (uid !== o.uid) throw new Error('Synthetic owner mismatch'); };
    const history = new Map();
    const legacy = {
        async list(uid) { guard(uid); return remote.inspect(o).records.map(([key, value]) => ({ ...value, _docId: key, updatedAt: stamp })); },
        async getSettings(uid) { guard(uid); const s = remote.inspect(o).settings; return s ? { ...s, updatedAt: stamp } : null; },
        async listConflicts(uid) { guard(uid); return []; },
        async commit(uid, op) { guard(uid); return remote.commit(o, op); },
        async saveSettings(uid, value, baseRevision, canWrite) { guard(uid); if (!canWrite()) throw new Error('Session changed'); return remote.commitSettings(o, { id: operationId('settings', baseRevision, value), value, baseRevision }); },
        async saveAutomaticHistory(uid, item) { guard(uid); history.set(item.id, structuredClone(item)); return { acknowledged: true }; },
        async listAutomaticHistory(uid) { guard(uid); return [...history.values()]; },
        async resolveConflict(uid) { guard(uid); return true; },
        listen: () => () => {}, listenSettings: () => () => {}, listenConflicts: () => () => {}
    };
    return { client: withFinanceGenerations(legacy, {}, guard, sdk), remote, failRestore() { failed = true; } };
}

// Shared in-memory document store; two sessions over one store model two tabs.
export function memoryStore(initial = {}) {
    const docs = new Map(Object.entries(structuredClone(initial)));
    let chain = Promise.resolve();
    return {
        docs,
        transact(keys, fn) {
            const run = chain.then(() => {
                const rows = new Map(keys.map(k => [k, structuredClone(docs.get(k) ?? null)]));
                const changed = fn(rows);
                if (!(changed instanceof Map)) throw new Error('Transaction callback must return a Map');
                for (const [k, v] of changed) docs.set(k, structuredClone(v));
                return new Map([...changed].map(([k, v]) => [k, structuredClone(v)]));
            });
            chain = run.catch(() => {}); return run;
        }
    };
}

export function memorySession(o, store) {
    const uid = o.uid;
    const owned = key => key === `estado:${uid}` || key === `fila:${uid}` || [`restore-recovery:${uid}:`, `snapshot:${uid}:`, `conflicts:${uid}:`].some(p => key.startsWith(p));
    const fail = code => { throw Object.assign(new Error('Synthetic session access rejected.'), { code }); };
    let sync = null, active = true;
    const db = Object.freeze({
        async ler(key) {
            if (!active) fail('persistence/cancelled');
            if (typeof key !== 'string' || !owned(key)) fail('owner-mismatch');
            const syncSession = sync?.session;
            const value = structuredClone(store.docs.get(key) ?? null);
            if (sync && sync.session !== syncSession) fail('persistence/cancelled');
            return value;
        },
        alterarDocumentos(keys, fn) {
            const ids = Array.isArray(keys) ? [...keys] : keys, syncSession = sync?.session;
            if (!active) fail('persistence/cancelled');
            if (!Array.isArray(ids) || !ids.length || new Set(ids).size !== ids.length || ids.some(k => typeof k !== 'string' || !owned(k))) fail('invalid-input');
            return store.transact(ids, rows => {
                if (!active || (sync && sync.session !== syncSession)) fail('persistence/cancelled');
                const changed = fn(rows);
                if (!(changed instanceof Map) || changed.size !== ids.length || ids.some(k => !changed.has(k) || changed.get(k) == null)) fail('invalid-input');
                if (!active || (sync && sync.session !== syncSession)) fail('persistence/cancelled');
                return changed;
            });
        },
        async alterar(key, fn) { return (await db.alterarDocumentos([key], rows => { rows.set(key, fn(rows.get(key))); return rows; })).get(key); }
    });
    const service = new ServicoFinanceiroAtomico(db, validarBackup, q => !!q && Array.isArray(q.outbox) && Array.isArray(q.conflicts) && (q.generation === undefined || typeof q.generation === 'string'));
    return Object.freeze({
        db, service, owner: o,
        isCurrent: () => active,
        documents: () => structuredClone(Object.fromEntries(store.docs)),
        close() { active = false; sync?.stop(); },
        attachSync(options) {
            if (sync) fail('already-exists');
            const client = new Proxy(options.client, { get(target, name) {
                const method = Reflect.get(target, name);
                if (typeof method !== 'function') return method;
                if (name === 'authenticatedUser') return () => { const user = method.call(target); return user?.uid === uid ? user : null; };
                if (name === 'onUser') return callback => method.call(target, user => { if (active) callback(user?.uid === uid ? user : null); });
                if (String(name).startsWith('listen')) return (...args) => method.apply(target, args);
                return async (...args) => {
                    if (!active) fail('persistence/cancelled');
                    if (name !== 'ready' && args[0] !== uid) fail('owner-mismatch');
                    const syncSession = sync?.session, result = await method.apply(target, args);
                    if (!active || (sync && sync.session !== syncSession)) fail('persistence/cancelled');
                    if (['commit', 'saveSettings', 'saveAutomaticHistory'].includes(name)
                        && !(name === 'saveSettings' && result?.conflict === true)
                        && result?.acknowledged !== true) fail('sync/invalid-ack');
                    return result;
                };
            } });
            sync = new AutomaticFinanceSync({ ...options, client, db, service, readLegacy: () => ({ estado: 'ausente' }), storageBlocked: () => !active });
            return sync;
        }
    });
}

export async function edit(h, fn, settingsIntent = false) {
    const base = (await h.session.db.ler(`estado:${h.owner.uid}`)).dados, desired = structuredClone(base); fn(desired.meses[month], desired);
    return h.session.service.aplicarEdicao(h.owner.uid, base, desired, (changes, q) => changes.map(value => {
        const key = recordEntityKey(value), prior = q.outbox.filter(o => o.entityKey === key).at(-1);
        return makeOperation(key, value, prior && q.attempted?.[prior.id] ? prior.id : q.remoteRevisions?.[key] || null);
    }), (q, state) => { if (settingsIntent) { q.automaticSettingsDirty = true; q.automaticSettingsValue = financeSettings(state); } }, () => h.session.isCurrent(), (await h.session.db.ler(`fila:${h.owner.uid}`)).generation);
}
export const income = (h, id = 'synthetic-memory-income') => edit(h, m => m.receitas.push({ id, nome: 'SYNTHETIC MEMORY INCOME', valor: 123.45, recebido: false }));
