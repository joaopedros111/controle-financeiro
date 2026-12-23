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

test('sem UI de confirmação pendente: só avisos de recuperação abrem a seção', () => {
    assert.match(app, /recovery\.hidden = avisosFinanceiros\.length === 0;/);
    assert.doesNotMatch(app, /confirmacoesPendentes|acknowledgementPending|ackUnverifiable/);
    assert.doesNotMatch(app, /reverConfirmacoes|rever-confirmacoes/);
    assert.doesNotMatch(html, /rever-confirmacoes|Rever confirmação/);
});

test('avisos de recuperacao continuam preservados', () => {
    assert.match(app, /recoveryNotices/);
    assert.match(app, /rejected-edit/);
    assert.match(app, /archived-offline/);
    assert.match(app, /compatibilityBlocked/);
});

test('sincronização recordsV2 é o único caminho, sem flag', () => {
    assert.match(app, /new RecordsV2Sync\(options\)/);
    assert.doesNotMatch(app, /AutomaticFinanceSync|SYNC_B|syncBAtivo|automatic-finance-sync/);
});
