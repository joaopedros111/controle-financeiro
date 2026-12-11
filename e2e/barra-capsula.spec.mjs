import {test,expect} from '@playwright/test';
test('sticky period navigation clips its background to the pill shape',async({context,page})=>{
 await context.route('**/*',r=>['127.0.0.1','localhost'].includes(new URL(r.request().url()).hostname)?r.continue():r.abort());
 await page.setViewportSize({width:375,height:812});
 await page.goto('/local-only.html');
 await expect(page.locator('html')).not.toHaveClass(/app-inicializando/);
 const nav=page.locator('.periodo');
 await expect(nav).toHaveCSS('border-radius','999px');
 await expect(nav).toHaveCSS('clip-path',/inset\(0px round 999px\)/);
 await expect(nav).toHaveCSS('backdrop-filter','none');
 await expect(nav).toHaveCSS('overflow','hidden');
 const protection=page.locator('.periodo-protecao'),scroll=page.locator('#conteudo-rolavel');
 await expect(protection).toHaveCSS('position','relative');
 await expect(nav).toHaveCSS('position','relative');
 await expect(scroll).toHaveCSS('overflow-y','auto');
 for(const width of [320,375,414,768]){
  await page.setViewportSize({width,height:812});
  await expect.poll(()=>nav.evaluate(e=>{
   const b=e.getBoundingClientRect(),s=document.getElementById('conteudo-rolavel').getBoundingClientRect();
   return Math.abs(s.top-(b.top+b.height/2));
  })).toBeLessThan(1);
 }
 await page.setViewportSize({width:375,height:812});
 await scroll.evaluate(e=>{const extra=document.createElement('div');extra.style.height='150vh';e.append(extra);e.scrollTop=300;});
 await expect.poll(()=>scroll.evaluate(e=>e.scrollTop)).toBeGreaterThan(100);
 const corner=await nav.evaluate(e=>{
  const b=e.getBoundingClientRect(),s=document.getElementById('conteudo-rolavel');
  const hits=[b.left+2,b.right-2].map(x=>document.elementFromPoint(x,b.top+2));
  return hits.every(hit=>hit&&!s.contains(hit));
 });
 expect(corner).toBe(true);
 expect(await page.evaluate(()=>window.scrollY)).toBe(0);
 const saved=await scroll.evaluate(e=>e.scrollTop);
 await page.locator('#abrir-ajustes').click();
 await expect(page.locator('#dialogo-ajustes')).toBeVisible();
 await page.locator('#fechar-ajustes').click();
 await expect.poll(()=>scroll.evaluate(e=>e.scrollTop)).toBe(saved);
 const month=page.locator('#mes');
 const year=page.locator('#ano'),main=page.locator('main.container');
 const before=await month.inputValue(),beforeYear=await year.inputValue();
 const next=Number(before)===12?'1':String(Number(before)+1);
 const nextYear=String(Number(beforeYear)+(Number(before)===12?1:0));
 await page.locator('#mes-proximo').click();
 // The real navigation commits after the outgoing slide, and ignores clicks
 // while the incoming slide is still running. Wait for both observable states.
 await expect(month).toHaveValue(next);
 await expect(year).toHaveValue(nextYear);
 await expect(main).not.toHaveClass(/month-sliding/);
 await page.locator('#mes-anterior').click();
 await expect(month).toHaveValue(before);
 await expect(year).toHaveValue(beforeYear);
 await expect(main).not.toHaveClass(/month-sliding/);
});
