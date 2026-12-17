import {test,expect} from '@playwright/test';
test('compact transactions preserve creation, payment, editing and deletion',async({context,page})=>{
 await context.route('**/*',r=>['127.0.0.1','localhost'].includes(new URL(r.request().url()).hostname)?r.continue():r.abort());
 await page.setViewportSize({width:414,height:896});
 await page.goto('/local-only.html');
 await expect(page.locator('html')).not.toHaveClass(/app-inicializando/);
 const a=await page.locator('#abrir-categorias-orcamento').boundingBox(),b=await page.locator('#abrir-limites-orcamento').boundingBox();
 expect(a).not.toBeNull();expect(b).not.toBeNull();expect(b.y).toBeGreaterThanOrEqual(a.y+a.height-1);
 for(const t of ['receita','despesa']){
  await page.locator('#adicionar-'+t).click();
  const dialog=page.locator('#dialogo-'+t),options=page.locator('#opcoes-'+t);
  await expect(dialog).toBeVisible();
  await expect(options).not.toHaveAttribute('open','');
  await expect(page.locator('#excluir-edicao-'+t)).not.toBeVisible();
  await options.locator('summary').click();
  await expect(options).toHaveAttribute('open','');
  await expect(page.locator(t==='receita'?'#receita-repetir':'#despesa-tipo')).toBeVisible();
  await options.locator('summary').click();
  await page.locator('#'+t+'-nome').fill('Synthetic compact '+t);
  await page.locator('#'+t+'-valor').fill('42');
  await page.locator('#form-'+t+' button[type="submit"]').click();
  await expect(dialog).not.toBeVisible();
  const toggle=page.locator('[aria-controls="conteudo-'+(t==='receita'?'receitas':'despesas')+'"]');
  if(await toggle.getAttribute('aria-expanded')==='false') await toggle.click();
  const row=page.locator('.'+t+'[data-id]').filter({hasText:'Synthetic compact '+t});
  await expect(row).toHaveCount(1);
  await expect(row.locator('.remover-'+t)).not.toBeVisible();
  const check=row.locator('input[type=checkbox]');
  await check.check();
  await expect(check).toBeChecked();
  await expect(dialog).not.toBeVisible();
  await row.locator('.editar-'+t).click();
  await expect(dialog).toBeVisible();
  await page.locator('#'+t+'-nome').fill('Synthetic edited '+t);
  await page.locator('#form-'+t+' button[type=submit]').click();
  const edited=page.locator('.'+t+'[data-id]').filter({hasText:'Synthetic edited '+t});
  await expect(edited).toHaveCount(1);
  await expect(edited.locator('input[type=checkbox]')).toBeChecked();
  await edited.locator('.editar-'+t).click();
  await page.locator('#excluir-edicao-'+t).click();
  await expect(dialog).not.toBeVisible();
  await expect(edited).toHaveCount(0);
 }
 await page.locator('#abrir-ajustes').click();
 await expect(page.locator('#dialogo-ajustes .diagnostico-avancado')).toHaveCount(2);
 await expect(page.locator('#diagnostico-app')).not.toBeVisible();
 await page.locator('#diagnostico-app').locator('..').locator('summary').click();
 await expect(page.locator('#diagnostico-app')).toBeVisible();
 await page.locator('#fechar-ajustes').click();
 for(const width of [320,375,414,768]){
  await page.setViewportSize({width,height:896});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
 }
});
