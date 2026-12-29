import {test,expect} from '@playwright/test';

// Smoke visual + comportamento que vivia nos 8 specs glass/cápsula
// (acabamento-glass, glass-superficies, refinamento-glass, barra-capsula,
// detalhamento-interno, interface-compacta, simplificacao-interface,
// modais-estaveis), fundidos em 2026-12-24. As asserções de CSS computado
// (rgba, blur, raio, sombra, padding) saíram: quebravam a cada ajuste visual
// sem indicar bug. Ficou o comportamento e um smoke de layout.

const abrirLocal=async({context,page})=>{
 await context.route('**/*',r=>['127.0.0.1','localhost'].includes(new URL(r.request().url()).hostname)?r.continue():r.abort());
 await page.setViewportSize({width:414,height:896});
 await page.goto('/local-only.html');
 await expect(page.locator('html')).not.toHaveClass(/app-inicializando/);
};

test('compact transactions preserve creation, payment, editing and deletion',async({context,page})=>{
 await abrirLocal({context,page});
 for(const t of ['receita','despesa']){
  await page.locator('#nav-adicionar').click(); await page.locator('#adicionar-escolha-'+t).click();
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
});

test('single settings page and direct budget dialogs',async({context,page})=>{
 await abrirLocal({context,page});
 // Categorias/Limites só pelo menu de opções; Voltar retorna a Ajustes.
 for(const selector of ['#abrir-categorias-orcamento','#abrir-limites-orcamento']){
  await expect(page.locator(selector)).not.toBeVisible();
  await page.locator('[data-nav="ajustes"]').click();
  await page.locator(selector).click();
  await expect(page.locator('#dialogo-orcamentos')).toBeVisible();
  expect(await page.locator('#dialogo-orcamentos').evaluate(e=>e.matches(':modal'))).toBe(true);
  await page.locator('#dialogo-orcamentos [data-orcamento-voltar]:visible').click();
  await expect(page.locator('#dialogo-orcamentos')).not.toBeVisible();
  await expect(page.locator('#dialogo-ajustes')).toBeVisible();
  await page.locator('#fechar-ajustes').click();
 }
 await page.locator('[data-nav="ajustes"]').click();
 const dialog=page.locator('#dialogo-ajustes');
 await expect(dialog).toBeVisible();
 for(const selector of ['#abrir-categorias-orcamento','#abrir-limites-orcamento','#idioma-interface','#moeda-interface','#exportar-backup','#importar-backup','#atualizar-app']) await expect(dialog.locator(selector)).toBeVisible();
 for(const selector of ['[data-ajustes-abrir]','#densidade-interface','#posicao-botao-menu','#transparencia-botao-menu','#tamanho-botao-menu','#abrir-configuracoes-animacoes','#mostrar-graficos']) await expect(dialog.locator(selector)).toHaveCount(0);
 // The local-only fixture intentionally strips the entire sync section.
 await expect(dialog.locator('#entrar-google')).toHaveCount(0);
 await expect(dialog.locator('.diagnostico-avancado')).toHaveCount(2);
 await expect(page.locator('#diagnostico-app')).not.toBeVisible();
 await page.locator('#diagnostico-app').locator('..').locator('summary').click();
 await expect(page.locator('#diagnostico-app')).toBeVisible();
 await page.locator('#fechar-ajustes').click();
 await expect(dialog).not.toBeVisible();
});

test('visual smoke: period bar, section toggles, centered modal, no overflow',async({context,page})=>{
 await abrirLocal({context,page});
 // Barra de período visível e navegação de mês ida e volta.
 const nav=page.locator('.periodo');
 await expect(nav).toBeVisible();
 const month=page.locator('#mes'),year=page.locator('#ano'),main=page.locator('main.container');
 const before=await month.inputValue(),beforeYear=await year.inputValue();
 const next=Number(before)===12?'1':String(Number(before)+1);
 const nextYear=String(Number(beforeYear)+(Number(before)===12?1:0));
 await page.locator('#mes-proximo').click();
 await expect(month).toHaveValue(next);
 await expect(year).toHaveValue(nextYear);
 await expect(main).not.toHaveClass(/month-sliding/);
 await page.locator('#mes-anterior').click();
 await expect(month).toHaveValue(before);
 await expect(year).toHaveValue(beforeYear);
 await expect(main).not.toHaveClass(/month-sliding/);
 // Título inteiro alterna a seção; gráfico recolhe categorias/limites juntos.
 for(const [section,content] of [['despesas','despesas'],['entradas','receitas']]){
  const b=page.locator('#secao-'+section+' .bloco-titulo-retratil button');
  const expanded=await b.getAttribute('aria-expanded');
  await b.locator('span').click();
  await expect(b).toHaveAttribute('aria-expanded',expanded==='true'?'false':'true');
  await expect(page.locator('#conteudo-'+content))[expanded==='true'?'toBeHidden':'toBeVisible']();
  await b.locator('span').click();
  await expect(b).toHaveAttribute('aria-expanded',expanded);
 }
 // Sem detalhamento/gráficos na tela inicial.
 await expect(page.locator('.grafico-bloco')).toHaveCount(0);
 await expect(page.locator('#abrir-categorias-orcamento')).not.toBeVisible();
 await expect(page.locator('#abrir-limites-orcamento')).not.toBeVisible();
 // Modal centrado na viewport.
 await page.locator('[data-nav="ajustes"]').click();
 const ajustes=page.locator('#dialogo-ajustes');
 await expect(ajustes).toBeVisible();
 const box=await ajustes.boundingBox();
 expect(box).not.toBeNull();
 expect(Math.abs(box.x+box.width/2-414/2)).toBeLessThan(3);
 expect(box.y).toBeGreaterThanOrEqual(0);
 expect(box.y+box.height).toBeLessThanOrEqual(896+2);
 await page.locator('#fechar-ajustes').click();
 await expect(ajustes).not.toBeVisible();
 // Sem overflow horizontal nas larguras usuais.
 for(const width of [320,375,414,768]){
  await page.setViewportSize({width,height:896});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
  await expect(nav).toBeVisible();
 }
});
