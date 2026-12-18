import { mesFinanceiroValido, validarBackup } from "./finance-core.js?_release=1.1.40";

// Only complete, server-sourced snapshots without local writes can settle a queue.
export const snapshotConfirmed = (metadata) => metadata?.fromCache === false && metadata?.hasPendingWrites === false;
export const unicodeWellFormed = (text) => typeof text === "string" && [...text].every((char) => {
    const code = char.codePointAt(0); return code < 0xD800 || code > 0xDFFF;
});
export const validSyncIdentity = (id) => typeof id === "string" && !!id.trim() && id.length <= 128 && unicodeWellFormed(id);
export function recordEntityKey(entry) {
    return [...new TextEncoder().encode(`${entry.month}/${entry.type}/${entry.id}`)]
        .map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
export function inspectRemoteKeys(records) {
    const seen = new Set(), duplicates = [], mismatches = [];
    for (const item of records) {
        if (!item || typeof item !== "object") { mismatches.push(null); continue; }
        const key = recordEntityKey(item);
        if (seen.has(key)) duplicates.push(key);
        seen.add(key);
        if (typeof item._docId !== "string" || item._docId !== key) mismatches.push(key);
    }
    return { duplicates, mismatches };
}

export function validConflictRecord(item, { remote = false } = {}) {
    if (!item || typeof item !== "object" || Array.isArray(item)
        || !mesFinanceiroValido(item.month) || !["receitas", "despesas"].includes(item.type)
        || typeof item.id !== "string" || !item.id.trim() || typeof item.deleted !== "boolean") return false;
    if (remote && (typeof item.revision !== "string" || !item.revision || item.revision.length > 128 || !validTimestamp(item.updatedAt))) return false;
    if (item.deleted) return !Object.hasOwn(item, "record");
    if (!item.record || typeof item.record !== "object" || Array.isArray(item.record) || item.record.id !== item.id) return false;
    if (Object.keys(item.record).some((key) => !["id", "nome", "valor", "serie", "categoria", "pago", "fixa", "parcela", "recebido"].includes(key))) return false;
    if (item.record.recebido !== undefined && (item.type !== "receitas" || typeof item.record.recebido !== "boolean")) return false;
    if (item.record.serie != null && (typeof item.record.serie !== "string" || item.record.serie.length > 128)
        || item.record.categoria !== undefined && (typeof item.record.categoria !== "string" || item.record.categoria.length > 40)) return false;
    return validarBackup({ versao: 3, meses: { [item.month]: {
        receitas: item.type === "receitas" ? [item.record] : [],
        despesas: item.type === "despesas" ? [item.record] : []
    } } });
}

const canonical = (value) => Array.isArray(value) ? value.map(canonical)
    : value && typeof value === "object" ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])])) : value;
const json = (value) => JSON.stringify(canonical(value));
export const jsonCanonico = json;
export const recordsEquivalent = (a, b) => json(a) === json(b);

// Validate the complete transport model. Financial equivalence below excludes the
// device theme; the original theme and concurrency metadata remain intact.
// Keep revisions/timestamps on the original objects
// for optimistic concurrency; never normalize or rewrite persisted conflicts.
export function functionalSettings(settings) {
    if (!settings || typeof settings !== "object" || !Array.isArray(settings.categories)) return null;
    const value = { version: settings.version, categories: [...settings.categories].sort(),
        theme: settings.theme, budgets: settings.budgets };
    if (!validateRemoteSettings({ ...value, revision: "functional", updatedAt: { seconds: 0, nanoseconds: 0 } })) return null;
    return canonical(value);
}
export function settingsEquivalent(a, b) {
    if (a === null && b === null) return true;
    const left = functionalSettings(a), right = functionalSettings(b);
    return left !== null && right !== null && json({ ...left, theme: null }) === json({ ...right, theme: null });
}

export function readSyncMetadata(storage, uid) {
    chaveLocalConta(uid);
    let value;
    try {
        const raw = storage.getItem(`controleFinanceiro:sync:${uid}`);
        value = raw === null ? {} : JSON.parse(raw);
    } catch { throw new Error("Não foi possível ler a fila local. O conteúdo existente foi preservado."); }
    if (!value || typeof value !== "object" || Array.isArray(value)
        || value.outbox !== undefined && (!Array.isArray(value.outbox) || value.outbox.some((op) =>
            !op || typeof op.id !== "string" || !op.id || typeof op.entityKey !== "string" || !op.entityKey
            || !validConflictRecord(op.value) || op.entityKey !== recordEntityKey(op.value)
            || op.baseRevision !== null && (typeof op.baseRevision !== "string" || !op.baseRevision)))
        || value.conflicts !== undefined && !Array.isArray(value.conflicts)) {
        throw new Error("A fila local contém dados inválidos. A sincronização foi pausada sem sobrescrever o conteúdo.");
    }
    return value;
}

export function conflictEntityKey(conflict) {
    if (conflict?.kind === "settings") return null;
    const item = conflict?.operation?.value || (conflict?.local?.month ? conflict.local : conflict);
    return item?.month && item?.type && item?.id ? recordEntityKey(item) : null;
}
export function equivalentConflict(a, b) {
    if (!a || !b) return false;
    if (a.kind === 'settings' || b.kind === 'settings') return a.kind === b.kind
        && settingsEquivalent(a.local, b.local) && settingsEquivalent(a.remote, b.remote);
    const id = a.operationId || a.operation?.id;
    return recordsEquivalent(a, b) || Boolean(id && id === (b.operationId || b.operation?.id)
        && recordsEquivalent(a.remote, b.remote));
}
export function pendingConflictCount(queue) {
    const pending = [];
    for (const item of queue.conflicts || []) if (!queue.conflictDecisions?.some(decision => decision.status !== 'confirmed' && equivalentConflict(decision.conflict, item))
        && !pending.some(other => equivalentConflict(item, other))) pending.push(item);
    return pending.length;
}
export function blockedConflictKeys(conflicts = [], reviewed = null) {
    const reviewedId = reviewed?.operationId || reviewed?.operation?.id;
    return new Set(conflicts.filter(item => !reviewed || !(recordsEquivalent(item, reviewed)
        || reviewedId && (item.operationId || item.operation?.id) === reviewedId)).map(conflictEntityKey).filter(Boolean));
}

export function createSyncSessionGuard() {
    let current = 0;
    return {
        begin() { current += 1; return current; },
        current() { return current; },
        isCurrent(session) { return session === current; },
        invalidate() { current += 1; }
    };
}

const safeMoney = (value) => typeof value === "number" && Number.isFinite(value)
    && value >= 0 && value <= 2 ** 44 && Math.round(value * 100) <= (2 ** 44) * 100;
const validTimestamp = (value) => !!value && Number.isInteger(value.seconds) && Number.isInteger(value.nanoseconds)
    && value.seconds >= 0 && value.nanoseconds >= 0 && value.nanoseconds < 1_000_000_000;

export const acknowledgementError = (code = 'sync/ack-unverifiable') => Object.assign(new Error(code === 'sync/invalid-ack'
    ? 'Comprovante divergente; operação pendente preservada para recuperação.'
    : 'Não foi possível comprovar a aplicação. Operação preservada; reveja a confirmação ou baixe o histórico.'), { code });

// A receipt carrying the complete local payload is immutable proof that the
// operation was applied, even if the current document was edited or deleted
// afterwards. A legacy receipt without that payload is not such proof, so it
// still requires the current document to be exactly this operation.
export function verifyAppliedAcknowledgement(operation, receipt, current) {
    if (!receipt || receipt.status !== 'applied' || !validTimestamp(receipt.createdAt)
        || Object.keys(receipt).some(key => !['status', 'createdAt', 'local'].includes(key))) throw acknowledgementError('sync/invalid-ack');
    const hasLocal = Object.hasOwn(receipt, 'local');
    if (hasLocal) {
        const local = receipt.local;
        if (!local || typeof local !== 'object' || Array.isArray(local)
            || Object.keys(local).some(key => !['entityKey', 'baseRevision', 'value'].includes(key))
            || local.entityKey !== operation.entityKey || local.baseRevision !== operation.baseRevision
            || !Object.hasOwn(local, 'value') || !recordsEquivalent(local.value, operation.value)) throw acknowledgementError('sync/invalid-ack');
    } else if (operation.id !== operationId(operation.entityKey, operation.baseRevision, operation.value)) throw acknowledgementError();
    if (current && current.revision === operation.id) {
        const { revision, updatedAt, ...value } = current;
        if (!validConflictRecord(current, { remote: true }) || !validSyncIdentity(current.id)
            || Object.keys(value).some(key => !['month', 'type', 'id', 'record', 'deleted'].includes(key))
            || recordEntityKey(current) !== operation.entityKey || !recordsEquivalent(value, operation.value)
            || !validTimestamp(updatedAt) || receipt.createdAt.seconds !== updatedAt.seconds
            || receipt.createdAt.nanoseconds !== updatedAt.nanoseconds) throw acknowledgementError('sync/invalid-ack');
        return { acknowledged: true, duplicate: true, revision: operation.id };
    }
    if (!hasLocal) throw acknowledgementError();
    if (current && (!validConflictRecord(current, { remote: true }) || !validSyncIdentity(current.id)
        || Object.keys(current).some(key => !['month', 'type', 'id', 'record', 'deleted', 'revision', 'updatedAt'].includes(key))
        || recordEntityKey(current) !== operation.entityKey)) throw acknowledgementError('sync/invalid-ack');
    // Superseded by a later edit/deletion: report the current revision so
    // remoteRevisions never regresses to this older operation.
    return { acknowledged: true, duplicate: true, superseded: true, revision: current?.revision || operation.id };
}

export function acknowledgementJournalKey(uid, operation) {
    const generation = operation.generation || 'legacy';
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(uid || '') || typeof operation.id !== 'string' || !operation.id || operation.id.length > 128
        || !/^[A-Za-z0-9_-]{1,128}$/.test(generation)) throw new Error('Identidade de recuperação inválida');
    return `restore-recovery:${uid}:ack-${generation}:${encodeURIComponent(operation.id)}`;
}

// An intact conflict document proves the operation was recorded as a
// conflict, even if the remote record changed again afterwards. The caller
// resolves against the current remote state, never the stale snapshot.
export function verifyConflictAcknowledgement(operation, receipt, conflict, current) {
    if (!conflict) throw acknowledgementError();
    if (!receipt || receipt.status !== 'conflict' || !validTimestamp(receipt.createdAt)
        || Object.keys(receipt).some(key => !['status', 'createdAt'].includes(key))
        || conflict.operationId !== operation.id || conflict.entityKey !== operation.entityKey
        || !recordsEquivalent(conflict.local, operation.value) || !validTimestamp(conflict.createdAt)
        || conflict.createdAt.seconds !== receipt.createdAt.seconds || conflict.createdAt.nanoseconds !== receipt.createdAt.nanoseconds
        || conflict.remote !== null && (!validConflictRecord(conflict.remote, { remote: true }) || recordEntityKey(conflict.remote) !== operation.entityKey)) throw acknowledgementError('sync/invalid-ack');
    if (current && (!validConflictRecord(current, { remote: true }) || !validSyncIdentity(current.id)
        || Object.keys(current).some(key => !['month', 'type', 'id', 'record', 'deleted', 'revision', 'updatedAt'].includes(key))
        || recordEntityKey(current) !== operation.entityKey)) throw acknowledgementError('sync/invalid-ack');
    return { acknowledged: true, duplicate: true, conflict: true, remote: current || null };
}
const validBudgetMap = (value) => value && typeof value === "object" && !Array.isArray(value)
    && Object.keys(value).length <= 1000
    && Object.entries(value).every(([category, amount]) => category.trim().length > 0
        && category.length <= 40 && safeMoney(amount));

export function validateRemoteSettings(settings) {
    if (settings === null) return true;
    if (!settings || typeof settings !== "object" || Array.isArray(settings)
        || Object.keys(settings).some((key) => !["version", "categories", "theme", "budgets", "revision", "updatedAt"].includes(key))
        || ![2, 3].includes(settings.version)
        || !Array.isArray(settings.categories) || settings.categories.length > 1000
        || settings.categories.some((category) => typeof category !== "string" || !category.trim() || category.length > 40)
        || new Set(settings.categories).size !== settings.categories.length
        || !["claro", "escuro", "rosa", "floresta", "pangolim"].includes(settings.theme)
        || typeof settings.revision !== "string" || !settings.revision || settings.revision.length > 128
        || !validTimestamp(settings.updatedAt)) return false;
    const budgets = settings.budgets;
    if (!budgets || typeof budgets !== "object" || Array.isArray(budgets)
        || Object.keys(budgets).some((key) => !["padrao", "meses"].includes(key))
        || !validBudgetMap(budgets.padrao) || Object.keys(budgets.padrao).some((category) => !settings.categories.includes(category)) || !budgets.meses || typeof budgets.meses !== "object"
        || Array.isArray(budgets.meses) || Object.entries(budgets.meses).some(([month, map]) => !mesFinanceiroValido(month)
            || !validBudgetMap(map) || Object.keys(map).some(category => !settings.categories.includes(category)))) return false;
    return true;
}

export function mergeRemoteSettings(state, settings) {
    if (!validateRemoteSettings(settings)) return { valid: false, state };
    if (settings === null) return { valid: true, state };
    return { valid: true, state: { ...state, categorias: settings.categories, tema: state.tema, orcamentos: settings.budgets } };
}

// Active record: {month,type,id,record,deleted:false,revision,updatedAt}.
// Tombstone: {month,type,id,deleted:true,revision,updatedAt}; record is forbidden.
export function validRemoteTombstone(item) {
    const allowed = ["month", "type", "id", "deleted", "revision", "updatedAt", "_docId", "hasPendingWrites"];
    return !!item && Object.keys(item).every((key) => allowed.includes(key)) && item.deleted === true && typeof item.month === "string"
        && mesFinanceiroValido(item.month)
        && typeof item.id === "string" && item.id.length > 0 && item.id.length <= 128
        && ["receitas", "despesas"].includes(item.type)
        && typeof item.revision === "string" && item.revision.length > 0 && item.revision.length <= 128
        && validTimestamp(item.updatedAt) && !Object.hasOwn(item, "record")
        && (item._docId === undefined || typeof item._docId === "string")
        && (item.hasPendingWrites === undefined || typeof item.hasPendingWrites === "boolean");
}

export function reconcileRemoteConflicts(localConflicts, remoteConflicts) {
    const merged = [...(Array.isArray(localConflicts) ? localConflicts : [])];
    const resolved = new Set((remoteConflicts || []).filter((item) => item?.resolved === true).map((item) => item.operationId));
    const unresolved = merged.filter((item) => !resolved.has(item?.operationId || item?.operation?.id));
    const unresolvedKeys = new Set(unresolved.map((item) => item?.operationId || item?.operation?.id).filter(Boolean));
    for (const item of remoteConflicts || []) {
        if (!item || item.resolved === true || typeof item.operationId !== "string" || !item.operationId
            || typeof item.entityKey !== "string" || !item.entityKey
            || !item.local || typeof item.local !== "object" || Array.isArray(item.local)
            || item.remote !== null && (!item.remote || typeof item.remote !== "object" || Array.isArray(item.remote))) continue;
        if (unresolvedKeys.has(item.operationId)) {
            const index = unresolved.findIndex((entry) => (entry?.operationId || entry?.operation?.id) === item.operationId);
            const existing = unresolved[index];
            unresolved[index] = { ...existing, kind: existing.kind || "concurrent-change", operationId: item.operationId,
                entityKey: item.entityKey, operation: existing.operation || { id: item.operationId, entityKey: item.entityKey, value: item.local },
                local: existing.local || item.local, remote: item.remote, createdAt: item.createdAt, source: "firestore" };
            continue;
        }
        unresolved.push({ kind: "concurrent-change", operationId: item.operationId, entityKey: item.entityKey,
            operation: { id: item.operationId, entityKey: item.entityKey, value: item.local },
            local: item.local, remote: item.remote, createdAt: item.createdAt, source: "firestore" });
        unresolvedKeys.add(item.operationId);
    }
    return unresolved;
}

export function validateRemoteConflicts(items) {
    if (!Array.isArray(items)) return null;
    const validTimestampShape = (value) => validTimestamp(value);
    for (const item of items) {
        if (!item || typeof item.operationId !== "string" || !item.operationId || item.operationId.length > 128
            || typeof item.entityKey !== "string" || !item.entityKey || item.entityKey.length > 512
            || !item.local || typeof item.local !== "object" || Array.isArray(item.local)
            || item.remote !== null && (!item.remote || typeof item.remote !== "object" || Array.isArray(item.remote))
            || !validTimestampShape(item.createdAt)
            || (item._docId !== undefined && item._docId !== item.operationId)) return null;
        if (!validConflictRecord(item.local) || item.remote && (!validConflictRecord(item.remote, { remote: true })
            || item.remote.month !== item.local.month || item.remote.type !== item.local.type || item.remote.id !== item.local.id)) return null;
        if (item.resolved === true) {
            if (!["local", "remote", "both"].includes(item.resolution) || !validTimestampShape(item.resolvedAt)) return null;
        } else if (Object.hasOwn(item, "resolved") || Object.hasOwn(item, "resolution") || Object.hasOwn(item, "resolvedAt")) return null;
    }
    return items;
}

export const chaveLocalConta = (uid) => {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(uid || "")) throw new TypeError("UID inválido");
    return `controleFinanceiro:v3:uid:${uid}`;
};
export const caminhoConta = (uid, collection, id) => {
    if (!/^(records|settings|operations|conflicts|meta)$/.test(collection)) throw new TypeError("Coleção inválida");
    return `users/${encodeURIComponent(uid)}/${collection}/${encodeURIComponent(id)}`;
};

export function registrosFinanceiros(state) {
    const result = [];
    for (const [month, data] of Object.entries(state?.meses || {})) {
        if (!mesFinanceiroValido(month)) continue;
        for (const type of ["receitas", "despesas"]) {
            for (const record of data?.[type] || []) if (record?.id) result.push({ month, type, id: record.id, record });
        }
    }
    return result;
}

export function signature(record) {
    const r = record.record;
    const amount = Math.round(Number(r.valor) * 100);
    const relevant = record.type === "receitas"
        ? [record.month, record.type, r.nome?.trim().toLocaleLowerCase(), amount, r.serie || null, Boolean(r.recebido)]
        : [record.month, record.type, r.nome?.trim().toLocaleLowerCase(), amount, r.categoria || "Outros", Boolean(r.pago), Boolean(r.fixa), r.parcela || null, r.serie || null];
    return JSON.stringify(relevant);
}

export function combinarRegistros(local, remoto, { deduplicarExatos = false } = {}) {
    const merged = new Map(remoto.map((entry) => [`${entry.month}/${entry.type}/${entry.id}`, structuredClone(entry)]));
    const conflitos = [];
    const possiveisDuplicatas = [];
    const remoteSignatures = new Map(remoto.map((entry) => [signature(entry), entry]));
    for (const item of local) {
        const key = `${item.month}/${item.type}/${item.id}`;
        const sameId = merged.get(key);
        if (sameId) {
            if (json(sameId.record) !== json(item.record)) {
                const id = `local-${operationId(key, null, item.record)}`;
                const preserved = { ...structuredClone(item), id, record: { ...structuredClone(item.record), id } };
                merged.set(`${item.month}/${item.type}/${preserved.id}`, preserved);
                conflitos.push({ kind: "same-id", local: item, remote: sameId, preserved });
            }
            continue;
        }
        const candidate = remoteSignatures.get(signature(item));
        if (candidate) {
            possiveisDuplicatas.push({ local: item, remote: candidate });
            if (deduplicarExatos) continue;
        }
        merged.set(key, structuredClone(item));
    }
    return { records: [...merged.values()], conflitos, possiveisDuplicatas };
}

export function operationId(entityKey, baseRevision, value) {
    const text = `${entityKey}|${baseRevision || "new"}|${json(value)}`;
    const hashes = [2166136261, 2246822519, 3266489917, 668265263];
    const primes = [16777619, 3266489917, 668265263, 2246822519];
    for (let i = 0; i < text.length; i += 1) for (let lane = 0; lane < hashes.length; lane += 1) {
        hashes[lane] = Math.imul(hashes[lane] ^ (text.charCodeAt(i) + lane * 31), primes[lane]);
    }
    return hashes.map((hash) => (hash >>> 0).toString(16).padStart(8, "0")).join("") + text.length.toString(16).padStart(8, "0");
}

export function makeOperation(entityKey, value, baseRevision = null) {
    return { id: operationId(entityKey, baseRevision, value), entityKey, value: structuredClone(value), baseRevision, state: "pending" };
}

export function revisionMatches(current, expected) {
    return (current?.revision || null) === (expected || null);
}

export function applyRemoteRecord(state, item) {
    const next = structuredClone(state);
    next.meses ||= {};
    next.meses[item.month] ||= { receitas: [], despesas: [] };
    const records = next.meses[item.month][item.type];
    const index = records.findIndex(({ id }) => id === item.id);
    if (item.deleted) { if (index >= 0) records.splice(index, 1); }
    else if (index >= 0) records[index] = structuredClone(item.record);
    else records.push(structuredClone(item.record));
    return next;
}

export function createSyncQueue(storage, uid) {
    const key = `controleFinanceiro:sync:${uid}`;
    const read = () => structuredClone(storage.get(key) || { enabled: true, outbox: [], conflicts: [], lastConfirmed: null, initialized: false });
    const write = (value) => { if (storage.set(key, value) === false) throw new Error("Não foi possível persistir a fila de sincronização."); };
    return {
        state: read,
        enqueue(operation) {
            const current = read();
            if (!current.outbox.some((entry) => entry.id === operation.id)) current.outbox.push(operation);
            write(current);
            return current;
        },
        acknowledge(id, confirmedAt = new Date().toISOString()) {
            const current = read(); current.outbox = current.outbox.filter((entry) => entry.id !== id);
            current.lastConfirmed = confirmedAt; write(current); return current;
        },
        addConflict(conflict) {
            const current = read(), id = conflict.operation?.id || conflict.operationId;
            if (!id || !current.conflicts.some((entry) => (entry.operation?.id || entry.operationId) === id)) current.conflicts.push(conflict);
            write(current); return current;
        }
    };
}

export function coalesceOutbox(existing, candidates = [], settledEntityKeys = []) {
    const candidatesByEntity = new Map(candidates.map((candidate) => [candidate.entityKey, candidate]));
    const settled = new Set(settledEntityKeys);
    const result = structuredClone(existing || []).filter((operation) =>
        candidatesByEntity.has(operation.entityKey) || !settled.has(operation.entityKey)
    );
    for (const candidate of candidates) {
        const index = result.findIndex((operation) => operation.entityKey === candidate.entityKey);
        if (index >= 0) {
            const baseRevision = result[index].baseRevision;
            result[index] = { ...structuredClone(candidate), baseRevision,
                id: operationId(candidate.entityKey, baseRevision, candidate.value) };
        }
        else result.push(structuredClone(candidate));
    }
    return result;
}

export async function flushSyncQueue(uid, storage, commit, now = () => new Date().toISOString(), { confirm = true, isCurrent = () => true, canSend = () => true } = {}) {
    const queue = createSyncQueue(storage, uid);
    for (const operation of queue.state().outbox) {
        if (!isCurrent()) break;
        if (!canSend(operation)) continue;
        const result = await commit(uid, operation);
        if (result?.acknowledged !== true) throw new Error("A operação não recebeu confirmação do servidor.");
        if (result?.conflict) queue.addConflict({ kind: "concurrent-change", operation, remote: result.remote || null });
        queue.acknowledge(operation.id, confirm && !result.conflict ? now() : queue.state().lastConfirmed);
    }
    return queue.state();
}

export function migrationBackup(state, storage, uid) {
    const key = `controleFinanceiro:sync-backup:${uid}`;
    if (storage.get?.(key)) return key;
    if (!storage.set(key, structuredClone(state))) throw new Error("Não foi possível guardar o backup anterior à migração.");
    return key;
}

// Navigating an empty month changes only the view, not the financial snapshot.
export function financialStatesEquivalent(a,b) {
    const compact = value => ({...value, meses:Object.fromEntries(Object.entries(value?.meses || {}).filter(([,month]) => month.receitas?.length || month.despesas?.length))});
    return recordsEquivalent(compact(a),compact(b));
}
