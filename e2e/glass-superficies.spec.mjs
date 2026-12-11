import {test,expect} from '@playwright/test';
test('glass surfaces and full card toggle preserve independent actions',async({context,page})=>{
 await context.route('**/*',r=>['127.0.0.1','localhost'].includes(new URL(r.request().url()).hostname)?r.continue():r.abort());
 await page.setViewportSize({width:375,height:812});
 await page.goto('/local-only.html');
 await expect(page.locator('html')).not.toHaveClass(/app-inicializando/);
 for(const card of await page.locator('.visao-geral .indicadores > div').all()) await expect(card).toHaveCSS('background-image',/linear-gradient/);
 for(const [section,t] of [['despesas','despesa'],['entradas','receita']]){
  const card=page.locator('#secao-'+section),toggle=card.locator('button.bloco-retrair');
  await expect(card).toHaveCSS('background-image',/linear-gradient/);
  const before=await toggle.getAttribute('aria-expanded');
  await card.click({position:{x:8,y:8}});
  await expect(toggle).toHaveAttribute('aria-expanded',before==='true'?'false':'true');
  const after=await toggle.getAttribute('aria-expanded');
  await page.locator('#adicionar-'+t).click();
  await expect(page.locator('#dialogo-'+t)).toBeVisible();
  const marker=page.locator(t==='receita'?'#receita-recebido':'#despesa-pago');
  const markerBox=marker.locator('..');
  await expect(marker).toHaveCSS('border-radius','50%');
  await expect(markerBox).toHaveCSS('border-radius','999px');
  await expect(markerBox).toHaveCSS('background-image',/linear-gradient/);
  const checked=await marker.isChecked();
  await markerBox.locator('span').click();
  expect(await marker.isChecked()).toBe(!checked);
  await markerBox.locator('span').click();
  const summary=page.locator('#opcoes-'+t+' > summary');
  await expect(summary).toHaveCSS('padding-left','16px');
  await expect(summary).toHaveCSS('padding-right','16px');
  await expect(summary).toHaveCSS('padding-top','10px');
  await expect(summary).toHaveCSS('padding-bottom','10px');
  await expect(summary).toHaveCSS('border-radius','999px');
  await summary.click();
  await expect(page.locator('#opcoes-'+t)).toHaveAttribute('open','');
  await summary.click();
  await expect(toggle).toHaveAttribute('aria-expanded',after);
  await page.locator('#cancelar-'+t).click();
 }
 await page.locator('#abrir-ajustes').click();
 for(const id of ['idioma-interface','moeda-interface','escopo-csv']){
  await expect(page.locator('label[for="'+id+'"]')).toHaveCSS('background-image',/linear-gradient/);
  await expect(page.locator('#'+id)).toHaveCSS('background-image',/linear-gradient/);
 }
 await page.locator('#fechar-ajustes').click();
 await page.locator('#adicionar-despesa').click();
 await page.locator('#despesa-nome').fill('Synthetic clean');
 await page.locator('#despesa-valor').fill('25');
 await page.locator('#form-despesa button[type=submit]').click();
 const toggle=page.locator('#secao-despesas button.bloco-retrair');
 if(await toggle.getAttribute('aria-expanded')==='false') await toggle.click();
 const row=page.locator('.despesa[data-id]').filter({hasText:'Synthetic clean'});
 const group=row.locator('xpath=ancestor::details');
 if(await group.count() && !(await group.evaluate(e=>e.open))) await group.locator('summary').click();
 await expect(row).toHaveCSS('background-image','none');
 await expect(row.locator('.despesa-nome')).toHaveCSS('box-shadow','none');
 await row.locator('input[type=checkbox]').check();
 await expect(row.locator('input[type=checkbox]')).toBeChecked();
 await expect(toggle).toHaveAttribute('aria-expanded','true');
});
