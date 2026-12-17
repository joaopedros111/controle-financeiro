import {test,expect} from '@playwright/test';
test('spending detail is an inset glass card with extra spacing above actions',async({context,page})=>{
 await context.route('**/*',r=>['127.0.0.1','localhost'].includes(new URL(r.request().url()).hostname)?r.continue():r.abort());
 await page.goto('/local-only.html');
 await expect(page.locator('html')).not.toHaveClass(/app-inicializando/);
 const card=page.locator('.visao-geral .categorias-retratil'),summary=card.locator('summary'),actions=card.locator('.acoes-financeiras-inicio'),segmented=actions.locator('.acoes-segmentadas');
 await expect(segmented).toHaveAttribute('role','group');
 await expect(segmented).toHaveCSS('border-radius','999px');
 await expect(segmented).toHaveCSS('padding-top','4px');
 const segments=await segmented.evaluate(e=>{const [a,b]=[...e.querySelectorAll('button')].map(x=>({rect:x.getBoundingClientRect(),bg:getComputedStyle(x).backgroundColor}));return {sameRow:Math.abs(a.rect.y-b.rect.y)<2,adjacent:Math.abs(a.rect.right-b.rect.left)<2,sameWidth:Math.abs(a.rect.width-b.rect.width)<2,raisedFirst:a.bg!==b.bg&&b.bg==='rgba(0, 0, 0, 0)'};});
 expect(segments).toEqual({sameRow:true,adjacent:true,sameWidth:true,raisedFirst:true});
 for(const width of [320,375,414,768]){
  await page.setViewportSize({width,height:896});
  await expect(card).toHaveCSS('border-radius','28px');
  await expect(card).toHaveCSS('background-image',/linear-gradient/);
  await expect(summary).toHaveCSS('background-image','none');
  await expect(actions).toHaveCSS('padding-top','24px');
  await expect(actions).toHaveCSS('padding-left','14px');
  await expect(actions).toHaveCSS('padding-right','14px');
  const delta=await card.evaluate(e=>{const a=e.getBoundingClientRect(),b=document.querySelector('.visao-geral .indicadores').getBoundingClientRect();return Math.max(Math.abs(a.left-b.left),Math.abs(a.right-b.right));});
  expect(delta).toBeLessThan(2);
  await summary.click();
  await expect(actions).toBeHidden();
  await expect(card.locator('.panorama-graficos')).toBeHidden();
  await summary.click();
  await expect(actions).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
 }
 await page.locator('#abrir-categorias-orcamento').click();
 await expect(page.locator('#dialogo-orcamentos')).toBeVisible();
 await page.locator('#dialogo-orcamentos [data-orcamento-voltar]:visible').click();
 await page.locator('#abrir-limites-orcamento').click();
 await expect(page.locator('#dialogo-orcamentos')).toBeVisible();
});
