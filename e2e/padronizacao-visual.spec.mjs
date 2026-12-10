import {test,expect} from '@playwright/test';
test('published financial headers and circular native status controls',async({context,page})=>{
  await context.route('**/*',route=>['127.0.0.1','localhost'].includes(new URL(route.request().url()).hostname)?route.continue():route.abort());
  await page.goto('/local-only.html');
  await expect(page.locator('html')).not.toHaveClass(/app-inicializando/);
  for(const width of [320,375,414,768]){
    await page.setViewportSize({width,height:900});
    for(const id of ['despesas','receitas']){
      const t=page.locator('[aria-controls="conteudo-'+id+'"]');
      if(await t.getAttribute('aria-expanded')==='true') await t.click();
    }
    const a=page.locator('#adicionar-despesa'),b=page.locator('#adicionar-receita');
    await expect(a).toBeVisible();await expect(b).toBeVisible();
    const x=await a.boundingBox(),y=await b.boundingBox();
    expect(Math.abs(x.width-y.width)).toBeLessThan(1);
    expect(Math.abs(x.height-y.height)).toBeLessThan(1);
    expect(x.height).toBeGreaterThanOrEqual(44);
    for(const id of ['secao-despesas','secao-entradas']){
      const metrics=await page.locator('#'+id).evaluate(el=>{
        const r=el.getBoundingClientRect(),h=el.querySelector('.bloco-topo').getBoundingClientRect();
        return {top:h.top-r.top,bottom:r.bottom-h.bottom,right:r.right-h.right,left:h.left-r.left};
      });
      expect(Math.abs(metrics.top-metrics.bottom)).toBeLessThan(2);
      expect(Math.abs(metrics.right-metrics.left)).toBeLessThan(2);
      expect(Math.abs(metrics.top-metrics.right)).toBeLessThan(2);
    }
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
  }
  await page.locator('#adicionar-receita').click();
  await page.locator('#receita-nome').fill('Synthetic visual income');
  await page.locator('#receita-valor').fill('100');
  await page.locator('#receita-recebido').setChecked(false);
  await page.locator('#form-receita button[type=submit]').click();
  await page.locator('[aria-controls="conteudo-receitas"]').click();
  await page.locator('#adicionar-despesa').click();
  await page.locator('#despesa-nome').fill('Synthetic visual expense');
  await page.locator('#despesa-valor').fill('25');
  await page.locator('#despesa-pago').setChecked(false);
  await page.locator('#form-despesa button[type=submit]').click();
  const toggle=page.locator('[aria-controls="conteudo-despesas"]');
  if(await toggle.getAttribute('aria-expanded')==='false') await toggle.click();
  const group=page.locator('#lista-despesas details').first();
  if(await group.count() && await group.getAttribute('open')===null) await group.locator('summary').click();
  for(const selector of ['.recebido-receita','.pago-despesa']){
    const c=page.locator(selector).first();
    if(selector==='.recebido-receita' && !(await c.isVisible())){
      const t=page.locator('[aria-controls="conteudo-receitas"]');
      if(await t.getAttribute('aria-expanded')==='false')await t.click();
    }
    await expect(c).toBeVisible();
    await expect(c).toHaveCSS('border-top-left-radius','50%');
    const box=await c.boundingBox();expect(Math.abs(box.width-box.height)).toBeLessThan(1);
    await c.check();await expect(c).toBeChecked();
    await c.uncheck();await expect(c).not.toBeChecked();
  }
});
