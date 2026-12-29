import { test, expect, chromium } from '@playwright/test';
// Modelo publicado (recordsV2): sem generation/restoreJob/conflicts/
// operations/automaticHistory. Importar backup substitui o estado local,
// arquiva o anterior em restore-recovery:<uid>:syncb-<ts>, publica o diff
// com timestamp atual e registros ausentes viram tombstones. Edições
// concorrentes convergem por last-write-wins, sem diálogo de revisão.
const project = 'demo-controle-financeiro';
const firestore = 'http://127.0.0.1:8080', auth = 'http://127.0.0.1:9099';
let secondBrowser;
const q = uid => `fila:${uid}`, st = uid => `estado:${uid}`;
async function read(page, key) {
    return page.evaluate(async key => {
        const db = await new Promise((resolve, reject) => { const r = indexedDB.open('controleFinanceiro:integridade:v1', 2); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
        try { return await new Promise((resolve, reject) => { const tx = db.transaction('documents', 'readonly'), r = tx.objectStore('documents').get(key); let data;
            r.onsuccess = () => { data = r.result; }; tx.oncomplete = () => resolve(data); tx.onabort = () => reject(tx.error); }); } finally { db.close(); }
    }, key);
}
const rows = async (page, uid) => Object.values((await read(page, st(uid)))?.dados?.meses || {}).flatMap(month => [...month.receitas, ...month.despesas]);
async function prepare(context, page, email) {
    await context.route('**/*', route => ['localhost', '127.0.0.1'].includes(new URL(route.request().url()).hostname) ? route.continue() : route.abort('blockedbyclient'));
    await page.addInitScript(email => { window.__testEmail = email; window.syncDialogs = []; }, email);
    page.on('dialog', dialog => {
        if (dialog.message().startsWith('Restaurar o backup?')) { void dialog.accept(); return; }
        void page.evaluate(text => window.syncDialogs.push(text), dialog.message()).catch(() => {}); void dialog.dismiss();
    });
    await page.goto('/');
    await page.locator('[data-nav="ajustes"]').click();
    await expect(page.locator('#entrar-google')).toBeEnabled(); await page.locator('#entrar-google').click();
    await expect(page.locator('#conta-sincronizacao')).toContainText(email);
    await expect(page.locator('#estado-sincronizacao')).toHaveText('Sincronizado');
    await page.locator('#fechar-ajustes').click();
}
async function pair({ context, page, request }, info) {
    const email = 'automatic@local.test';
    const response = await request.post(`${auth}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo-only`, { data: { email, password: 'synthetic-password-only', returnSecureToken: true } });
    expect(response.ok()).toBeTruthy(); const user = await response.json();
    await prepare(context, page, email);
    secondBrowser = await chromium.launch({ headless: true, ...(process.platform === 'win32' ? { channel: info.project.use.channel === 'msedge' ? 'chrome' : 'msedge' } : {}) });
    const otherContext = await secondBrowser.newContext({ baseURL: process.env.LOCAL_TEST_BASE_URL }), other = await otherContext.newPage();
    await prepare(otherContext, other, email); return { user, uid: user.localId, other, otherContext };
}
async function importFile(page, backup) {
    await page.locator('[data-nav="ajustes"]').click();
    await page.locator('#arquivo-backup').setInputFiles({ name: 'synthetic-backup.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(backup)) });
    await page.locator('#fechar-ajustes').click();
}
async function showIncomes(page) {
    await page.locator('#ano').selectOption('2026');
    await page.locator('#mes').selectOption('10');
    if (!await page.locator('#conteudo-receitas').isVisible()) await page.locator('[aria-controls="conteudo-receitas"]').click();
}
async function edit(page, value) {
    await showIncomes(page);
    await page.locator('.editar-receita').first().click(); await page.locator('#receita-valor').fill(String(value));
    await page.locator('#form-receita button[type="submit"]').click();
}
async function removeFirst(page) {
    await showIncomes(page);
    await page.locator('.editar-receita').first().click();
    await page.locator('#excluir-edicao-receita').click();
}
async function remoteRecords(request, uid) {
    const response = await request.get(`${firestore}/v1/projects/${project}/databases/(default)/documents/users/${uid}/recordsV2`,
        { headers: { Authorization: 'Bearer owner' } });
    expect(response.ok()).toBeTruthy();
    return (await response.json()).documents || [];
}
const deletedOf = doc => doc.fields.deleted?.booleanValue === true;
test.beforeEach(async ({ request }) => {
    expect(process.env.FIRESTORE_EMULATOR_HOST).toBe('127.0.0.1:8080');
    expect((await request.delete(`${firestore}/emulator/v1/projects/${project}/databases/(default)/documents`)).ok()).toBeTruthy();
    expect((await request.delete(`${auth}/emulator/v1/projects/${project}/accounts`)).ok()).toBeTruthy();
});
test.afterEach(async () => { await secondBrowser?.close(); secondBrowser = null; });

const backup = { versao: 3, categorias: ['Casa'], orcamentos: { padrao: { Casa: 100 }, meses: {} }, meses: {
    '2026-10': { receitas: [{ id: 'salary', nome: 'Salary', valor: 1000, serie: 'salary-series' }], despesas: [
        { nome: 'Parcel', valor: 25, categoria: 'Casa', serie: 'parcel-series', parcela: { atual: 1, total: 2 }, pago: false, fixa: false }
    ] }
} };
test('automatic UI: backup A reaches B, B edits reach A, no decisions/buttons and no duplicate reimport', async ({ page, context, request }, info) => {
    const { uid, other } = await pair({ page, context, request }, info);
    await importFile(page, backup);
    await expect.poll(async () => (await rows(other, uid)).length).toBe(2);
    await expect.poll(async () => (await read(other, st(uid))).dados.categorias).toContain('Casa');
    expect((await rows(other, uid)).find(item => item.nome === 'Parcel').parcela).toEqual({ atual: 1, total: 2 });
    await edit(other, 1200);
    await expect.poll(async () => (await rows(page, uid)).find(item => item.id === 'salary')?.valor).toBe(1200);
    await importFile(page, backup);
    await expect(page.locator('#estado-sincronizacao')).toHaveText('Sincronizado');
    await expect.poll(async () => (await rows(other, uid)).find(item => item.id === 'salary')?.valor).toBe(backup.meses['2026-10'].receitas[0].valor);
    // Reimportação gera novo id para item sem id (Parcel): o antigo
    // vira tombstone, vivos continuam 2, sem duplicar.
    await expect.poll(async () => (await remoteRecords(request, uid)).filter(doc => !deletedOf(doc)).length).toBe(2);
    for (const tab of [page, other]) {
        expect(await tab.locator('#tentar-sincronizacao, #abrir-conflitos-sincronizacao, #sincronizar-backup-restaurado, #dialogo-conflitos-sincronizacao, #ativar-sincronizacao').count()).toBe(0);
        expect(await tab.evaluate(() => window.syncDialogs)).toEqual([]);
    }
    // Estado anterior à reimportação fica arquivado para recuperação.
    const recoveryKeys = (await read(page, q(uid))).recoveryKeys || [];
    const archived = await Promise.all(recoveryKeys.map(key => read(page, key)));
    expect(archived.some(item => item?.state?.meses?.['2026-10']?.receitas?.find(r => r.id === 'salary')?.valor === 1200)).toBe(true);
});

test('automatic UI: concurrent edits converge by last-write-wins; deletion vs delayed edit converges without duplication', async ({ page, context, request }, info) => {
    const { uid, other, otherContext } = await pair({ page, context, request }, info);
    await importFile(page, { versao: 3, meses: { '2026-10': { receitas: [{ id: 'salary', nome: 'Salary', valor: 10 }], despesas: [] } } });
    await expect.poll(async () => (await rows(other, uid)).length).toBe(1);
    await Promise.all([context.setOffline(true), otherContext.setOffline(true)]);
    await edit(page, 20); await edit(other, 30);
    await context.setOffline(false);
    await expect(page.locator('#estado-sincronizacao')).toHaveText('Sincronizado');
    await otherContext.setOffline(false);
    // A edição local concorrente de B publica por cima (LWW) e os dois convergem.
    await expect.poll(async () => (await rows(page, uid))[0]?.valor).toBe(30);
    await expect.poll(async () => (await rows(other, uid))[0]?.valor).toBe(30);
    await expect.poll(async () => (await remoteRecords(request, uid)).length).toBe(1);
    await otherContext.setOffline(true); await edit(other, 99);
    await removeFirst(page);
    await expect.poll(async () => deletedOf((await remoteRecords(request, uid))[0])).toBe(true);
    await otherContext.setOffline(false);
    // Exclusão x edição atrasada: um único documento e os dois lados iguais.
    await expect.poll(async () => {
        const [a, b] = await Promise.all([rows(page, uid), rows(other, uid)]);
        return a.length === b.length && (a.length === 0 || a[0].valor === b[0].valor);
    }).toBe(true);
    await expect.poll(async () => (await remoteRecords(request, uid)).length).toBe(1);
    await page.reload(); await other.reload();
    await expect(page.locator('#estado-sincronizacao')).toHaveText('Sincronizado');
    await expect(other.locator('#estado-sincronizacao')).toHaveText('Sincronizado');
    expect((await rows(page, uid)).length).toBe((await rows(other, uid)).length);
});

test('automatic UI: backup offline persists across restart and reconnects without a sync click', async ({ page, context, request }, info) => {
    const { uid, other } = await pair({ page, context, request }, info);
    await context.setOffline(true); await importFile(page, backup);
    await expect.poll(async () => (await rows(page, uid)).length).toBe(2);
    await context.setOffline(false);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect.poll(async () => (await rows(other, uid)).length).toBe(2);
    await expect(page.locator('#estado-sincronizacao')).toHaveText('Sincronizado');
});

test('automatic UI: transient write failures retry; offline deletion vs newer remote edit converges', async ({ page, context, request }, info) => {
    const { uid, other, otherContext } = await pair({ page, context, request }, info);
    await page.evaluate(() => { window.__autoTransientFailures = 3; });
    await importFile(page, { versao: 3, meses: { '2026-10': { receitas: [{ id: 'salary', nome: 'Salary', valor: 10 }], despesas: [] } } });
    await expect.poll(async () => (await rows(other, uid)).length, { timeout: 30_000 }).toBe(1);
    const failures = await page.evaluate(() => window.__syncDiagnostics.filter(item => item.code === 'unavailable'));
    expect(failures.length).toBeGreaterThanOrEqual(3);
    await otherContext.setOffline(true);
    await removeFirst(other);
    await expect.poll(async () => (await rows(other, uid)).length).toBe(0);
    await edit(page, 40);
    await expect(page.locator('#estado-sincronizacao')).toHaveText('Sincronizado');
    await otherContext.setOffline(false);
    await expect.poll(async () => {
        const [a, b] = await Promise.all([rows(page, uid), rows(other, uid)]);
        return a.length === b.length && (a.length === 0 || a[0].valor === b[0].valor);
    }).toBe(true);
    await expect.poll(async () => (await remoteRecords(request, uid)).length).toBe(1);
    expect(await other.evaluate(() => window.syncDialogs)).toEqual([]);
});

test('automatic UI: explicit financial undo creates a new identity and preserves the confirmed tombstone', async ({ page, context, request }, info) => {
    const { uid, other } = await pair({ page, context, request }, info);
    await importFile(page, { versao: 3, meses: { '2026-10': { receitas: [{ id: 'salary', nome: 'Salary', valor: 10 }], despesas: [] } } });
    await expect.poll(async () => (await rows(other, uid)).length).toBe(1);
    await removeFirst(page);
    await expect.poll(async () => deletedOf((await remoteRecords(request, uid))[0])).toBe(true);
    await page.locator('.aviso-acao').click();
    await expect.poll(async () => (await rows(other, uid)).filter(item => item.id !== 'salary').length).toBe(1);
    expect((await rows(other, uid))[0]).toMatchObject({ nome: 'Salary', valor: 10 });
    expect((await rows(other, uid))[0].id).not.toBe('salary');
    await expect(page.locator('#estado-sincronizacao')).toHaveText('Sincronizado');
    const records = await remoteRecords(request, uid);
    expect(records).toHaveLength(2);
    expect(deletedOf(records.find(item => item.fields.id.stringValue === 'salary'))).toBe(true);
    expect(records.filter(item => !deletedOf(item))).toHaveLength(1);
});
