import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const app = readFileSync(
    new URL('../published-site/app.js', import.meta.url),
    'utf8'
);

const html = readFileSync(
    new URL('../published-site/index.html', import.meta.url),
    'utf8'
);

test('banner abre por confirmacoes pendentes para expor o Rever confirmacao', () => {
    assert.match(
        app,
        /recovery\.hidden = avisosFinanceiros\.length === 0 && confirmacoesPendentes === 0;/
    );

    assert.doesNotMatch(
        app,
        /messages\.push\('Há operações com confirmação inconclusiva/
    );
});

test('sincronizacao rotineira nao gera notificacoes', () => {
    assert.doesNotMatch(
        app,
        /avisar\("Backup salvo localmente\. Sincronizando automaticamente\."\)/
    );

    assert.doesNotMatch(
        app,
        /avisar\('Confirmações revistas sem reenviar operações\.'/
    );

    assert.doesNotMatch(
        app,
        /Alteração concorrente preservada no histórico\. Sincronizando automaticamente/
    );
});

test('status de sincronizacao nao faz anuncios automaticos', () => {
    assert.match(
        html,
        /id="estado-sincronizacao" class="nota"/
    );

    assert.doesNotMatch(
        html,
        /id="estado-sincronizacao"[^>]*aria-live/
    );

    assert.doesNotMatch(
        html,
        /id="estado-sincronizacao"[^>]*role="status"/
    );
});

test('recuperacao e integridade permanecem presentes', () => {
    assert.match(app, /recoveryNotices/);
    assert.match(app, /ackUnverifiable/);
    assert.match(app, /compatibilityBlocked/);
    assert.match(app, /reverConfirmacoes\(\)/);
    assert.match(app, /Alteração concorrente preservada no histórico/);

    assert.match(html, /id="aviso-recuperacao-financeira"/);
    assert.match(html, /id="aviso-compatibilidade-financeira"/);
    assert.match(html, /id="baixar-recuperacao-financeira"/);
});