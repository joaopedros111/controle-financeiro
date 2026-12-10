import { test, expect } from '@playwright/test';

test('Panorama keeps savings in the summary and readable category bars on mobile and desktop', async ({ context, page }, testInfo) => {
    await context.route('**/*', route => ['127.0.0.1', 'localhost'].includes(new URL(route.request().url()).hostname)
        ? route.continue() : route.abort('blockedbyclient'));
    await page.addInitScript(() => {
        const now = new Date();
        const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
        localStorage.setItem('controleFinanceiro:v3', JSON.stringify({ versao: 3, categorias: ['Moradia', 'Outros', 'Alimentacao e compras para casa e lazer'],
            meses: { [month]: { receitas: [], despesas: [
                { id: 'visual-a', nome: 'Synthetic A', categoria: 'Moradia', valor: 30 },
                { id: 'visual-b', nome: 'Synthetic B', categoria: 'Outros', valor: 10 },
                { id: 'visual-c', nome: 'Synthetic C', categoria: 'Alimentacao e compras para casa e lazer', valor: 2 }
            ] } }, orcamentos: { padrao: {}, meses: {} } }));
    });
    await page.goto('/local-only.html');
    await expect(page.locator('html')).not.toHaveClass(/app-inicializando/);
    await expect(page.locator('#grafico-mensal, .grafico-meses, #detalhe-grafico-mensal')).toHaveCount(0);
    await expect(page.locator('.resumo .indicadores dt')).toHaveCount(4);
    await expect(page.locator('#variacao-despesas, #variacao-periodo, .categoria-total')).toHaveCount(0);
    await expect(page.locator('.grafico-bloco #taxa-economia, #total-grafico-categorias, .panorama-indicadores')).toHaveCount(0);
    await expect(page.locator('.resumo .economia-saldo #taxa-economia')).toHaveCount(1);
    await expect(page.locator('#titulo-grafico')).toContainText('Detalhamento de gastos');
    await expect(page.locator('.categoria-trilho').first()).toHaveCSS('height', '8px');
    for (const width of [320, 375, 390, 414, 1280]) {
        await page.setViewportSize({ width, height: 896 });
        for (const language of ['pt-BR', 'en', 'es', 'fr', 'de', 'ja']) {
            await page.locator('#abrir-ajustes').click();
    await page.locator('[data-ajustes-abrir="preferencias"]').click();
            await page.locator('#idioma-interface').selectOption(language);
            await page.keyboard.press('Escape');
            const layout = await page.evaluate(() => {
                const cards = [...document.querySelectorAll('.resumo .indicadores > div'), document.querySelector('.compromisso-legenda')];
                const legendContainer = document.querySelector('.compromisso-legenda');
                const legend = [...legendContainer.children].map(el => el.getBoundingClientRect());
                const legendFits = legend.reduce((width, el) => width + el.width, 0)
                    + parseFloat(getComputedStyle(legendContainer).columnGap) * (legend.length - 1) <= legendContainer.clientWidth + 1;
                const padding = selector => { const s = getComputedStyle(document.querySelector(selector)); return [s.paddingTop, s.paddingRight, s.paddingBottom, s.paddingLeft].join(' '); };
                const categories = document.querySelector('.grafico-categorias').getBoundingClientRect();
                const container = document.querySelector('.panorama-graficos').getBoundingClientRect();
                return {
                    sharedTracks: [...document.querySelectorAll('.categoria-trilho')].every(el => {
                        const first = document.querySelector('.categoria-trilho').getBoundingClientRect();
                        const track = el.getBoundingClientRect();
                        return Math.abs(first.left - track.left) < 1 && Math.abs(first.width - track.width) < 1;
                    }),
                    compactRows: [...document.querySelectorAll('.grafico-categoria-item')].every(row => {
                        const name = row.querySelector('.grafico-categoria-nome').getBoundingClientRect();
                        const measure = row.querySelector('.grafico-categoria-valor').getBoundingClientRect();
                        const percent = row.querySelector('.grafico-categoria-percentual').getBoundingClientRect();
                        const bar = row.querySelector('.categoria-trilho').getBoundingClientRect();
                        const bounds = row.getBoundingClientRect();
                        if (innerWidth <= 600) {
                            const verificacoes = {
                                altura: bounds.height < 100,
                                larguraBarra: bar.width >= 28,
                                alturaBarra: bar.height >= 6,
                                bordaEsquerda: bar.left >= bounds.left - 1,
                                bordaDireita: bar.right <= bounds.right + 1,
                                bordaInferior: bar.bottom <= bounds.bottom + 1,
                                nomeValor: name.right <= measure.left + 1,
                                valorPercentual: measure.right <= percent.left + 1
                            };
                            return Object.values(verificacoes).every(Boolean);
                        }
                        return bounds.height < 30 && bar.width >= 32
                            && name.right <= measure.left && measure.right <= percent.left
                            && Math.abs((name.top + name.bottom) / 2 - (bar.top + bar.bottom) / 2) < 1;
                    }),
                    aligned: !legendFits || legend.every(el => Math.abs((el.top + el.bottom) / 2 - (legend[0].top + legend[0].bottom) / 2) < 1),
                    overlap: legend.some((a, i) => legend.slice(i + 1).some(b => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top)),
                    samePadding: padding('.resumo') === padding('.grafico-bloco'),
                    fullWidth: Math.abs(categories.width - container.width) < 1,
                    overflow: document.documentElement.scrollWidth > innerWidth,
                    clipped: [...cards, ...document.querySelectorAll('.grafico-categoria-item')].some(card => [card, ...card.querySelectorAll('dt, dd, small, #taxa-economia, .grafico-categoria-nome, .grafico-categoria-valor, .grafico-categoria-percentual')]
                        .some(el => el.scrollWidth > el.clientWidth + 1))
                };
            });
            expect(layout, width + 'px / ' + language).toEqual({
                sharedTracks: true, compactRows: true, aligned: true, overlap: false, samePadding: true, fullWidth: true, overflow: false, clipped: false
            });
            const names = await page.locator('.grafico-categoria-nome > span:last-child').allTextContents();
            expect(names).toEqual(await page.locator('.despesa-grupo-categoria').allTextContents());
            if (language === 'pt-BR' && [320, 1280].includes(width)) {
                await page.locator('.grafico-bloco').screenshot({ path: testInfo.outputPath('panorama-' + width + '.png') });
            }
        }
    }
    await page.locator('#alternar-visibilidade-resumo').click();
    await expect(page.locator('#taxa-economia')).toHaveText('••••');
    await expect(page.locator('#barra')).toHaveCSS('visibility', 'hidden');
    await expect(page.locator('#barra')).toHaveCSS('display', 'flex');
});
