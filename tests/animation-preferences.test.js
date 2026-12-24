import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Script } from "node:vm";

const ler = arquivo => readFileSync(new URL("../" + arquivo, import.meta.url), "utf8");

test('deslizamento sem cubo, animações ativas e Skeleton acessível', () => {
    { // Cenário: Deslizamento sem cubo e animacoes sempre ativas
    const codigo = ler("published-site/cube3d-preview.js");
    assert.doesNotThrow(() => new Script(codigo));
    assert.doesNotMatch(codigo, /startViewTransition|rotateY|abrir-configuracoes-animacoes/);
    assert.match(codigo, /translateX\(/);
    assert.match(codigo, /prefers-reduced-motion: reduce/);
    assert.match(codigo, /localStorage\.removeItem\("controleFinanceiro:animacoes-interface-v1"\)/);
    assert.match(ler("published-site/app.js"), /ANIMACOES_INTERFACE\.map\(tipo => \[tipo, true\]\)/);
    }
    { // Cenário: desativação visual e Skeleton acessível
    for (const arquivo of ["style.css", "published-site/style.css"]) {
        const css = ler(arquivo);
        for (const tipo of ["barras", "botoes", "lancamentos", "cartoes3d", "skeleton"]) {
            assert.ok(css.includes("data-animacao-" + tipo + "-desativada"), tipo);
        }
        assert.match(css, /@media \(prefers-reduced-motion: reduce\)/);
        assert.match(css, /carregando-esqueleto/);
    }
    for (const arquivo of ["index.html", "published-site/index.html"]) {
        const html = ler(arquivo);
        assert.equal((html.match(/class="carregando-esqueleto"/g) || []).length, 1);
        assert.match(html, /class="carregando-esqueleto" aria-hidden="true"/);
        assert.match(html, /localStorage\.(?:getItem|removeItem)\("controleFinanceiro:animacoes-interface-v1"\)/);
    }
    assert.match(ler("published-site/cube3d-preview.css"), /animacoes-interface-opcoes/);
    assert.match(ler("published-site/cube3d-preview.css"), /animacoes-interface-opcoes\[hidden\]/);
    }
});

test("botão Opções cresce sem perder a posição horizontal original", () => {
    for (const arquivo of ["style.css", "published-site/style.css"]) {
        const css = ler(arquivo);
        assert.match(css, /--menu-deslocamento-x: -50%/);
        assert.match(css, /--menu-deslocamento-x: 0%/);
        assert.match(css, /transform: translateX\(var\(--menu-deslocamento-x\)\) scale\(1\.08\)/);
        assert.match(css, /html\[data-animacao-botoes-desativada\] body \.ajustes-botao:active/);
        assert.match(css, /body \.ajustes-botao:active \{\s*transform: translateX\(var\(--menu-deslocamento-x\)\) !important;/);
        assert.match(css, /\.btn:not\(\.ajustes-botao\):not\(:disabled\):active/);
    }
});
