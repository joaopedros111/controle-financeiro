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
