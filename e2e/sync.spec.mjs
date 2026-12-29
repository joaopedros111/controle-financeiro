import { test, expect } from "@playwright/test";

const project = "demo-controle-financeiro";
const authURL = "http://127.0.0.1:9099", firestoreURL = "http://127.0.0.1:8080";
const stateKey = (uid) => `controleFinanceiro:v3:uid:${uid}`;
const metaKey = (uid) => `controleFinanceiro:sync:${uid}`;
async function stored(page, key) { return page.evaluate(async key => {
    const db = await new Promise((resolve,reject)=>{const r=indexedDB.open('controleFinanceiro:integridade:v1',2);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
    try {
        const documentKey = key.startsWith('controleFinanceiro:sync:') ? 'fila:'+key.split(':').at(-1)
            : key.startsWith('controleFinanceiro:v3:uid:') ? 'estado:'+key.split(':').at(-1) : key === 'controleFinanceiro:v3'
                ? (new URL(location.href).searchParams.get('indexeddb_homologacao') === '1' ? 'estado:local' : 'estado:@local') : null;
        if (!documentKey) return JSON.parse(localStorage.getItem(key) || 'null');
        const doc = await new Promise((resolve,reject)=>{const tx=db.transaction('documents','readonly');let value;
            const r=tx.objectStore('documents').get(documentKey);r.onsuccess=()=>value=r.result;
            tx.oncomplete=()=>resolve(value);tx.onabort=()=>reject(tx.error);});
        return documentKey.startsWith('estado:') ? doc?.dados : doc;
    } finally {db.close();}
}, key); }
async function incomes(page, uid) { const state = await stored(page, stateKey(uid)); return Object.values(state?.meses || {}).flatMap((month) => month.receitas || []); }
async function createAccount(request, email) {
    const response = await request.post(`${authURL}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo-only`,
        { data: { email, password: "synthetic-password-only", returnSecureToken: true } });
    expect(response.ok()).toBeTruthy(); return { ...(await response.json()), email };
}
async function prepare(context, page, email) {
    await context.route("**/*", (route) => {
        const url = new URL(route.request().url());
        return ["127.0.0.1", "localhost"].includes(url.hostname) ? route.continue() : route.abort("blockedbyclient");
    });
    await page.addInitScript((email) => { window.__testEmail = email; }, email);
    page.on("dialog", (dialog) => dialog.accept());
    await page.goto("/");
}
async function login(page, account, { keepSeparate = false } = {}) {
    await page.evaluate((email) => { window.__testEmail = email; }, account.email);
    await page.locator('[data-nav="ajustes"]').click();
    if (await page.locator('[data-ajustes-abrir="conta"]').isVisible()) await page.locator('[data-ajustes-abrir="conta"]').click();
    await page.locator("#entrar-google").click();
    await expect(page.locator("#conta-sincronizacao")).toContainText(account.email);
    if (keepSeparate) {
        if (!await page.locator('#aviso-migracao-local').isVisible()) await page.locator('#recuperar-fontes-antigas').click();
        await expect(page.locator('#aviso-migracao-local')).toBeVisible();
        await page.locator('#fechar-ajustes').click();
        await page.locator('#manter-fontes-separadas').click();
    }
    // recordsV2: sem initialized/outbox; sincronizado é o estado da UI
    // depois do snapshot do servidor e das escritas confirmadas. Com
    // fontes separadas, o status fica em revisão até a próxima publicação.
    if (!keepSeparate) await expect(page.locator("#estado-sincronizacao")).toHaveText("Sincronizado");
    if (await page.locator('#dialogo-ajustes').isVisible()) { await page.keyboard.press("Escape"); await expect(page.locator('#dialogo-ajustes')).not.toBeVisible(); }
}
async function addIncome(page, name, amount, uid = null) {
    await page.locator("#nav-adicionar").click(); await page.locator("#adicionar-escolha-receita").click();
    await page.locator("#receita-nome").fill(name);
    await page.locator("#receita-valor").fill(String(amount));
    await page.locator('#form-receita button[type="submit"]').click();
    await expect(page.locator("#dialogo-receita")).not.toBeVisible();
    // Read the committed owner document; a toast is not proof of persistence.
    const key = uid ? stateKey(uid) : 'controleFinanceiro:v3';
    await expect.poll(async () => {
        const state = await stored(page, key);
        return Object.values(state?.meses || {}).flatMap(month => month.receitas || [])
            .filter(item => item.nome === name).map(item => ({ nome: item.nome, valor: item.valor }));
    }).toEqual([{ nome: name, valor: amount }]);
    await expect(page.locator('#aviso')).not.toContainText('confirmadas no armazenamento');
}
async function deleteIncome(page, name) {
    // No publicado o botão remover da linha fica oculto; excluir é pelo
    // diálogo de edição.
    if (!await page.locator("#conteudo-receitas").isVisible()) await page.locator('[aria-controls="conteudo-receitas"]').click();
    await page.locator(".receita").filter({ hasText: name }).locator(".editar-receita").click();
    await page.locator("#excluir-edicao-receita").click();
    await expect(page.locator("#dialogo-receita")).not.toBeVisible();
}
async function editIncome(page, amount) {
    if (!await page.locator("#conteudo-receitas").isVisible()) await page.locator('[aria-controls="conteudo-receitas"]').click();
    await page.locator(".editar-receita").first().click();
    await page.locator("#receita-valor").fill(String(amount));
    await page.locator('#form-receita button[type="submit"]').click();
}
async function remoteRecords(request, account) {
    const response = await request.get(`${firestoreURL}/v1/projects/${project}/databases/(default)/documents/users/${account.localId}/recordsV2`,
        { headers: { Authorization: `Bearer ${account.idToken}` } });
    expect(response.ok()).toBeTruthy(); return (await response.json()).documents || [];
}

test.beforeEach(async ({ request }) => {
    expect(process.env.FIRESTORE_EMULATOR_HOST).toBe("127.0.0.1:8080");
    expect((await request.delete(`${firestoreURL}/emulator/v1/projects/${project}/databases/(default)/documents`)).ok()).toBeTruthy();
    expect((await request.delete(`${authURL}/emulator/v1/projects/${project}/accounts`)).ok()).toBeTruthy();
});

test.afterEach(async ({ context }, testInfo) => {
    if (testInfo.status === testInfo.expectedStatus) return;
    const snapshots = [];
    for (const page of context.pages()) {
        snapshots.push(await page.evaluate(() => ({ status: document.querySelector("#estado-sincronizacao")?.textContent,
            syncDiagnostics: window.__syncDiagnostics || [],
            data: Object.fromEntries(Object.entries(localStorage).filter(([key]) => key.startsWith("controleFinanceiro:"))) })).catch(() => ({ closed: true })));
    }
    await testInfo.attach("synthetic-state", { body: JSON.stringify(snapshots, null, 2), contentType: "application/json" });
});

test.describe('PWA offline', () => {
test.use({ serviceWorkers: 'allow' });
test("A: criação offline, recarga do PWA e reconexão sem duplicação", async ({ context, page, request }) => {
    const account = await createAccount(request, "offline@local.test");
    await prepare(context, page, account.email); await login(page, account);
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    await context.setOffline(true); await addIncome(page, "Sintético offline", 0.29, account.localId);
    await expect(page.locator("#estado-sincronizacao")).toHaveText("Offline");
    expect(await remoteRecords(request, account)).toHaveLength(0);
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.locator("#nav-adicionar")).toBeVisible();
    await expect(page.locator("#conta-sincronizacao")).toContainText(account.email);
    await expect.poll(async () => (await incomes(page, account.localId)).length).toBe(1);
    await context.setOffline(false);
    await expect(page.locator("#estado-sincronizacao")).toHaveText("Sincronizado", { timeout: 30_000 });
    await expect.poll(async () => (await remoteRecords(request, account)).length).toBe(1);
    expect((await incomes(page, account.localId))[0].valor).toBe(0.29);
});
});

test("B: duas sessões convergem no último a escrever (recordsV2, sem conflito manual)", async ({ browser, context, page, request }) => {
    const account = await createAccount(request, "concurrent@local.test");
    await prepare(context, page, account.email); await login(page, account); await addIncome(page, "Sintético concorrente", 10, account.localId);
    await expect.poll(async () => (await remoteRecords(request, account)).length).toBe(1);
    const second = await browser.newContext(), other = await second.newPage();
    try {
        await prepare(second, other, account.email); await login(other, account);
        await expect.poll(async () => (await incomes(other, account.localId)).length).toBe(1);
        await context.setOffline(true); await second.setOffline(true);
        await editIncome(page, 20);
    await expect.poll(async () => (await incomes(page, account.localId))[0]?.valor).toBe(20);
    await editIncome(other, 30);
        await context.setOffline(false);
        await expect(page.locator("#estado-sincronizacao")).toHaveText("Sincronizado", { timeout: 30_000 });
        await second.setOffline(false);
        // LWW: a edição concorrente local do segundo aparelho publica por
        // cima ao reconectar e os dois convergem nela, sem fila de conflito.
        await expect.poll(async () => (await incomes(page, account.localId))[0]?.valor, { timeout: 30_000 }).toBe(30);
        await expect.poll(async () => (await incomes(other, account.localId))[0]?.valor).toBe(30);
        expect((await stored(other, metaKey(account.localId)))?.conflicts || []).toHaveLength(0);
        const records = await remoteRecords(request, account);
        expect(records).toHaveLength(1);
        expect(Number(records[0].fields.record.mapValue.fields.valor.integerValue || records[0].fields.record.mapValue.fields.valor.doubleValue)).toBe(30);
    } finally { await second.close(); }
});

test("C: logout e troca de conta não apresentam dados ou fila de outro UID", async ({ context, page, request }) => {
    const alice = await createAccount(request, "alice@local.test"), bob = await createAccount(request, "bob@local.test");
    await prepare(context, page, alice.email); await login(page, alice); await addIncome(page, "Somente Alice", 123, alice.localId);
    await expect(page.locator("#estado-sincronizacao")).toHaveText("Sincronizado");
    await addIncome(page, "Remover somente Alice", 5, alice.localId);
    await expect(page.locator("#estado-sincronizacao")).toHaveText("Sincronizado");
    await deleteIncome(page, "Remover somente Alice");
    await expect(page.locator(".aviso-acao")).toHaveText("Desfazer");
    await page.locator('[data-nav="ajustes"]').click();
    if (await page.locator('[data-ajustes-abrir="conta"]').isVisible()) await page.locator('[data-ajustes-abrir="conta"]').click(); await page.locator("#sair-google").click();
    await page.locator('#sair-keep').click();
    await expect(page.locator("#conta-sincronizacao")).toContainText("Modo local");
    await expect(page.locator(".aviso-acao")).toHaveCount(0);
    await page.locator("#fechar-ajustes").click();
    await login(page, bob);
    expect(await incomes(page, bob.localId)).toHaveLength(0);
    expect(await remoteRecords(request, bob)).toHaveLength(0);
    expect((await stored(page, metaKey(bob.localId))).outbox).toHaveLength(0);
    expect(await incomes(page, alice.localId)).toHaveLength(1);
    await expect(page.locator("#lista-receitas")).not.toContainText("Somente Alice");
});

// D (falha de gravação da fila/outbox) saiu: no recordsV2 não há outbox;
// criação offline + recarga + reconexão sem duplicação é o teste A.

test("E: HTML com sincronização desativada funciona localmente sem erro de inicialização", async ({ page }) => {
    const errors = []; page.on("pageerror", (error) => errors.push(error.message));
    await page.goto("/local-only.html");
    await addIncome(page, "Somente local", 0.29);
    const state = await stored(page, "controleFinanceiro:v3");
    expect(Object.values(state.meses).flatMap((month) => month.receitas)).toHaveLength(1);
    expect(errors).toEqual([]);
    await expect(page.locator("#entrar-google")).toHaveCount(0);
});

// Same browser context: shared Auth/IndexedDB/localStorage, separate application
// heaps. Offline is the explicit barrier preventing server snapshots from
// accidentally refreshing a stale tab before the second local save.
async function sharedTabs(context, page, request, email, initial = false) {
    const account = await createAccount(request, email);
    await prepare(context, page, account.email); await login(page, account);
    if (initial) {
        await addIncome(page, "Base compartilhada", 10, account.localId);
        await expect(page.locator("#estado-sincronizacao")).toHaveText("Sincronizado");
    }
    const other = await context.newPage(); other.on("dialog", (dialog) => dialog.accept());
    await other.addInitScript((email) => { window.__testEmail = email; }, account.email);
    await other.goto("/");
    await expect(other.locator("#conta-sincronizacao")).toContainText(account.email);
    await expect(other.locator("#estado-sincronizacao")).toHaveText("Sincronizado");
    if (initial) await expect(other.locator("#lista-receitas")).toContainText("Base compartilhada");
    await context.setOffline(true);
    return { account, other };
}

test("F: duas abas do mesmo contexto preservam criações sem exclusão implícita", async ({ context, page, request }) => {
    const { account, other } = await sharedTabs(context, page, request, "shared-create@local.test");
    await Promise.all([addIncome(page, "Criada na aba A", 20, account.localId), addIncome(other, "Criada na aba B", 30, account.localId)]);
    const saved = await incomes(other, account.localId);
    expect(saved.map((item) => item.nome).sort()).toEqual(["Criada na aba A", "Criada na aba B"]);
    await context.setOffline(false);
    await expect.poll(async () => (await remoteRecords(request, account)).length, { timeout: 30_000 }).toBe(2);
});

test("G: duas abas editando o mesmo registro convergem num valor só, sem duplicar", async ({ context, page, request }) => {
    const { account, other } = await sharedTabs(context, page, request, "shared-edit@local.test", true);
    await editIncome(page, 20); await editIncome(other, 30);
    // Documento único LWW: fica um valor só (o da última gravação local),
    // nunca os dois nem duplicação; ao reconectar o remoto iguala o local.
    const saved = await incomes(other, account.localId);
    expect(saved).toHaveLength(1);
    expect([20, 30]).toContain(saved[0].valor);
    await context.setOffline(false);
    await expect.poll(async () => {
        const records = await remoteRecords(request, account);
        return records.length === 1 && Number(records[0].fields.record.mapValue.fields.valor.integerValue
            || records[0].fields.record.mapValue.fields.valor.doubleValue) === saved[0].valor;
    }, { timeout: 30_000 }).toBe(true);
});

test("H: exclusão em uma aba e edição na outra convergem sem ressuscitar nem duplicar", async ({ context, page, request }) => {
    const { account, other } = await sharedTabs(context, page, request, "shared-delete@local.test", true);
    await deleteIncome(page, "Base compartilhada");
    await expect.poll(async () => (await incomes(page, account.localId)).length).toBe(0);
    await editIncome(other, 30);
    await context.setOffline(false);
    // LWW num documento só: ou o tombstone ou a edição vence, e local e
    // remoto concordam; o que não pode é duplicar ou divergir para sempre.
    await expect.poll(async () => {
        const records = await remoteRecords(request, account);
        if (records.length !== 1) return false;
        const deleted = records[0].fields.deleted?.booleanValue === true;
        const local = await incomes(page, account.localId);
        return deleted ? local.length === 0 : local.length === 1 && local[0].valor === 30;
    }, { timeout: 30_000 }).toBe(true);
});

// A gate at the exact old migration boundary makes the regression independent of timing.
test('I: Auth bootstrap keeps the first tab signed in and never removes its shared session',async({context,page,request})=>{
 const account=await createAccount(request,'auth-bootstrap@local.test');
 await prepare(context,page,account.email);await login(page,account);
 const initialEvents=await page.evaluate(()=>window.__syncDiagnostics.length);
 const other=await context.newPage();other.on('dialog',d=>d.accept());
 await other.addInitScript(email=>{window.__testEmail=email;window.__guardAuthSessionRemoval=true;},account.email);
 await other.goto('/');
 await other.waitForFunction(email=>window.__authSessionRemovals>0||document.querySelector('#conta-sincronizacao')?.textContent.includes(email),account.email);
 const removals=await other.evaluate(()=>window.__authSessionRemovals);
 if(removals){
  await expect.poll(()=>page.evaluate(start=>window.__syncDiagnostics.slice(start).some(e=>e.operation==='auth'&&e.authUid===null),initialEvents)).toBe(true);
  await other.evaluate(()=>window.__releaseAuthRemoval?.());
 }
 expect(removals).toBe(0);
 await expect(other.locator('#estado-sincronizacao')).toHaveText('Sincronizado');
 expect(await page.evaluate(start=>window.__syncDiagnostics.slice(start).some(e=>e.operation==='auth'&&e.authUid===null),initialEvents)).toBe(false);
 expect(await other.evaluate(uid=>window.__syncDiagnostics.some(e=>e.operation==='listenRecordsV2'&&e.phase==='complete'&&e.requestedUid===uid&&e.authUid===uid),account.localId)).toBe(true);
});

for(const backend of ['idb','session'])test('J: restores legacy Auth '+backend+' without losing the account',async({context,page,request})=>{
 const account=await createAccount(request,'legacy-'+backend+'@local.test');
 await context.route('**/*',route=>['127.0.0.1','localhost'].includes(new URL(route.request().url()).hostname)?route.continue():route.abort('blockedbyclient'));
 page.on('dialog',d=>d.accept());await page.goto('/local-only.html');
 await page.evaluate(async({backend,email})=>{
  const {firebaseConfig}=await import('/firebase-config.js');const sdk=await import('/firebase-sync.bundle.js');
  await sdk.seedLegacyAuthForTest(firebaseConfig,backend,email);
 },{backend,email:account.email});
 await page.goto('/');await expect(page.locator('#conta-sincronizacao')).toContainText(account.email);
 await expect(page.locator('#estado-sincronizacao')).toHaveText('Sincronizado');
 expect(await page.evaluate(uid=>window.__syncDiagnostics.some(e=>e.operation==='listenRecordsV2'&&e.phase==='complete'&&e.authUid===uid),account.localId)).toBe(true);
});
test('K: a second production factory reuses the configured Auth session',async({context,page,request})=>{
 const account=await createAccount(request,'reuse-auth@local.test');await prepare(context,page,account.email);await login(page,account);
 expect(await page.evaluate(async()=>{const {firebaseConfig}=await import('/firebase-config.js');const sdk=await import('/firebase-sync.bundle.js');return (await sdk.productionClientForTest(firebaseConfig).ready()).uid;})).toBe(account.localId);
 await expect(page.locator('#conta-sincronizacao')).toContainText(account.email);
});

test('L: blocked Auth persistence preserves anonymous sources, denies unauthorized edits and permits recovery',async({context,page,request})=>{ test.setTimeout(120000);
 const account=await createAccount(request,'storage-recovery@local.test');
 await page.route('**/__auth-storage-fixture.html',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><title>Synthetic Auth fixture</title>'}));
 await page.goto('/__auth-storage-fixture.html');
 const original=await page.evaluate(async()=>{
  const {normalizarEstado}=await import('/finance-core.js');
  const now=new Date(),month=`${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}`;
  const state=normalizarEstado({versao:3,meses:{[month]:{receitas:[{id:'synthetic-legacy-auth',nome:'Preservada durante bloqueio Auth',valor:10}],despesas:[]}}});
  const queue={outbox:[],conflicts:[],remoteRevisions:{},lastConfirmed:null},raw=JSON.stringify(state);
  localStorage.setItem('controleFinanceiro:v3',raw);
  const db=await new Promise((resolve,reject)=>{const r=indexedDB.open('controleFinanceiro:integridade:v1',2);r.onupgradeneeded=()=>r.result.createObjectStore('documents');r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
  try{await new Promise((resolve,reject)=>{const tx=db.transaction('documents','readwrite');tx.objectStore('documents').put({revisao:7,dados:state},'estado:@local');tx.objectStore('documents').put(queue,'fila:@local');tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);});}finally{db.close();}
  return {state,queue,raw};
 });
 await page.addInitScript(()=>{
  const original=Storage.prototype.setItem;
  window.__allowAuthStorage=false;
  Storage.prototype.setItem=function(key,value){if(key.startsWith('__controle_financeiro_auth_probe__')&&!window.__allowAuthStorage)throw new DOMException('test storage blocked','SecurityError');return original.call(this,key,value);};
 });
 await prepare(context,page,account.email);
 await expect(page.locator('#estado-sincronizacao')).toContainText('armazenamento');
 await expect(page.locator('#nav-adicionar')).toBeDisabled();
 expect(await page.locator('body').textContent()).not.toContain('Preservada durante bloqueio Auth');
 expect(await stored(page,'controleFinanceiro:v3')).toEqual(original.state);
 expect(await stored(page,metaKey('@local'))).toEqual(original.queue);
 expect(await page.evaluate(()=>localStorage.getItem('controleFinanceiro:v3'))).toBe(original.raw);
 expect(await remoteRecords(request,account)).toEqual([]);
 await page.evaluate(()=>{window.__allowAuthStorage=true;window.dispatchEvent(new Event('focus'));});
 await login(page,account,{keepSeparate:true});
 expect(await stored(page,'controleFinanceiro:v3')).toEqual(original.state);
 expect(await stored(page,metaKey('@local'))).toEqual(original.queue);
 await addIncome(page,'Autorizada apos recuperar Auth',20,account.localId);
 await expect(page.locator('#estado-sincronizacao')).toHaveText('Sincronizado');
 expect(await incomes(page,account.localId)).toHaveLength(1);
 await expect.poll(async()=>(await remoteRecords(request,account)).length).toBe(1);
 await page.locator('[data-nav="ajustes"]').click();
    if (await page.locator('[data-ajustes-abrir="conta"]').isVisible()) await page.locator('[data-ajustes-abrir="conta"]').click();await page.locator('#sair-google').click();
 await page.locator('#sair-delete-confirmed').click();
 await expect(page.locator('#conta-sincronizacao')).toBeEmpty();
 await expect(page.locator('#nav-adicionar')).toBeDisabled();
 expect(await stored(page,'controleFinanceiro:v3')).toEqual(original.state);
 expect(await stored(page,metaKey('@local'))).toEqual(original.queue);
 expect(await page.evaluate(()=>localStorage.getItem('controleFinanceiro:v3'))).toBe(original.raw);
 expect(await page.locator('body').textContent()).not.toContain('Preservada durante bloqueio Auth');
});

test('L: authorized UID cache remains editable with Auth storage blocked and publishes after recovery',async({context,page,request})=>{
 const account=await createAccount(request,'owned-storage-recovery@local.test');
 await prepare(context,page,account.email);await login(page,account);
 await addIncome(page,'Copia autorizada antes do bloqueio',10,account.localId);
 await expect(page.locator('#estado-sincronizacao')).toHaveText('Sincronizado');
 await expect.poll(async()=>(await remoteRecords(request,account)).length).toBe(1);
 const beforeState=await stored(page,stateKey(account.localId)),confirmed=await remoteRecords(request,account);
 await page.addInitScript(()=>{
  const original=Storage.prototype.setItem;window.__allowAuthStorage=sessionStorage.getItem('__syntheticAllowAuthStorage')==='1';window.__blockedAuthProbes=0;
  Storage.prototype.setItem=function(key,value){if(key.startsWith('__controle_financeiro_auth_probe__')&&!window.__allowAuthStorage){window.__blockedAuthProbes++;throw new DOMException('test storage blocked','SecurityError');}return original.call(this,key,value);};
 });
 await page.reload({waitUntil:'domcontentloaded'});
 await expect.poll(()=>page.evaluate(()=>window.__blockedAuthProbes)).toBeGreaterThan(0);
 await expect(page.locator('#nav-adicionar')).toBeEnabled();
 expect(await stored(page,stateKey(account.localId))).toEqual(beforeState);
 await addIncome(page,'Persistida com Auth bloqueado',20,account.localId);
 expect((await incomes(page,account.localId)).map(item=>item.nome)).toContain('Persistida com Auth bloqueado');
 expect(await remoteRecords(request,account)).toEqual(confirmed);
 await page.evaluate(()=>{sessionStorage.setItem('__syntheticAllowAuthStorage','1');window.__allowAuthStorage=true;});
 // The previously authenticated UID is restored by the real bootstrap retry.
 await expect(page.locator('#estado-sincronizacao')).toHaveText('Sincronizado');
 const remoteNames=async()=>(await remoteRecords(request,account)).filter(row=>row.fields.deleted?.booleanValue!==true)
  .map(row=>row.fields.record.mapValue.fields.nome.stringValue).sort();
 await expect.poll(remoteNames).toEqual(['Copia autorizada antes do bloqueio','Persistida com Auth bloqueado']);
 await page.reload();await expect(page.locator('#estado-sincronizacao')).toHaveText('Sincronizado');
 expect(await incomes(page,account.localId)).toHaveLength(2);
 await expect.poll(remoteNames).toEqual(['Copia autorizada antes do bloqueio','Persistida com Auth bloqueado']);
});

// All accounts and writes below are restricted by the fixture to the demo Emulators.
test('M: a genuinely fresh second device adopts critical settings without a divergence prompt',async({browser,context,page,request})=>{
 const account=await createAccount(request,'first-link-critical@local.test');await prepare(context,page,account.email);await login(page,account);
 await page.evaluate(async uid=>{
  const {firebaseConfig}=await import('/firebase-config.js'),sdk=await import('/firebase-sync.bundle.js?_release='+encodeURIComponent(document.querySelector('meta[name="app-version"]').content));
  const client=sdk.productionClientForTest(firebaseConfig);await client.ready();const remote=(await client.localMigrationSnapshot(uid)).settings;
  await client.writeSettingsV3(uid,{version:3,categories:[...new Set([...(remote?.categories||[]),'Moto','Serasa'])],theme:'escuro',budgets:{padrao:{Moto:90,Serasa:40},meses:{}},updatedAtMs:Date.now()});
 },account.localId);
 const device=await browser.newContext();
 try {
  const other=await device.newPage(),dialogs=[];other.on('dialog',dialog=>dialogs.push(dialog.message()));
  await prepare(device,other,account.email);await login(other,account);
  const state=await stored(other,stateKey(account.localId)),queue=await stored(other,metaKey(account.localId));
  expect(state.categorias).toEqual(expect.arrayContaining(['Moto','Serasa']));expect(state.orcamentos.padrao).toEqual({Moto:90,Serasa:40});
  expect(state.tema||'claro').toBe('claro');expect(queue.conflicts).toHaveLength(0);
  expect(dialogs.some(message=>message.includes('As categorias'))).toBe(false);
 } finally {await device.close();}
});
test('N: theme-only observations in two tabs preserve critical settings and do not create conflicts',async({context,page,request})=>{
 const account=await createAccount(request,'theme-only-tabs@local.test');await prepare(context,page,account.email);await login(page,account);
 const other=await context.newPage();await prepare(context,other,account.email);
 await expect(other.locator('#estado-sincronizacao')).toHaveText('Sincronizado');
 const before=await stored(page,stateKey(account.localId));
 await page.evaluate(async uid=>{
  const {firebaseConfig}=await import('/firebase-config.js'),sdk=await import('/firebase-sync.bundle.js?_release='+encodeURIComponent(document.querySelector('meta[name="app-version"]').content));
  const client=sdk.productionClientForTest(firebaseConfig);await client.ready();const remote=(await client.localMigrationSnapshot(uid)).settings;
  await client.writeSettingsV3(uid,{version:3,categories:remote.categories,theme:'escuro',budgets:remote.budgets,updatedAtMs:Date.now()});
 },account.localId);
 // A server read supplies an event boundary; no fixed delay or generic retry of writes.
 await expect.poll(async()=>other.evaluate(async uid=>{const {firebaseConfig}=await import('/firebase-config.js'),sdk=await import('/firebase-sync.bundle.js?_release='+encodeURIComponent(document.querySelector('meta[name="app-version"]').content));const client=sdk.productionClientForTest(firebaseConfig);await client.ready();return (await client.localMigrationSnapshot(uid)).settings?.theme;},account.localId)).toBe('escuro');
 for(const tab of [page,other]){
  const state=await stored(tab,stateKey(account.localId)),queue=await stored(tab,metaKey(account.localId));
  expect(state.categorias).toEqual(before.categorias);expect(state.orcamentos).toEqual(before.orcamentos);expect(state.tema).toBe(before.tema);
  expect(queue.conflicts).toHaveLength(0);expect(queue.outbox).toHaveLength(0);
 }
});
