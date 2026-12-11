import {test,expect} from '@playwright/test';
test('refined controls use MotoCore glass, symmetric spacing and pill selectors',async({context,page})=>{
 await context.route('**/*',r=>['127.0.0.1','localhost'].includes(new URL(r.request().url()).hostname)?r.continue():r.abort());
 await page.setViewportSize({width:414,height:896});
 await page.goto('/local-only.html');
 await expect(page.locator('html')).not.toHaveClass(/app-inicializando/);
 for(const width of [320,375,414,768]){
  await page.setViewportSize({width,height:896});
  const buttons=page.locator('.acoes-financeiras-inicio');
  await expect(buttons).toHaveCSS('padding-left','14px');
  await expect(buttons).toHaveCSS('padding-right','14px');
  const alignment=await buttons.evaluate(e=>{
    const b=e.getBoundingClientRect(),p=e.closest('.categorias-retratil').getBoundingClientRect();
    return Math.max(Math.abs(b.left-p.left),Math.abs(b.right-p.right));
  });
  expect(alignment).toBeLessThan(2);
  for(const selector of ['#abrir-categorias-orcamento','#abrir-limites-orcamento','#abrir-ajustes','#adicionar-despesa']){
   expect(await page.locator(selector).evaluate(e=>getComputedStyle(e).backgroundImage)).toContain('linear-gradient');
  }
  await page.locator('#abrir-ajustes').click();
  for(const label of await page.locator('[aria-labelledby="titulo-tela-inicial"] .ajuste-alternancia').all()){
   await expect(label).toHaveCSS('padding-top','10px');
   await expect(label).toHaveCSS('padding-bottom','10px');
   const delta=await label.evaluate(e=>{const a=e.getBoundingClientRect(),b=e.querySelector('span').getBoundingClientRect();return Math.abs((b.top-a.top)-(a.bottom-b.bottom));});
   expect(delta).toBeLessThan(2);
  }
  for(const id of ['idioma-interface','moeda-interface','escopo-csv']){
   await expect(page.locator('#'+id)).toHaveCSS('border-radius','999px');
  }
  await page.locator('#fechar-ajustes').click();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
 }
 for(const theme of ['escuro','rosa','pangolim','claro']){
  await page.locator('#alternar-tema').click();
  await expect(page.locator('html')).toHaveAttribute('data-tema',theme);
  expect(await page.locator('#abrir-categorias-orcamento').evaluate(e=>getComputedStyle(e).backgroundImage)).toContain('linear-gradient');
 }
});
