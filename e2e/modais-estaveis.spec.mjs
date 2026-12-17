import { test, expect } from '@playwright/test';
test('graph controls collapse together and dialogs remain centered throughout entry', async ({context,page})=>{
 await context.route('**/*',r=>['127.0.0.1','localhost'].includes(new URL(r.request().url()).hostname)?r.continue():r.abort());
 await page.setViewportSize({width:414,height:896});
 await page.goto('/local-only.html');
 await expect(page.locator('html')).not.toHaveClass(/app-inicializando/);
 const categories=page.locator('#abrir-categorias-orcamento'), limits=page.locator('#abrir-limites-orcamento');
 const graph=page.locator('.categorias-retratil');
 await expect(categories).toBeVisible();
 await graph.locator('summary').click();
 await expect(categories).not.toBeVisible();
 await expect(limits).not.toBeVisible();
 await graph.locator('summary').click();
 await expect(categories).toBeVisible();
 await expect(limits).toBeVisible();
 // Controle segmentado: Categorias é o segmento elevado (fundo opaco),
 // Limites fica transparente sobre a trilha, que tem fundo próprio.
 expect(await categories.evaluate(e=>getComputedStyle(e).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)');
 expect(await limits.evaluate(e=>getComputedStyle(e).backgroundColor)).toBe('rgba(0, 0, 0, 0)');
 expect(await page.locator('.acoes-segmentadas').evaluate(e=>getComputedStyle(e).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)');
 for(const width of [375,768]){
  await page.setViewportSize({width,height:896});
  for(const [trigger,id,close] of [
   ['#abrir-categorias-orcamento','dialogo-orcamentos','[data-orcamento-voltar]'],
   ['#abrir-limites-orcamento','dialogo-orcamentos','[data-orcamento-voltar]'],
   ['#adicionar-despesa','dialogo-despesa','#cancelar-despesa'],
   ['#adicionar-receita','dialogo-receita','#cancelar-receita'],
   ['#abrir-ajustes','dialogo-ajustes','#fechar-ajustes']
  ]){
   const frames=await page.evaluate(async ({trigger,id})=>{
    const d=document.getElementById(id);
    document.querySelector(trigger).click();
    const frames=[];
    for(let i=0;i<16;i++){
     const b=d.getBoundingClientRect(),v=window.visualViewport;
     frames.push({open:d.open,x:Math.abs(b.x+b.width/2-innerWidth/2),y:Math.abs(b.y+b.height/2-(v?v.offsetTop+v.height/2:innerHeight/2)),top:b.top,bottom:b.bottom,h:v?v.offsetTop+v.height:innerHeight});
     await new Promise(requestAnimationFrame);
    }
    return frames;
   },{trigger,id});
   for(const f of frames){expect(f.open).toBe(true);expect(f.x).toBeLessThan(3);expect(f.y).toBeLessThan(3);expect(f.top).toBeGreaterThanOrEqual(0);expect(f.bottom).toBeLessThanOrEqual(f.h+2);}
   if(id==='dialogo-ajustes'){
    const marker=page.locator('#mostrar-resumo-mes');
    await expect(marker).toHaveCSS('border-radius','50%');
    await marker.uncheck(); await expect(marker).not.toBeChecked(); await marker.check();
   }
   await page.locator('#'+id).locator(close).first().click();
   await expect(page.locator('#'+id)).not.toBeVisible();
  }
 }
});