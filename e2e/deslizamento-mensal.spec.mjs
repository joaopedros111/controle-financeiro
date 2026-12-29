import {test,expect} from '@playwright/test';
test('flat monthly navigation follows pointer and commits once',async({context,page})=>{
 await context.route('**/*',r=>['127.0.0.1','localhost'].includes(new URL(r.request().url()).hostname)?r.continue():r.abort());
 await page.setViewportSize({width:414,height:896});
 await page.goto('/local-only.html');
 await expect(page.locator('html')).not.toHaveClass(/app-inicializando/);
 const main=page.locator('main.container'),month=page.locator('#mes'),year=page.locator('#ano');
 const period=async()=>Number(await year.inputValue())*12+Number(await month.inputValue());
 const initial=await period();
 await page.locator('#mes-proximo').click();
 await expect.poll(period).toBe(initial+1);
 await expect(main).not.toHaveClass(/month-sliding/);
 const heading=page.locator('.indicador-saldo');
 await heading.scrollIntoViewIfNeeded();
 const box=await heading.boundingBox();
 expect(box).not.toBeNull();
 await page.mouse.move(box.x+10,box.y+box.height/2);
 await page.mouse.down();
 await page.mouse.move(box.x+110,box.y+box.height/2,{steps:8});
 await expect(main).toHaveClass(/month-sliding/);
 expect(await main.evaluate(e=>new DOMMatrixReadOnly(getComputedStyle(e).transform).m41)).toBeGreaterThan(50);
 expect(await period()).toBe(initial+1);
 await page.mouse.up();
 await expect.poll(period).toBe(initial);
 await expect(main).not.toHaveClass(/month-sliding/);
 // Configuração de animação não existe no publicado: o gesto é o
 // comportamento, sem painel de aparência para abrir.
});
