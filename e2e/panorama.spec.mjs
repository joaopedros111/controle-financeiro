import { test, expect } from '@playwright/test';

// Sem a seção "Detalhamento de gastos": o resumo mantém a taxa de economia
// e Categorias/Limites só abrem pelo menu de opções (Ajustes).
test('Summary keeps savings, home has no spending details and budgets open from settings', async ({ context, page }) => {
    await context.route('**/*', route => ['127.0.0.1', 'localhost'].includes(new URL(route.request().url()).hostname)
        ? route.continue() : route.abort('blockedbyclient'));
    await page.addInitScript(() => {
        const now = new Date();
        const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
        localStorage.setItem('controleFinanceiro:v3', JSON.stringify({ versao: 3, categorias: ['Moradia', 'Outros'],
            meses: { [month]: { receitas: [], despesas: [
                { id: 'visual-a', nome: 'Synthetic A', categoria: 'Moradia', valor: 30 },
                { id: 'visual-b', nome: 'Synthetic B', categoria: 'Outros', valor: 10 }
            ] } }, orcamentos: { padrao: {}, meses: {} } }));
    });
    await page.goto('/local-only.html');
    await expect(page.locator('html')).not.toHaveClass(/app-inicializando/);
    await expect(page.locator('.resumo .indicadores dt')).toHaveCount(4);
    await expect(page.locator('.resumo .economia-saldo #taxa-economia')).toHaveCount(1);
    await expect(page.locator('.grafico-bloco, #titulo-grafico, .panorama-graficos, #barra, #mostrar-graficos')).toHaveCount(0);
    await expect(page.locator('#abrir-categorias-orcamento')).not.toBeVisible();
    await expect(page.locator('#abrir-limites-orcamento')).not.toBeVisible();
    for (const [botao, painel] of [['#abrir-categorias-orcamento', '#painel-categorias-orcamento'],
                                   ['#abrir-limites-orcamento', '#painel-limites-orcamento']]) {
        await page.locator('[data-nav="ajustes"]').click();
        await page.locator(botao).click();
        await expect(page.locator('#dialogo-orcamentos')).toBeVisible();
        await expect(page.locator(painel)).toBeVisible();
        await page.locator('#dialogo-orcamentos [data-orcamento-voltar]:visible').click();
        await expect(page.locator('#dialogo-orcamentos')).not.toBeVisible();
        await expect(page.locator('#dialogo-ajustes')).toBeVisible();
        await page.locator('#fechar-ajustes').click();
    }
    await page.locator('#alternar-visibilidade-resumo').click();
    await expect(page.locator('#taxa-economia')).toHaveText('••••');
});
