import {test,expect} from '@playwright/test';
test('whole title toggles and settings shells are rounded',async({context,page})=>{
 await context.route('**/*',r=>['127.0.0.1','localhost'].includes(new URL(r.request().url()).hostname)?r.continue():r.abort());
 await page.setViewportSize({width:375,height:812});
 await page.goto('/local-only.html');
 await expect(page.locator('html')).not.toHaveClass(/app-inicializando/);
 for(const [section,content] of [['despesas','despesas'],['entradas','receitas']]){
  const b=page.locator('#secao-'+section+' .bloco-titulo-retratil button');
  const before=await b.getAttribute('aria-expanded');
  await b.locator('span').click();
  await expect(b).toHaveAttribute('aria-expanded',before==='true'?'false':'true');
  await expect(page.locator('#conteudo-'+content))[before==='true'?'toBeHidden':'toBeVisible']();
  await expect(b).toHaveCSS('border-radius','999px');
  await expect(b.locator('svg')).toHaveCSS('box-shadow','none');
 }
 await expect(page.locator('#titulo-grafico')).toHaveCSS('padding-left','14px');
 await page.locator('#abrir-ajustes').click();
 for(const id of ['idioma-interface','moeda-interface','escopo-csv']){
  await expect(page.locator('label[for="'+id+'"]')).toHaveCSS('border-radius','999px');
  await expect(page.locator('#'+id)).toHaveCSS('border-radius','999px');
 }
 for(const summary of await page.locator('.diagnostico-avancado > summary').all()){
  await expect(summary).toHaveCSS('padding-left','16px');
  await expect(summary).toHaveCSS('padding-right','16px');
 }
 await page.locator('#fechar-ajustes').click();
 for(const width of [320,375,414,768]){
  await page.setViewportSize({width,height:812});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
 }
});
