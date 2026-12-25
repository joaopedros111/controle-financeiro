import {test,expect} from '@playwright/test';

// Modelo publicado (recordsV2): não há fila/outbox nem conflitos de
// settings no serviço atômico — enfileirar/enviarFila/
// registrarConflitoSettings/confirmarSincronizacao não existem mais.
// Restam as garantias vivas de transação: rollback conjunto de
// estado+fila, cancelamento por sessão invalidada e revalidação de
// escrita de metadados enfileirada atrás de outra aba.
async function setup(page) {
    await page.goto('/local-only.html');
    await page.evaluate(async()=>{
        const {abrirPersistenciaFinanceira}=await import('/indexeddb-persistence.js');
        const {ServicoFinanceiroAtomico}=await import('/financial-atomic-service.js');
        const {validarBackup}=await import('/finance-core.js');
        window.qaDb=await abrirPersistenciaFinanceira();
        window.qaService=new ServicoFinanceiroAtomico(qaDb,validarBackup,q=>Array.isArray(q?.outbox)&&Array.isArray(q?.conflicts));
        window.qaState={versao:3,meses:{}};
        await qaService.inicializar('qa-alice',qaState,{outbox:[],conflicts:[],lastConfirmed:null});
    });
}
test('IDB real: abort rolls back both documents and restart preserves state',async({page})=>{
    await setup(page);
    expect(await page.evaluate(async()=>{
        const before=await qaDb.ler('estado:qa-alice');
        const put=IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put=function(value,key){if(key==='fila:qa-alice')throw new DOMException('synthetic interruption','QuotaExceededError');return put.call(this,value,key);};
        try{await qaDb.alterarDocumentos(['estado:qa-alice','fila:qa-alice'], docs=>{
            docs.set('estado:qa-alice',{revisao:999,dados:{versao:3,meses:{}}});
            docs.set('fila:qa-alice',{outbox:[],conflicts:[]});
            return docs;
        });}catch{}finally{IDBObjectStore.prototype.put=put;}
        return JSON.stringify(before)===JSON.stringify(await qaDb.ler('estado:qa-alice'));
    })).toBe(true);
    await page.reload();await setup(page);
    expect((await page.evaluate(()=>qaDb.ler('estado:qa-alice'))).revisao).not.toBe(999);
});

test('IDB real: session invalidated while transaction reads are pending aborts state and queue together',async({page})=>{
    await setup(page);
    expect(await page.evaluate(async()=>{
        const before=JSON.stringify([await qaDb.ler('estado:qa-alice'),await qaService.lerFila('qa-alice')]);
        let current=true;
        const transaction=qaDb.alterarDocumentos.bind(qaDb);
        qaDb.alterarDocumentos=(keys,callback)=>transaction(keys,docs=>{
            // The transaction has opened and completed its reads. Invalidate the
            // captured session before the service can issue its first write.
            current=false;return callback(docs);
        });
        try {
            await qaService.aplicarEdicao('qa-alice',qaState,{...qaState,tema:'escuro'},()=>[{id:'must-not-exist'}],()=>{},()=>current);
            return false;
        }catch(error){
            return error.code==='persistence/cancelled' && before===JSON.stringify([await qaDb.ler('estado:qa-alice'),await qaService.lerFila('qa-alice')]);
        }
    })).toBe(true);
    await page.reload();await setup(page);
    expect((await page.evaluate(()=>qaDb.ler('estado:qa-alice'))).dados.tema).toBeUndefined();
});

test('IDB real: a metadata write queued behind another tab revalidates its session',async({context,page})=>{
 await setup(page);const other=await context.newPage();await setup(other);
 await page.evaluate(()=>{
  window.qaEntered=false;
  window.qaHolding=qaService.coordenarSettings('qa-alice',async()=>{window.qaEntered=true;await new Promise(r=>window.qaRelease=r);});
 });
 await page.waitForFunction(()=>window.qaEntered);
 await other.evaluate(()=>{
  window.qaSessionCurrent=true;
  window.qaWriting=qaService.alterarFila('qa-alice',queue=>{
   if(!window.qaSessionCurrent)throw Object.assign(new Error('invalid session'),{code:'persistence/cancelled'});
   queue.conflicts=[];queue.enabled=false;return queue;
  }).then(()=>({saved:true}),e=>({code:e.code}));
  window.qaSessionCurrent=false;
 });
 await page.evaluate(async()=>{qaRelease();await qaHolding;});
 expect(await other.evaluate(()=>qaWriting)).toEqual({code:'persistence/cancelled'});
 expect(await page.evaluate(async()=>(await qaService.lerFila('qa-alice')).enabled)).toBeUndefined();
});
