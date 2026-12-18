import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const app = readFileSync(
    new URL('../published-site/app.js', import.meta.url),
    'utf8'
);

test('confirmacoes pendentes mantem secao e botao visiveis', () => {
    assert.match(
        app,
        /recovery\.hidden = avisosFinanceiros\.length === 0 && confirmacoesPendentes === 0;/
    );
    assert.match(app, /recheck\.hidden = confirmacoesPendentes === 0;/);

    assert.doesNotMatch(
        app,
        /messages\.push\('Há operações com confirmação inconclusiva/
    );
});

test('avisos de recuperacao continuam preservados', () => {
    assert.match(app, /recoveryNotices/);
    assert.match(app, /rejected-edit/);
    assert.match(app, /archived-offline/);
    assert.match(app, /compatibilityBlocked/);
});

test('confirmacoes pendentes continuam registradas', () => {
    assert.match(app, /acknowledgementPending/);
    assert.match(app, /ackUnverifiable/);
});