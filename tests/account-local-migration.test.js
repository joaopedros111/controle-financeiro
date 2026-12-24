import test from 'node:test';
import assert from 'node:assert/strict';

import { analisarMigracaoLocal } from '../account-local-migration.js';
import { normalizarEstado } from '../finance-core.js';
import { recordEntityKey } from '../sync-core.js';

const analisarComFila = (estado, remoto) =>
    analisarMigracaoLocal(estado, remoto, {
        outbox: [],
        conflicts: []
    });
const entrada = (id, nome, valor) => ({ id, nome, valor });

function estadoCom(...receitas) {
    return normalizarEstado({
        meses: {
            '2026-11': { receitas, despesas: [] }
        }
    });
}

const remoto = (id, nome, valor) => {
    const item = {
        month: '2026-11',
        type: 'receitas',
        id,
        deleted: false,
        revision: 'rev-1',
        updatedAt: { seconds: 100, nanoseconds: 0 },
        record: entrada(id, nome, valor)
    };
    return { ...item, _docId: recordEntityKey(item) };
};

test('migração aceita estado vazio e rejeita entradas inválidas', () => {
    { // Cenário: migração aceita estado financeiro vazio
    const estado = normalizarEstado(null);
    const resultado = analisarComFila(estado, []);

    assert.equal(resultado.quantidadeLocal, 0);
    assert.equal(resultado.quantidadeRemota, 0);
    assert.equal(resultado.conflitos.length, 0);
    assert.equal(resultado.duplicidades.length, 0);
    assert.deepEqual(resultado.estado.meses, estado.meses);
    }
    { // Cenário: migração rejeita dados locais inválidos
    assert.throws(
        () => analisarComFila(null, []),
        /Dados locais inválidos/
    );
    }
    { // Cenário: migração rejeita lista remota inválida
    assert.throws(
        () => analisarComFila(normalizarEstado(null), null),
        /Registros remotos inválidos/
    );
    }
});

test('combina distintos, preserva versões conflitantes e sinaliza duplicidade', () => {
    { // Cenário: combina lançamentos locais e remotos distintos
    const resultado = analisarComFila(
        estadoCom(entrada('local-1', 'Salário', 5000)),
        [remoto('remoto-1', 'Extra', 500)]
    );

    const receitas = resultado.estado.meses['2026-11'].receitas;

    assert.equal(receitas.length, 2);
    assert.deepEqual(
        new Set(receitas.map(item => item.id)),
        new Set(['local-1', 'remoto-1'])
    );
    }
    { // Cenário: preserva duas versões quando o mesmo ID tem valores diferentes
    const resultado = analisarComFila(
        estadoCom(entrada('registro-1', 'Salário', 5000)),
        [remoto('registro-1', 'Salário', 6000)]
    );

    const receitas = resultado.estado.meses['2026-11'].receitas;

    assert.equal(receitas.length, 2);
    assert.equal(resultado.conflitos.length, 1);
    assert.deepEqual(
        new Set(receitas.map(item => item.valor)),
        new Set([5000, 6000])
    );
    }
    { // Cenário: identifica possível duplicidade sem excluir lançamentos
    const resultado = analisarComFila(
        estadoCom(entrada('local-1', 'Salário', 5000)),
        [remoto('remoto-1', 'Salário', 5000)]
    );

    assert.equal(resultado.duplicidades.length, 1);
    assert.equal(resultado.estado.meses['2026-11'].receitas.length, 2);
    }
});

test('bloqueia migração com tombstone, operação pendente ou conflitos locais', () => {
    { // Cenário: bloqueia migração com exclusão remota sem ressuscitar registro
    const local = estadoCom(
        entrada('registro-1', 'Salário', 5000)
    );

    const tombstone = {
        month: '2026-11',
        type: 'receitas',
        id: 'registro-1',
        deleted: true,
        revision: 'rev-2'
    };

    const original = structuredClone(local);

    assert.throws(
        () => analisarComFila(local, [tombstone]),
        /Migração bloqueada/
    );

    assert.deepEqual(local, original);
    }
    { // Cenário: bloqueia migração quando existe operação offline pendente
    const estado = estadoCom(entrada('local-1', 'Salário', 5000));

    const fila = {
        outbox: [{ id: 'operacao-1', state: 'pending' }],
        conflicts: []
    };

    assert.throws(
        () => analisarMigracaoLocal(estado, [], fila),
        /Migração bloqueada/
    );
    }
    { // Cenário: bloqueia migração quando existem conflitos locais
    const fila = {
        outbox: [],
        conflicts: [{ kind: 'concurrent-change' }]
    };

    assert.throws(
        () => analisarMigracaoLocal(normalizarEstado(null), [], fila),
        /Migração bloqueada/
    );
    }
});

test('rejeita fila não verificada e registros remotos malformados', () => {
    { // Cenário: rejeita migração sem fila local verificada
    const estado = estadoCom(entrada('local-1', 'Salário', 5000));

    assert.throws(
        () => analisarMigracaoLocal(estado, [], null),
        /Fila local.*inválida|Fila local.*obrigatória/
    );
    }
    { // Cenário: rejeita registro remoto incompleto
    const estado = normalizarEstado(null);

    assert.throws(
        () => analisarComFila(estado, [
            {
                month: '2026-11',
                type: 'receitas',
                id: 'remoto-1',
                _docId: recordEntityKey({
                    month: '2026-11',
                    type: 'receitas',
                    id: 'remoto-1'
                })
            }
        ]),
        /remot.*inválid|Registro remoto inválido/i
    );
    }
    { // Cenário: rejeita documentos remotos com a mesma chave
    const item = remoto('remoto-1', 'Salário', 5000);

    assert.throws(
        () => analisarComFila(normalizarEstado(null), [item, structuredClone(item)]),
        /chaves duplicadas/
    );
    }
    { // Cenário: rejeita documento remoto com _docId inconsistente
    const item = {
        ...remoto('remoto-1', 'Salário', 5000),
        _docId: 'documento-incorreto'
    };

    assert.throws(
        () => analisarComFila(normalizarEstado(null), [item]),
        /inconsistentes/
    );
    }
});

test('rejeita registro remoto sem revisão, com timestamp inválido ou valor negativo', () => {
    { // Cenário: rejeita registro remoto sem revisão
    const item = remoto('remoto-1', 'Salário', 5000);
    delete item.revision;

    assert.throws(
        () => analisarComFila(normalizarEstado(null), [item]),
        /Registro remoto inválido/
    );
    }
    { // Cenário: rejeita registro remoto com timestamp inválido
    const item = remoto('remoto-1', 'Salário', 5000);
    item.updatedAt = 'data-invalida';

    assert.throws(
        () => analisarComFila(normalizarEstado(null), [item]),
        /Registro remoto inválido/
    );
    }
    { // Cenário: rejeita valor financeiro remoto negativo
    const item = remoto('remoto-1', 'Salário', -100);

    assert.throws(
        () => analisarComFila(normalizarEstado(null), [item]),
        /Registro remoto inválido/
    );
    }
});

import { descobrirFontesAnonimas, analisarFontesDescobertas, revisarFontesAnonimas, importarFontesAnonimas } from '../account-local-migration.js';
import { financeSettings } from '../automatic-sync-policy.js';
const reviewUid = 'synthetic-migration-owner';
function fontes({ idb = {}, local = {}, unavailable, current = () => true } = {}) {
    const docs = new Map(Object.entries({ [`estado:${reviewUid}`]: { revisao: 5, dados: estadoCom() }, [`fila:${reviewUid}`]: { outbox: [], conflicts: [], generation: 'legacy' }, ...idb }));
    const data = new Map(Object.entries(local)), calls = [];
    const db = { async lerDocumentos(keys) { calls.push(['read', [...keys]]); if (unavailable === 'idb') throw new Error('Synthetic IDB failure'); return new Map(keys.map(key => [key, structuredClone(docs.get(key) ?? null)])); }, alterarDocumentos() { throw new Error('Discovery must never write'); } };
    const storage = { getItem(key) { calls.push(['get', key]); if (unavailable === key) throw new Error('Synthetic storage failure'); return data.get(key) ?? null; }, setItem() { throw new Error('Discovery must never write'); }, removeItem() { throw new Error('Discovery must never delete'); } };
    const options = { db, storage, uid: reviewUid, isCurrent: current, anoLegado: 2026 };
    return { docs, data, calls, options, snapshot: () => JSON.stringify([[...docs], [...data]]) };
}
const anonPair = (state = estadoCom(), fila = { outbox: [], conflicts: [] }) => ({ 'estado:@local': { revisao: 3, dados: state }, 'fila:@local': fila });
const server = (records = []) => ({ uid: reviewUid, generation: 'legacy', protocol: 1, metadata: { fromCache: false, hasPendingWrites: false }, records,
    settings: { ...financeSettings(estadoCom()), revision: 'synthetic-settings', updatedAt: { seconds: 100, nanoseconds: 0 } }, conflicts: [] });
const review = (h, reader = async () => server()) => revisarFontesAnonimas({ ...h.options, online: true, snapshotReader: reader });

test('descoberta exige sessão válida e fontes ausentes não viram fila verificada', async () => {
    { // Cenário: descoberta exige sessão válida antes de qualquer leitura financeira
    const h = fontes({ current: () => false });
    await assert.rejects(descobrirFontesAnonimas(h.options), { code: 'migration/session-changed' }); assert.equal(h.calls.length, 0);
    }
    { // Cenário: fontes realmente ausentes não são confundidas com fila vazia verificada
    const h = fontes(), before = h.snapshot(), found = await descobrirFontesAnonimas(h.options);
    assert.equal(found.required, false); assert.equal(found.queue, null); assert.equal(found.quantity, 0);
    assert.ok(found.sources.every(s => s.status === 'ausente')); assert.equal(h.snapshot(), before);
    }
});
test('descobre formatos v3/v2 somente leitura e IDs de prévia determinísticos', async () => {
    { // Cenário: descobre v3 somente leitura, preserva bruto e bloqueia fila não verificada
    const state = estadoCom(entrada('synthetic-v3', 'Origem v3', 20)), raw = JSON.stringify(state);
    const h = fontes({ local: { 'controleFinanceiro:v3': raw } }), found = await descobrirFontesAnonimas(h.options);
    assert.equal(found.selected, 'controleFinanceiro:v3'); assert.equal(found.quantity, 1);
    assert.equal(found.sources.find(s => s.key === 'controleFinanceiro:v3').raw, raw);
    assert.ok(found.blockers.some(x => x.code === 'queue-unverified')); assert.equal(h.data.get('controleFinanceiro:v3'), raw);
    }
    { // Cenário: v2 numérico textual tem prévia determinística e conversão declarada, sem regravação
    const state = estadoCom(entrada('synthetic-v2', 'Origem v2', 20)); state.versao = 2; state.meses['2026-11'].receitas[0].valor = '20';
    const h = fontes({ local: { 'controleFinanceiro:v2': JSON.stringify(state) } }), before = h.snapshot();
    const a = await descobrirFontesAnonimas(h.options), b = await descobrirFontesAnonimas(h.options);
    assert.equal(a.candidates[0].state.meses['2026-11'].receitas[0].valor, 20); assert.equal(a.sources.find(s => s.key === 'controleFinanceiro:v2').conversions, true);
    assert.equal(a.fingerprint, b.fingerprint); assert.equal(h.snapshot(), before);
    }
    { // Cenário: IDs ausentes recebem apenas IDs de prévia determinísticos; original fica intacto
    const state = estadoCom(); state.meses['2026-11'].receitas.push({ nome: 'Sem ID', valor: 8 });
    const h = fontes({ local: { 'controle-financeiro-dados': JSON.stringify(state) } });
    const a = await descobrirFontesAnonimas(h.options), b = await descobrirFontesAnonimas(h.options);
    assert.deepEqual(a.candidates, b.candidates); assert.ok(a.sources.find(s => s.key === 'controle-financeiro-dados').assignedIds > 0);
    assert.equal(JSON.parse(h.data.get('controle-financeiro-dados')).meses['2026-11'].receitas[0].id, undefined);
    }
});
test('prioridade de fontes não elimina divergentes nem ignora fonte inválida', async () => {
    { // Cenário: prioridade IndexedDB/v3/v2 não elimina fontes divergentes nem suas configurações
    const idb = estadoCom(entrada('synthetic-idb', 'IDB', 30)), v3 = estadoCom(entrada('synthetic-v3', 'V3', 50)), v2 = estadoCom(entrada('synthetic-v2', 'V2', 70));
    v3.orcamentos.padrao.Casa = 200;
    const h = fontes({ idb: anonPair(idb), local: { 'controleFinanceiro:v3': JSON.stringify(v3), 'controleFinanceiro:v2': JSON.stringify(v2) } }), before = h.snapshot();
    const found = await descobrirFontesAnonimas(h.options);
    assert.equal(found.selected, 'estado:@local'); assert.equal(found.candidates.length, 3); assert.equal(found.divergent.length, 2);
    assert.ok(found.blockers.some(x => x.code === 'divergent-sources')); assert.equal(h.snapshot(), before);
    }
    { // Cenário: fonte prioritária inválida não é silenciosamente ignorada em favor de v2 válida
    const h = fontes({ local: { 'controleFinanceiro:v3': '{invalid', 'controleFinanceiro:v2': JSON.stringify(estadoCom()) } });
    const found = await descobrirFontesAnonimas(h.options); assert.equal(found.sources.find(s => s.key === 'controleFinanceiro:v3').status, 'invalido');
    assert.ok(found.blockers.some(x => x.code === 'invalid-source'));
    }
});
test('fontes parciais ou inacessíveis bloqueiam, nunca viram fontes vazias', async () => {
    { // Cenário: estado e fila parcialmente existentes bloqueiam mesmo com alternativa local válida
    for (const idb of [{ 'estado:@local': { revisao: 2, dados: estadoCom() } }, { 'fila:@local': { outbox: [], conflicts: [] } }]) {
        const h = fontes({ idb, local: { 'controleFinanceiro:v3': JSON.stringify(estadoCom()) } });
        assert.ok((await descobrirFontesAnonimas(h.options)).blockers.some(x => x.code === 'partial-state-queue'));
    }
    }
    { // Cenário: falhas IndexedDB e localStorage são inacessíveis, nunca fontes vazias
    for (const unavailable of ['idb', 'controleFinanceiro:v3']) {
        const h = fontes({ unavailable }), found = await descobrirFontesAnonimas(h.options);
        assert.equal(found.required, true); assert.ok(found.sources.some(s => s.status === 'inacessivel')); assert.ok(found.blockers.some(x => x.code === 'source-unavailable'));
    }
    }
});
test('legados mensais explicitam ano inferido e mês inválido é relatado', async () => {
    { // Cenário: legados mensais reutilizam conversor puro e explicitam ano inferido
    const raw = JSON.stringify({ renda: '250', categorias: ['Casa'], despesas: [{ nome: 'Despesa mensal', valor: 10, categoria: 'Casa' }] });
    const h = fontes({ local: { 'controleFinanceiro-1': raw } }), before = h.snapshot(), found = await descobrirFontesAnonimas(h.options);
    assert.equal(found.candidates[0].state.meses['2026-01'].receitas[0].valor, 250); assert.equal(found.quantity, 2);
    assert.ok(found.blockers.some(x => x.code === 'legacy-year-requires-review')); assert.equal(h.snapshot(), before);
    }
    { // Cenário: mês legado inválido não desaparece silenciosamente do relatório
    const h = fontes({ local: { 'controleFinanceiro-2': JSON.stringify({ despesas: [{ nome: '', valor: 10 }] }), 'controleFinanceiro-3': JSON.stringify({ renda: 50 }) } });
    const found = await descobrirFontesAnonimas(h.options); assert.equal(found.sources.find(s => s.key === 'controleFinanceiro-2').status, 'invalido');
    assert.ok(found.blockers.some(x => x.code === 'invalid-source'));
    }
});
test('metadados anônimos e fila com tombstones/conflitos permanecem intactos', async () => {
    { // Cenário: metadados anônimos são registrados sem misturar fila à conta Google
    const raw = JSON.stringify({ outbox: [{ id: 'synthetic-legacy-operation' }], conflicts: [] });
    const h = fontes({ local: { 'controleFinanceiro:sync:@local': raw } }), found = await descobrirFontesAnonimas(h.options);
    assert.ok(found.blockers.some(x => x.code === 'legacy-metadata-unverified'));
    assert.deepEqual(h.docs.get(`fila:${reviewUid}`).outbox, []); assert.equal(h.data.get('controleFinanceiro:sync:@local'), raw);
    }
    { // Cenário: outbox, tombstones, conflitos e referências de recuperação permanecem byte a byte
    const deleted = { month: '2026-11', type: 'receitas', id: 'synthetic-delete-target', deleted: true };
    const q = { outbox: [{ id: 'synthetic-delete', entityKey: recordEntityKey(deleted), baseRevision: null, value: deleted, generation: 'old' }], conflicts: [{ kind: 'same-id' }], recoveryKeys: ['original-copy'] };
    const h = fontes({ idb: anonPair(estadoCom(entrada('x', 'Não ressuscitar', 5)), q) }), before = h.snapshot();
    const found = await descobrirFontesAnonimas(h.options), meta = found.sources.find(s => s.key === 'fila:@local');
    assert.equal(meta.tombstones, 1); assert.equal(meta.conflicts, 1); assert.ok(found.blockers.some(x => x.code === 'pending-queue-or-recovery'));
    assert.deepEqual(found.queue, q); assert.equal(h.snapshot(), before);
    }
});
test('campos desconhecidos são preservados e sinalizados, não descartados como migração concluída', async () => {
    const state = { ...estadoCom(), customRecovery: { important: true } }, h = fontes({ idb: anonPair(state) });
    const found = await descobrirFontesAnonimas(h.options); assert.ok(found.blockers.some(x => x.code === 'unsupported-fields'));
    assert.equal(found.sources.find(s => s.key === 'estado:@local').original.dados.customRecovery.important, true);
});
test('análise consolidada relata conflitos e snapshot não confirmado é rejeitado', async () => {
    { // Cenário: análise consolidada relata conflitos e duplicidades sem alterar origens ou conta preexistente
    const local = estadoCom(entrada('same', 'Mesmo ID', 10), entrada('other', 'Duplicado', 20)), h = fontes({ idb: anonPair(local) }), before = h.snapshot();
    const found = await descobrirFontesAnonimas(h.options), report = analisarFontesDescobertas(found, server([remoto('same', 'Mesmo ID', 15), remoto('another', 'Duplicado', 20)]));
    assert.equal(report.analyses[0].conflicts, 1); assert.equal(report.analyses[0].duplicates, 1); assert.equal(report.importAllowed, false);
    assert.ok(report.sources.every(s => !('original' in s) && !('raw' in s))); assert.equal(h.snapshot(), before);
    }
    { // Cenário: snapshot cacheado, ausente ou com pending writes jamais é confirmado pela revisão
    const h = fontes({ idb: anonPair() }), found = await descobrirFontesAnonimas(h.options);
    for (const metadata of [undefined, { fromCache: true, hasPendingWrites: false }, { fromCache: false, hasPendingWrites: true }])
        assert.throws(() => analisarFontesDescobertas(found, { ...server(), metadata }), { code: 'migration/unconfirmed-snapshot' });
    }
});
test('tombstone remoto e snapshot remoto inválido bloqueiam a revisão', async () => {
    { // Cenário: tombstone remoto bloqueia importação e não ressuscita lançamento local
    const h = fontes({ idb: anonPair(estadoCom(entrada('gone', 'Excluído', 5))) }), found = await descobrirFontesAnonimas(h.options);
    const tombstone = remoto('gone', 'Excluído', 5); tombstone.deleted = true; delete tombstone.record;
    const report = analisarFontesDescobertas(found, server([tombstone]));
    assert.ok(report.blockers.some(x => x.code === 'remote-tombstones')); assert.equal(report.importAllowed, false); assert.equal(report.quantityRemote, 0);
    }
    { // Cenário: protocolo, UID, configurações e conflitos remotos inválidos bloqueiam revisão
    const h = fontes({ idb: anonPair() }), found = await descobrirFontesAnonimas(h.options);
    for (const patch of [{ protocol: 3 }, { uid: 'different-owner' }, { settings: { invalid: true } }, { conflicts: [{}] }]) assert.throws(() => analisarFontesDescobertas(found, { ...server(), ...patch }));
    }
});
test('offline e falha remota interrompem a revisão sem gravações', async () => {
    { // Cenário: offline bloqueia antes de ler fontes ou acessar leitor remoto
    const h = fontes(); let calls = 0;
    await assert.rejects(revisarFontesAnonimas({ ...h.options, online: false, snapshotReader: async () => { calls++; } }), { code: 'migration/offline' });
    assert.equal(calls, 0); assert.equal(h.calls.length, 0);
    }
    { // Cenário: falha remota interrompe revisão sem gravação de recuperação fictícia em memória
    const h = fontes({ idb: anonPair() }), before = h.snapshot();
    await assert.rejects(review(h, async () => { throw Object.assign(new Error('Servidor indisponível'), { code: 'unavailable' }); }), { code: 'unavailable' });
    assert.equal(h.snapshot(), before);
    }
});
test('troca de sessão ou de outra aba durante a revisão invalida a resposta', async () => {
    { // Cenário: logout ou troca de UID durante snapshot invalida toda resposta tardia
    let active = true; const h = fontes({ idb: anonPair(), current: () => active }), before = h.snapshot();
    await assert.rejects(review(h, async () => { active = false; return server(); }), { code: 'migration/session-changed' });
    assert.equal(h.snapshot(), before);
    }
    { // Cenário: outra aba alterando revisão anônima exige nova revisão sem sobrescrever a alteração
    const h = fontes({ idb: anonPair() });
    await assert.rejects(review(h, async () => { h.docs.get('estado:@local').revisao++; return server(); }), { code: 'migration/source-changed' });
    assert.equal(h.docs.get('estado:@local').revisao, 4);
    }
    { // Cenário: outra aba alterando estado ou fila Google também invalida a revisão
    for (const change of [h => { h.docs.get(`estado:${reviewUid}`).revisao++; }, h => { h.docs.get(`fila:${reviewUid}`).outbox.push({ id: 'synthetic-new' }); }]) {
        const h = fontes({ idb: anonPair() }); await assert.rejects(review(h, async () => { change(h); return server(); }), { code: 'migration/account-changed' });
    }
    }
});
test('revisão repetida é determinística, consentimento não contorna bloqueio e fila malformada é inválida', async () => {
    { // Cenário: repetir e retomar revisão após interrupção é determinístico e não duplica lançamentos
    const h = fontes({ idb: anonPair(estadoCom(entrada('repeat', 'Repetir', 8))) }), before = h.snapshot();
    await assert.rejects(review(h, async () => { throw new Error('Interrupção'); }));
    const a = await review(h), b = await review(h); assert.deepEqual(a, b); assert.equal(h.snapshot(), before);
    }
    { // Cenário: consentimento ou repetição jamais contorna importação explicitamente não homologada
    const h = fontes({ idb: anonPair() }), before = h.snapshot();
    for (let i = 0; i < 2; i++) assert.throws(() => importarFontesAnonimas({ consent: true, db: h.options.db }), { code: 'migration/import-blocked' });
    assert.equal(h.snapshot(), before);
    }
    { // Cenário: payload de fila malformado é inválido e não vira fila vazia ou verificada
    const h = fontes({ idb: anonPair(estadoCom(), { outbox: [{ id: 'malformed' }], conflicts: [] }) }), before = h.snapshot();
    const found = await descobrirFontesAnonimas(h.options);
    assert.equal(found.sources.find(s => s.key === 'fila:@local').status, 'invalido');
    assert.equal(found.queue, null); assert.ok(found.blockers.some(x => x.code === 'invalid-queue'));
    assert.equal(h.snapshot(), before);
    }
});
