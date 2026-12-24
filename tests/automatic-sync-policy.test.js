import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizarEstado } from '../finance-core.js';
import { makeOperation, recordEntityKey } from '../sync-core.js';
import { transientSyncError, captureRejectedLocalEdit } from '../automatic-sync-policy.js';
const row = (valor = 10) => ({ id: 'r1', nome: 'Synthetic', valor });
const entry = (revision = 'server-b', valor = 20, deleted = false) => ({ month: '2026-10', type: 'receitas', id: 'r1',
    ...(deleted ? {} : { record: row(valor) }), deleted, revision, updatedAt: { seconds: 100, nanoseconds: 0 } });
const state = (valor = 30) => normalizarEstado({ versao: 3, meses: { '2026-10': { receitas: [row(valor)], despesas: [] } } });
const queue = (operations = []) => ({ initialized: true, outbox: operations, conflicts: [], remoteRevisions: { [recordEntityKey(entry())]: 'server-a' }, lastConfirmed: null });
const op = (deleted = false) => makeOperation(recordEntityKey(entry()), { month: '2026-10', type: 'receitas', id: 'r1',
    ...(deleted ? {} : { record: row(30) }), deleted }, 'server-a');

test('transient failures retry; permanent permission/storage/validation errors remain visible', () => {
    assert.equal(transientSyncError({ code: 'unavailable' }), true);
    assert.equal(transientSyncError({ code: 'permission-denied' }), false);
    assert.equal(transientSyncError({ code: 'sync/invalid-data' }), false);
    assert.equal(transientSyncError({ code: 'QuotaExceededError' }), false);
});

test('same-browser rejected edits are recoverable and a concurrent local deletion still stages a tombstone', () => {
    const q = queue([op()]);
    captureRejectedLocalEdit(q, state(10), state(40));
    assert.equal(q.automaticHistory[0].local.proposal.record.valor, 40);
    assert.deepEqual(q.outbox, [op()]);
    const deleted = state(); deleted.meses['2026-10'].receitas = [];
    captureRejectedLocalEdit(q, state(), deleted);
    assert.equal(q.outbox.at(-1).value.deleted, true);
    assert.equal(q.outbox.at(-1).baseRevision, op().id);
});
