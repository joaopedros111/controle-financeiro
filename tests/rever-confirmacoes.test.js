import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// Exercise the published reverConfirmacoes method with local stubs: one
// failure must not abort verification of the remaining operations.
const source = readFileSync(new URL('../published-site/automatic-finance-sync.js', import.meta.url), 'utf8');
const start = source.indexOf('    async reverConfirmacoes() {');
const end = source.indexOf('\n    async resumeRestore', start);
assert.ok(start >= 0 && end > start, 'reverConfirmacoes não encontrado');
const method = source.slice(start, end);

function controller({ failIds = new Set() } = {}) {
    const context = { error: (code, message) => Object.assign(new Error(message), { code }) };
    vm.createContext(context);
    const holder = vm.runInContext(`({ ${method.trim()} })`, context);
    const ops = [{ id: 'op-1' }, { id: 'op-2' }, { id: 'op-3' }];
    const queue = { outbox: ops, ackUnverifiable: { 'op-1': 'sync/ack-unverifiable', 'op-2': 'sync/ack-unverifiable', 'op-3': 'sync/ack-unverifiable' } };
    const concluded = [], requested = [];
    const session = { uid: 'alice', permanent: true };
    Object.assign(holder, {
        session, online: true,
        current: (s) => s === session,
        assertRemote: () => {},
        network: (_s, fn) => fn(),
        request: (delay) => requested.push(delay),
        emitState: () => {},
        db: { ler: async () => ({ dados: {}, revisao: 1 }) },
        client: { verifyOperation: async (_uid, op) => {
            if (failIds.has(op.id)) throw Object.assign(new Error('Não foi possível comprovar a aplicação.'), { code: 'sync/ack-unverifiable' });
            return { acknowledged: true, duplicate: true, revision: op.id };
        } },
        service: {
            preservarIntencoes: async () => queue,
            concluirOperacao: async (_uid, op) => { concluded.push(op.id); },
            lerFila: async () => queue
        }
    });
    return { holder, concluded, requested, session };
}

test('reverConfirmacoes conclui as que passam mesmo com uma falha no meio', async () => {
    const { holder, concluded, requested, session } = controller({ failIds: new Set(['op-2']) });
    await assert.rejects(holder.reverConfirmacoes(), (cause) => {
        assert.equal(cause.code, 'sync/ack-unverifiable');
        assert.equal(cause.failures, 1);
        return true;
    });
    assert.deepEqual(concluded, ['op-1', 'op-3']);
    assert.equal(session.permanent, false);
    assert.deepEqual(requested, [0]);
});

test('reverConfirmacoes sem falhas conclui todas e dispara o ciclo', async () => {
    const { holder, concluded, requested } = controller();
    await holder.reverConfirmacoes();
    assert.deepEqual(concluded, ['op-1', 'op-2', 'op-3']);
    assert.deepEqual(requested, [0]);
});

// Assisted resolution (1.1.41): a missing receipt proven never-applied is
// resolved on the explicit user action instead of blocking the queue.
function resolutionController({ ops, ack, verify, commit }) {
    const context = { error: (code, message) => Object.assign(new Error(message), { code }) };
    vm.createContext(context);
    const holder = vm.runInContext(`({ ${method.trim()} })`, context);
    const queue = { outbox: ops, ackUnverifiable: ack };
    const concluded = [], archived = [], resent = [], requested = [];
    const session = { uid: 'alice', permanent: true };
    Object.assign(holder, {
        session, online: true,
        current: (s) => s === session,
        assertRemote: () => {},
        network: (_s, fn) => fn(() => true),
        request: (delay) => requested.push(delay),
        emitState: () => {},
        db: { ler: async () => ({ dados: {}, revisao: 1 }) },
        client: { verifyOperation: verify, commit: commit && (async (_uid, op) => { resent.push(op.id); return commit(op); }) },
        service: {
            preservarIntencoes: async () => queue,
            concluirOperacao: async (_uid, op) => { concluded.push(op.id); },
            arquivarOperacaoSuperada: async (_uid, op, successor) => { archived.push([op.id, successor.id]); },
            lerFila: async () => queue
        }
    });
    return { holder, concluded, archived, resent, requested };
}
const missingReceipt = async (_uid, _op, options) => {
    if (options?.allowPending) return { pending: true };
    throw Object.assign(new Error('Não foi possível comprovar a aplicação.'), { code: 'sync/ack-unverifiable' });
};

test('ambígua superada por pendente da mesma entidade/base é arquivada, sem reenvio', async () => {
    const old = { id: 'op-old', entityKey: 'k1', baseRevision: 'base-1' };
    const newer = { id: 'op-new', entityKey: 'k1', baseRevision: 'base-1' };
    const other = { id: 'op-other', entityKey: 'k2', baseRevision: null };
    const { holder, concluded, archived, resent, requested } = resolutionController({
        ops: [newer, old, other],
        ack: { 'op-old': 'sync/ack-unverifiable' },
        verify: missingReceipt,
        commit: async () => ({ acknowledged: true })
    });
    await holder.reverConfirmacoes();
    assert.deepEqual(archived, [['op-old', 'op-new']]);
    assert.deepEqual(resent, []);
    assert.deepEqual(concluded, []);
    assert.deepEqual(requested, [0]);
});

test('ambígua sem sucessora é reenviada pelo commit e concluída', async () => {
    const op = { id: 'op-solo', entityKey: 'k1', baseRevision: null };
    const chained = { id: 'op-chained', entityKey: 'k1', baseRevision: 'op-solo' };
    const { holder, concluded, archived, resent } = resolutionController({
        ops: [op, chained],
        ack: { 'op-solo': 'sync/ack-unverifiable' },
        verify: missingReceipt,
        commit: async () => ({ acknowledged: true, revision: 'op-solo' })
    });
    await holder.reverConfirmacoes();
    assert.deepEqual(resent, ['op-solo']);
    assert.deepEqual(concluded, ['op-solo']);
    assert.deepEqual(archived, []);
});

test('recibo divergente (invalid-ack) continua preservado, sem prova nem reenvio', async () => {
    const op = { id: 'op-bad', entityKey: 'k1', baseRevision: null };
    let proofs = 0;
    const { holder, concluded, archived, resent } = resolutionController({
        ops: [op],
        ack: { 'op-bad': 'sync/invalid-ack' },
        verify: async (_uid, _op, options) => {
            if (options?.allowPending) proofs++;
            throw Object.assign(new Error('Comprovante divergente; intenção local preservada.'), { code: 'sync/invalid-ack' });
        },
        commit: async () => ({ acknowledged: true })
    });
    await assert.rejects(holder.reverConfirmacoes(), (cause) => cause.code === 'sync/invalid-ack');
    assert.equal(proofs, 0);
    assert.deepEqual(resent, []);
    assert.deepEqual(archived, []);
    assert.deepEqual(concluded, []);
});

test('falha no reenvio preserva a operação e resume a falha', async () => {
    const op = { id: 'op-solo', entityKey: 'k1', baseRevision: null };
    const { holder, concluded, resent } = resolutionController({
        ops: [op],
        ack: { 'op-solo': 'sync/ack-unverifiable' },
        verify: missingReceipt,
        commit: async () => { throw Object.assign(new Error('Não foi possível comprovar a aplicação.'), { code: 'sync/ack-unverifiable' }); }
    });
    await assert.rejects(holder.reverConfirmacoes(), (cause) => cause.code === 'sync/ack-unverifiable' && cause.failures === 1);
    assert.deepEqual(resent, ['op-solo']);
    assert.deepEqual(concluded, []);
});

// The published archiving method itself: transactional, journal kept,
// successor untouched, and it refuses when the successor is gone.
const serviceSource = readFileSync(new URL('../published-site/financial-atomic-service.js', import.meta.url), 'utf8');
const archiveStart = serviceSource.indexOf('    async arquivarOperacaoSuperada(');
const archiveEnd = serviceSource.indexOf('\n    async enviarFila', archiveStart);
assert.ok(archiveStart >= 0 && archiveEnd > archiveStart, 'arquivarOperacaoSuperada não encontrado');
const archiveMethod = serviceSource.slice(archiveStart, archiveEnd);

function archiveService(queue) {
    const docs = new Map([['fila:alice', queue]]);
    const context = {
        copy: (value) => structuredClone(value),
        recordsEquivalent: (a, b) => JSON.stringify(a) === JSON.stringify(b),
        acknowledgementJournalKey: (uid, op) => `restore-recovery:${uid}:ack-${op.id}`,
        acknowledgementError: (code = 'sync/ack-unverifiable') => Object.assign(new Error('ack'), { code })
    };
    vm.createContext(context);
    const holder = vm.runInContext(`({ ${archiveMethod.trim()} })`, context);
    Object.assign(holder, {
        validarFila: () => true,
        coordenarSettings: (_uid, fn) => fn(),
        db: { alterarDocumentos: async (keys, fn) => {
            const selected = new Map(keys.map(key => [key, docs.has(key) ? structuredClone(docs.get(key)) : null]));
            const result = fn(selected);
            for (const [key, value] of result) docs.set(key, value);
            return result;
        } }
    });
    return { holder, docs };
}

test('arquivarOperacaoSuperada remove só a ambígua e preserva diário e sucessora', async () => {
    const old = { id: 'op-old', entityKey: 'k1', baseRevision: null, generation: 'gen1', value: { valor: 50 } };
    const newer = { id: 'op-new', entityKey: 'k1', baseRevision: null, generation: 'gen1', value: { valor: 100 } };
    const queue = { generation: 'gen1', outbox: [newer, old], conflicts: [],
        ackUnverifiable: { 'op-old': 'sync/ack-unverifiable' }, attempted: { 'op-old': true }, ackJournalKeys: [] };
    const { holder, docs } = archiveService(queue);
    const result = await holder.arquivarOperacaoSuperada('alice', old, newer);
    assert.deepEqual(result.outbox.map(op => op.id), ['op-new']);
    assert.deepEqual(result.ackUnverifiable, {});
    assert.deepEqual(result.attempted, {});
    const journal = docs.get('restore-recovery:alice:ack-op-old');
    assert.equal(journal.status, 'archived');
    assert.equal(journal.reason, 'superseded-by-pending-operation');
    assert.equal(journal.supersededBy, 'op-new');
    assert.deepEqual(journal.operation, old);
});

test('arquivarOperacaoSuperada recusa sem sucessora válida na fila', async () => {
    const old = { id: 'op-old', entityKey: 'k1', baseRevision: null, generation: 'gen1', value: { valor: 50 } };
    const queue = { generation: 'gen1', outbox: [old], conflicts: [],
        ackUnverifiable: { 'op-old': 'sync/ack-unverifiable' }, ackJournalKeys: [] };
    const { holder, docs } = archiveService(queue);
    await assert.rejects(
        holder.arquivarOperacaoSuperada('alice', old, { id: 'op-new', entityKey: 'k1', baseRevision: null }),
        (cause) => cause.code === 'sync/ack-unverifiable');
    assert.deepEqual(docs.get('fila:alice').outbox.map(op => op.id), ['op-old']);
});
