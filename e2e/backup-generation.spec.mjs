import { test, expect } from '@playwright/test';

// Modelo publicado (recordsV2): importar backup substitui o estado local,
// arquiva o anterior para recuperação, publica o diff com timestamp atual
// e registros ausentes viram tombstones. Não há generation/restoreJob/
// control/restore nem fila de dispositivo antigo para cercar: uma edição
// offline de outro aparelho converge por last-write-wins ao reconectar.
async function prepare(context, page, email) {
    await context.route('**/*', route => ['127.0.0.1', 'localhost'].includes(new URL(route.request().url()).hostname) ? route.continue() : route.abort('blockedbyclient'));
    await page.addInitScript(email => { window.__testEmail = email; }, email);
    await page.goto(new URL('/', process.env.LOCAL_TEST_BASE_URL).href);
    await page.locator('[data-nav="ajustes"]').click();
    await page.locator('#entrar-google').click();
    await expect(page.locator('#estado-sincronizacao')).toHaveText('Sincronizado');
    await page.locator('#fechar-ajustes').click();
}
async function expand(page) {
    const toggle = page.locator('[aria-controls="conteudo-receitas"]');
    if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
}
async function add(page, name, amount) {
    await page.locator('#nav-adicionar').click(); await page.locator('#adicionar-escolha-receita').click();
    await page.locator('#receita-nome').fill(name); await page.locator('#receita-valor').fill(String(amount));
    await page.locator('#form-receita button[type="submit"]').click(); await expand(page);
    return page.locator('.receita').filter({ hasText: name });
}
async function removeRow(page, row) {
    await row.locator('.editar-receita').click();
    await page.locator('#excluir-edicao-receita').click();
}
async function stored(page, key) {
    return page.evaluate(async key => {
        const db = await new Promise((resolve, reject) => { const r = indexedDB.open('controleFinanceiro:integridade:v1'); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
        try { return await new Promise((resolve, reject) => {
            const tx = db.transaction('documents', 'readonly'), r = tx.objectStore('documents').get(key);
            r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error);
        }); } finally { db.close(); }
    }, key);
}
async function remoteRecords(request, uid) {
    const response = await request.get(`http://127.0.0.1:8080/v1/projects/demo-controle-financeiro/databases/(default)/documents/users/${uid}/recordsV2`,
        { headers: { Authorization: 'Bearer owner' } });
    expect(response.ok()).toBeTruthy();
    return (await response.json()).documents || [];
}

test('offline restore replaces state, survives reload, propagates and tombstones absent records', async ({ browser, context, page, request }) => {
    test.setTimeout(120000);
    expect(process.env.FIRESTORE_EMULATOR_HOST).toBe('127.0.0.1:8080');
    const email = `restore-${Date.now()}@local.test`;
    const signup = await request.post('http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo-only', {
        data: { email, password: 'synthetic-password-only', returnSecureToken: true }
    });
    expect(signup.ok()).toBeTruthy(); const uid = (await signup.json()).localId;
    await prepare(context, page, email);
    const before = await add(page, 'Before restore', 900), sameId = await before.getAttribute('data-id');
    const removed = await add(page, 'Recover deleted', 50), removedId = await removed.getAttribute('data-id');
    const absent = await add(page, 'Absent from backup', 60), absentId = await absent.getAttribute('data-id');
    await expect(page.locator('#estado-sincronizacao')).toHaveText('Sincronizado');
    await removeRow(page, removed);
    await expect(page.locator('#estado-sincronizacao')).toHaveText('Sincronizado');
    const otherContext = await browser.newContext({ baseURL: process.env.LOCAL_TEST_BASE_URL });
    try {
        const other = await otherContext.newPage(); await prepare(otherContext, other, email); await expand(other);
        await expect(other.locator('.receita')).toHaveCount(2);
        const backup = { versao: 3, categorias: ['Casa'], tema: 'claro', orcamentos: { padrao: { Casa: 200 }, meses: { '2026-10': { Casa: 150 } } }, meses: {
            '2026-10': { receitas: [
                { id: sameId, nome: 'Restored income', valor: 100, recebido: true },
                { id: removedId, nome: 'Recovered income', valor: 25, recebido: false }
            ], despesas: [{ id: 'restored-bill', nome: 'Restored bill', valor: 20, categoria: 'Casa', pago: true }] }
        } };
        await context.setOffline(true);
        page.once('dialog', dialog => dialog.accept());
        await page.locator('[data-nav="ajustes"]').click();
        await page.locator('#arquivo-backup').setInputFiles({ name: 'synthetic-full-restore.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(backup)) });
        await page.locator('#fechar-ajustes').click(); await page.locator('#ano').selectOption('2026'); await page.locator('#mes').selectOption('10'); await expand(page);
        await expect(page.locator('.receita').filter({ hasText: 'Restored income' }).locator('.recebido-receita')).toBeChecked();
        await expect(page.locator('.receita')).toHaveCount(2);
        // Estado anterior arquivado para recuperação.
        const queue = await stored(page, `fila:${uid}`);
        const archived = await Promise.all((queue.recoveryKeys || []).map(key => stored(page, key)));
        expect(archived.some(item => Object.values(item?.state?.meses || {}).flatMap(month => month.receitas)
            .find(row => row.id === sameId)?.valor === 900)).toBe(true);
        await context.setOffline(false); await page.reload(); await page.locator('#ano').selectOption('2026'); await page.locator('#mes').selectOption('10'); await expand(page);
        await expect(page.locator('.receita')).toHaveCount(2);
        await expect(page.locator('#estado-sincronizacao')).toHaveText('Sincronizado', { timeout: 45000 });
        // Propaga ao outro aparelho; ausente do backup vira tombstone.
        await other.locator('#ano').selectOption('2026'); await other.locator('#mes').selectOption('10'); await expand(other);
        await expect(other.locator('.receita')).toHaveCount(2);
        await expect(other.locator('.receita').filter({ hasText: 'Absent from backup' })).toHaveCount(0);
        await expect.poll(async () => (await remoteRecords(request, uid))
            .find(doc => doc.fields.id.stringValue === absentId)?.fields.deleted.booleanValue, { timeout: 45000 }).toBe(true);
        const records = await remoteRecords(request, uid);
        expect(records.filter(doc => !doc.fields.deleted.booleanValue).length).toBeGreaterThanOrEqual(3);
        expect((await stored(page, `estado:${uid}`)).dados.categorias).toContain('Casa');
        // Edições depois da restauração sincronizam nos dois sentidos.
        const restoredRow = page.locator('.receita').filter({ hasText: 'Restored income' });
        await restoredRow.locator('.editar-receita').click(); await page.locator('#receita-valor').fill('110');
        await page.locator('#form-receita button[type="submit"]').click();
        await expect(other.locator('.receita').filter({ hasText: 'Restored income' }).locator('.valor-receita')).toContainText('110');
        const fresh = await add(other, 'After restore', 15);
        await expect(page.locator('.receita').filter({ hasText: 'After restore' })).toHaveCount(1);
        await removeRow(other, fresh);
        await expect(page.locator('.receita').filter({ hasText: 'After restore' })).toHaveCount(0);
        await expect(restoredRow.locator('.recebido-receita')).toBeChecked();
    } finally { await otherContext.close(); }
});

// Aviso de incompatibilidade: sem gatilho vivo no recordsV2
// (compatibilityBlocked só é limpo, nunca marcado); teste removido.
