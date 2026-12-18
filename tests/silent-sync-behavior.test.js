import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(
    new URL('../published-site/app.js', import.meta.url),
    'utf8'
);

const start = source.indexOf('function renderAvisosFinanceiros(meta) {');
assert.ok(start >= 0, 'Função de avisos não encontrada');

let depth = 0;
let end = -1;
let opened = false;

for (let i = source.indexOf('{', start); i < source.length; i++) {
    if (source[i] === '{') {
        depth++;
        opened = true;
    } else if (source[i] === '}') {
        depth--;
        if (opened && depth === 0) {
            end = i + 1;
            break;
        }
    }
}

assert.ok(end > start, 'Não foi possível extrair a função');
const functionSource = source.slice(start, end);

function simulate(meta) {
    const paragraph = { textContent: '' };
    const recovery = {
        hidden: true,
        querySelector: () => paragraph
    };
    const compatibility = { hidden: true };
    const recheck = { hidden: true };

    const elements = {
        'aviso-recuperacao-financeira': recovery,
        'aviso-compatibilidade-financeira': compatibility,
        'rever-confirmacoes-financeiras': recheck
    };

    const document = {
        getElementById: id => elements[id] ?? null,
        querySelectorAll: () => []
    };

    const context = {
        document,
        avisosFinanceiros: [],
        confirmacoesPendentes: 0,
        atualizacaoObrigatoria: false,
        textoTraduzido: value => value
    };

    vm.createContext(context);
    vm.runInContext(functionSource, context);
    context.renderAvisosFinanceiros(meta);

    return { recovery, compatibility, recheck, paragraph };
}

test('confirmações pendentes mostram a seção e o botão Rever confirmação', () => {
    const result = simulate({
        recoveryNotices: [],
        acknowledgementPending: 2,
        compatibilityBlocked: false
    });

    assert.equal(result.recovery.hidden, false);
    assert.equal(result.recheck.hidden, false);
    assert.match(result.paragraph.textContent, /confirmação pendente/);
});

test('sem pendências nem avisos a seção continua oculta', () => {
    const result = simulate({
        recoveryNotices: [],
        acknowledgementPending: 0,
        compatibilityBlocked: false
    });

    assert.equal(result.recovery.hidden, true);
    assert.equal(result.recheck.hidden, true);
    assert.equal(result.paragraph.textContent, '');
});

test('recuperação financeira continua visível', () => {
    const result = simulate({
        recoveryNotices: [
            { code: 'archived-offline', acknowledged: false }
        ],
        acknowledgementPending: 0,
        compatibilityBlocked: false
    });

    assert.equal(result.recovery.hidden, false);
    assert.match(result.paragraph.textContent, /arquivadas/);
});

test('incompatibilidade continua protegida', () => {
    const result = simulate({
        recoveryNotices: [],
        acknowledgementPending: 0,
        compatibilityBlocked: true
    });

    assert.equal(result.compatibility.hidden, false);
});

test('aviso reconhecido não reaparece', () => {
    const result = simulate({
        recoveryNotices: [
            { code: 'archived-offline', acknowledged: true }
        ],
        acknowledgementPending: 0,
        compatibilityBlocked: false
    });

    assert.equal(result.recovery.hidden, true);
});