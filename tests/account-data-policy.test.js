import test from 'node:test';
import assert from 'node:assert/strict';
import { AccountDataPolicy, ACCOUNT_ACCESS_KEY, assertAccountAccess, confirmedForRemoval, pendingFinancialData } from '../account-data-policy.js';
import { normalizarEstado } from '../finance-core.js';
const clone = structuredClone;
const userA = { uid: 'synthetic-account-A' }, userB = { uid: 'synthetic-account-B' };
const state = () => ({ revisao: 7, dados: normalizarEstado({ meses: {}, categorias: ['Casa'], orcamentos: { padrao: { Casa: 10 }, meses: {} } }) });
const queue = () => ({ outbox: [], conflicts: [], lastConfirmed: '2026-11-05T12:00:00.000Z', confirmedRevision: 7, confirmedGeneration: 'legacy' });
function fixture() {
    const docs = new Map([[`estado:${userA.uid}`, state()], [`fila:${userA.uid}`, queue()]]), calls = [];
    let serial = Promise.resolve();
    const db = {
        ler: async key => clone(docs.get(key) ?? null),
        alterar(key, fn) { const next = serial.then(() => { const v = fn(clone(docs.get(key) ?? null)); docs.set(key, clone(v)); return clone(v); }); serial = next.catch(() => {}); return next; },
        async removerContasConfirmadas(epoch, uid) { assert.equal(uid, userA.uid); calls.push('cleanup'); assert.equal(docs.get(ACCOUNT_ACCESS_KEY).epoch, epoch); return [{ uid: userA.uid, state: state().dados }]; }
    };
    const notices = [], policy = new AccountDataPolicy(db, { storage: { setItem() {}, getItem: () => null }, onHide: () => calls.push('hide'), onNotice: x => notices.push(x) });
    return { policy, db, docs, calls, notices };
}
async function ready() { const h = fixture(); await h.policy.initialize(); await h.policy.identify(userA); return h; }

test('account deletion requires exact revision, generation, valid data and no pending evidence', () => {
    assert.equal(confirmedForRemoval(state(), queue()), true);
    for (const patch of [ { confirmedRevision: 6 }, { confirmedGeneration: 'older' }, { lastConfirmed: null }, { outbox: [{ id: 'unacked' }] }, { conflicts: [{}] }, { recoveryKeys: ['only-copy'] }, { conflictHistory: [{}] }, { automaticSettingsDirty: true }, { migrationPending: true }, { restoreJob: {} }, { attempted: { op: true } }, { backupJobs: [{ status: 'pending' }] } ])
        assert.equal(confirmedForRemoval(state(), { ...queue(), ...patch }), false, JSON.stringify(patch));
    assert.equal(confirmedForRemoval({ ...state(), dados: { invalid: true } }, queue()), false);
    // recordsV2: carimbo de sincronização confirma mesmo com arquivo antigo.
    const filaSyncB = { ...queue(), syncB: true, outbox: [{ id: 'antiga' }],
        syncBConfirmedRevision: 7, syncBConfirmedAt: '2026-12-23T12:00:00.000Z' };
    assert.equal(confirmedForRemoval(state(), filaSyncB), true);
    assert.equal(confirmedForRemoval(state(), { ...filaSyncB, syncBConfirmedRevision: 6 }), false);
    assert.equal(confirmedForRemoval(state(), { ...filaSyncB, restoreJob: {} }), false);
    assert.equal(pendingFinancialData(null), true);
});
test('logout drains local saves, confirms, revokes, signs out, then cleans', async () => {
    const h = await ready();
    const result = await h.policy.logout({ uid: userA.uid, drainLocal: async () => h.calls.push('drain'), flush: async () => { h.calls.push('flush'); assert.equal(await h.policy.isCurrent(), true); }, signOut: async () => { h.calls.push('signOut'); assert.equal(await h.policy.isCurrent(), false); } });
    assert.deepEqual(h.calls, ['drain', 'flush', 'hide', 'hide', 'signOut', 'cleanup']);
    assert.equal(result.preserved, false); assert.equal(result.signedOut, true);
    await assert.rejects(h.policy.identify(userA), { code: 'account/access-revoked' });
});
test('offline pending logout and missing ACK/conflicts never authorize deletion', async () => {
    { // Cenário: offline pending logout without additional confirmation cancels and preserves authorization
    const h = await ready(); h.docs.get('fila:' + userA.uid).outbox.push({ id: 'pending' });
    const before = JSON.stringify([...h.docs].filter(([k]) => k.startsWith('estado:') || k.startsWith('fila:')));
    const result = await h.policy.logout({ uid: userA.uid, flush: async () => { throw Object.assign(new Error('offline'), { code: 'account/offline' }); }, signOut: async () => h.calls.push('signOut') });
    assert.equal(result.preserved, true); assert.equal(result.cancelled, true); assert.equal(h.policy.access.uid, userA.uid); assert.ok(!h.calls.includes('cleanup'));
    assert.equal(JSON.stringify([...h.docs].filter(([k]) => k.startsWith('estado:') || k.startsWith('fila:'))), before);
    }
    { // Cenário: missing ACK, conflicts and recovery references never authorize deletion
    for (const patch of [{ outbox: [{ id: 'pending' }] }, { conflicts: [{}] }, { recoveryKeys: ['archive'] }, { confirmedRevision: 4 }]) {
        const h = await ready(); h.docs.set(`fila:${userA.uid}`, { ...queue(), ...patch });
        const result = await h.policy.logout({ uid: userA.uid, flush: async () => {}, signOut: async () => {} });
        assert.equal(result.cancelled, true); assert.equal(result.preserved, true); assert.ok(!h.calls.includes('cleanup'));
    }
    }
});
test('signOut failure stays revoked and logout beats a pending login', async () => {
    { // Cenário: signOut failure remains revoked after policy restart and does not delete anything
    const h = await ready(); const result = await h.policy.logout({ uid: userA.uid, flush: async () => {}, signOut: async () => { throw new Error('SDK failed'); } });
    assert.equal(result.signedOut, false); assert.equal(result.preserved, true); assert.ok(!h.calls.includes('cleanup'));
    const restarted = new AccountDataPolicy(h.db, { storage: null }); await restarted.initialize();
    await assert.rejects(restarted.identify(userA), { code: 'account/access-revoked' });
    }
    { // Cenário: logout takes precedence over a pending login and its delayed callback
    const h = await ready(), ticket = h.policy.loginIntent();
    await h.policy.logout({ uid: userA.uid, flush: async () => {}, signOut: async () => {} });
    await assert.rejects(h.policy.acceptLogin(userA, ticket, () => true), { code: 'account/stale-login' });
    assert.equal(h.policy.access, null);
    }
});
test('A-B-A and duplicate identity keep epoch and cross-owner rules', async () => {
    { // Cenário: A-B-A requires explicit current login and obsolete accounts cannot regain authority
    const h = await ready(), old = h.policy.access;
    await h.policy.acceptLogin(userB, h.policy.loginIntent(), () => true);
    assert.throws(() => assertAccountAccess(h.docs.get(ACCOUNT_ACCESS_KEY), old, [`estado:${userA.uid}`]), { code: 'account/access-revoked' });
    await assert.rejects(h.policy.identify(userA), { code: 'account/access-revoked' });
    await h.policy.acceptLogin(userA, h.policy.loginIntent(), () => true);
    assert.equal(h.policy.access.uid, userA.uid); assert.notEqual(h.policy.access.epoch, old.epoch);
    }
    { // Cenário: duplicate identity does not advance durable epoch; cross-owner writes are rejected
    const h = await ready(), epoch = h.policy.access.epoch; await h.policy.identify(userA);
    assert.equal(h.policy.access.epoch, epoch);
    assert.throws(() => assertAccountAccess(h.docs.get(ACCOUNT_ACCESS_KEY), h.policy.access, [`fila:${userB.uid}`]), { code: 'account/access-revoked' });
    }
});
test('interrupted logout and invalid control keep the financial pair intact', async () => {
    { // Cenário: interrupted logout restarts revoked and keeps the financial pair intact
    const h = await ready(); await h.db.alterar(ACCOUNT_ACCESS_KEY, c => ({ ...c, closing: true, closingToken: 'interrupted' }));
    await h.policy.initialize(); assert.equal(h.docs.get(ACCOUNT_ACCESS_KEY).uid, null);
    await assert.rejects(h.policy.identify(userA), { code: 'account/access-revoked' });
    assert.deepEqual(h.docs.get(`estado:${userA.uid}`), state());
    }
    { // Cenário: quota or invalid control does not become an empty financial state
    const h = await ready(), before = clone(h.docs.get(`estado:${userA.uid}`)); h.docs.set(ACCOUNT_ACCESS_KEY, { invalid: true });
    await assert.rejects(h.policy.initialize(), { code: 'account/invalid-control' }); assert.deepEqual(h.docs.get(`estado:${userA.uid}`), before);
    }
});

test('explicit discard confirmation applies only to the captured account', async () => {
    { // Cenário: explicit confirmation permits discarding pending data only for the captured account
    const h = await ready(); h.docs.get('fila:' + userA.uid).outbox.push({ id: 'pending' }); let asked = 0;
    const result = await h.policy.logout({ uid: userA.uid, confirmDiscard: async () => { asked++; return true; }, signOut: async () => {} });
    assert.equal(asked, 1); assert.equal(result.preserved, false); assert.equal(result.signedOut, true);
    }
    { // Cenário: a pending deletion confirmation cannot revoke a newer account
    const h = await ready(); h.docs.get('fila:' + userA.uid).outbox.push({ id: 'pending' });
    const result = await h.policy.logout({ uid: userA.uid, confirmDiscard: async () => { await h.policy.identify(userB, () => true, true); return true; }, signOut: () => { throw Error('must not sign out new account'); } });
    assert.equal(result.cancelled, true); assert.equal(h.policy.access.uid, userB.uid); assert.ok(!h.calls.includes('cleanup'));
    }
});

test('legacy metadata requires confirmation and legacy changes cancel cleanup', async () => {
    { // Cenário: pending legacy account metadata also requires explicit confirmation before any logout
    const h = await ready(), before = clone([...h.docs]), access = h.policy.access;
    h.policy.storage = { getItem: key => key === 'controleFinanceiro:sync:' + userA.uid ? JSON.stringify({ outbox: [{ id: 'legacy-pending' }] }) : null };
    const result = await h.policy.logout({ uid: userA.uid, signOut: () => { throw Error('must not sign out'); } });
    assert.equal(result.cancelled, true); assert.equal(h.policy.access, access); assert.deepEqual([...h.docs], before);
    }
    { // Cenário: legacy changes during signOut cancel cleanup and preserve every local copy
    const h = await ready(); let raw = JSON.stringify(state().dados);
    h.policy.storage = { setItem() {}, getItem: key => key === 'controleFinanceiro:v3:uid:' + userA.uid ? raw : null };
    const result = await h.policy.logout({ uid: userA.uid, signOut: async () => { raw = JSON.stringify({ ...state().dados, changed: true }); } });
    assert.equal(result.preserved, true); assert.equal(result.error, 'account/local-changed'); assert.ok(!h.calls.includes('cleanup')); assert.ok(h.docs.has('estado:' + userA.uid));
    }
});
