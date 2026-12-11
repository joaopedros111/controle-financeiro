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
 await page.evaluate(()=>{document.body.style.minHeight='220vh';window.scrollTo(0,300)});
 await expect(nav).toHaveCSS('position','sticky');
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
