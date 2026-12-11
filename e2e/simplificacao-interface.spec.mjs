import {test,expect} from '@playwright/test';
test('single settings page and direct budget dialogs with fixed visual preferences',async({context,page})=>{
 await context.route('**/*',r=>['127.0.0.1','localhost'].includes(new URL(r.request().url()).hostname)?r.continue():r.abort());
 await page.addInitScript(()=>{
  localStorage.setItem('controleFinanceiro:preferencias-menu',JSON.stringify({posicao:'arrastavel',transparencia:70,tamanhoBotao:76,densidade:100,x:12,y:20}));
  localStorage.setItem('controleFinanceiro:animacoes-interface-v1',JSON.stringify({mes:false,botoes:false}));
 });
 await page.setViewportSize({width:414,height:896});
 await page.goto('/local-only.html');
 await expect(page.locator('html')).not.toHaveClass(/app-inicializando/);
 const settings=page.locator('#abrir-ajustes');
 await expect(settings).toHaveCSS('width','60px');
 await expect(settings).toHaveCSS('height','60px');
 await expect(page.locator('body')).toHaveAttribute('data-posicao-menu','centro');
 expect(await page.locator('html').evaluate(e=>e.style.getPropertyValue('--menu-transparencia'))).toBe('80%');
 expect(await page.locator('body').evaluate(e=>e.style.getPropertyValue('--densidade-bloco-vertical'))).toBe('8px');
 await expect(page.locator('html')).not.toHaveAttribute('data-animacao-mes-desativada','');
 for(const width of [320,375,414,768]){
  await page.setViewportSize({width,height:896});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
 }
 await page.locator('#alternar-tema').click();
 await expect(page.locator('html')).toHaveAttribute('data-tema','escuro');
 await page.locator('#alternar-tema').click();
 await expect(page.locator('html')).toHaveAttribute('data-tema','rosa');
 await page.locator('#alternar-tema').click();
 await expect(page.locator('html')).toHaveAttribute('data-tema','pangolim');
 await page.locator('#alternar-tema').click();
 await expect(page.locator('html')).toHaveAttribute('data-tema','claro');
 for(const selector of ['#abrir-categorias-orcamento','#abrir-limites-orcamento']){
  await page.locator(selector).click();
  await expect(page.locator('#dialogo-orcamentos')).toBeVisible();
  await expect(page.locator('#dialogo-ajustes')).not.toBeVisible();
  expect(await page.locator('#dialogo-orcamentos').evaluate(e=>e.matches(':modal'))).toBe(true);
  await page.locator('#dialogo-orcamentos [data-orcamento-voltar]:visible').click();
  await expect(page.locator('#dialogo-orcamentos')).not.toBeVisible();
  await expect(page.locator('#dialogo-ajustes')).not.toBeVisible();
 }
 await settings.click();
 const dialog=page.locator('#dialogo-ajustes');
 await expect(dialog).toBeVisible();
 for(const selector of ['#mostrar-graficos','#idioma-interface','#moeda-interface','#exportar-backup','#importar-backup','#atualizar-app']) await expect(dialog.locator(selector)).toBeVisible();
 for(const selector of ['[data-ajustes-abrir]','#densidade-interface','#posicao-botao-menu','#transparencia-botao-menu','#tamanho-botao-menu','#abrir-configuracoes-animacoes','#alternar-tema','#abrir-categorias-orcamento']) await expect(dialog.locator(selector)).toHaveCount(0);
 // The local-only fixture intentionally strips the entire sync section.
 await expect(dialog.locator('#entrar-google')).toHaveCount(0);
 await page.locator('#fechar-ajustes').click();
 await expect(dialog).not.toBeVisible();
});
