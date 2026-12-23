import test from 'node:test';
import assert from 'node:assert/strict';
import { RecordsV2Sync, resolverFlagSyncB, syncBAtivo, MS_SEMEADURA,
    documentoRegistroV2, validarDocumentoRegistroV2, validarDocumentoConfiguracoesV3,
    planejarPublicacaoRegistros, planejarPublicacaoConfiguracoes,
    reconciliarDocumentosRemotos, reconciliarConfiguracoesRemotas } from '../records-v2-sync.js';
import { recordEntityKey } from '../sync-core.js';
import { normalizarEstado, validarBackup, validarTotaisMonetarios } from '../finance-core.js';
import { ServicoFinanceiroAtomico } from '../financial-atomic-service.js';

const estadoBase = () => normalizarEstado({
    versao: 3, tema: 'claro', categorias: ['Mercado', 'Outros'],
    meses: { '2026-10': {
        receitas: [{ id: 'r1', nome: 'Salario', valor: 1000 }],
        despesas: [{ id: 'd1', nome: 'Mercado', valor: 100, categoria: 'Mercado' }]
    } },
    orcamentos: { padrao: { Mercado: 500 }, meses: {} }
});
// Registro já normalizado, como o estado local e o documento semeado guardam.
const itemDespesa = (valor = 100) => ({ month: '2026-10', type: 'despesas', id: 'd1',
    record: { ...estadoBase().meses['2026-10'].despesas[0], valor } });
const itemReceita = (valor = 1000) => ({ month: '2026-10', type: 'receitas', id: 'r1',
    record: { ...estadoBase().meses['2026-10'].receitas[0], valor } });
const chaveDespesa = recordEntityKey(itemDespesa());
const configBase = (updatedAtMs = 5000) => ({ version: 3, categories: ['Mercado', 'Outros'], theme: 'claro',
    budgets: { padrao: { Mercado: 500 }, meses: {} }, updatedAtMs });
const aguardarMicrotarefas = () => new Promise(resolve => setImmediate(resolve));

test('flag sync B: desligada por padrão, ?syncB=1 grava e ?syncB=0 remove', () => {
    assert.deepEqual(resolverFlagSyncB(null, null), { ativo: false, acao: null });
    assert.deepEqual(resolverFlagSyncB(null, '1'), { ativo: true, acao: null });
    assert.deepEqual(resolverFlagSyncB('1', null), { ativo: true, acao: 'gravar' });
    assert.deepEqual(resolverFlagSyncB('0', '1'), { ativo: false, acao: 'remover' });
    const dados = new Map();
    const storage = { getItem: k => dados.get(k) ?? null, setItem: (k, v) => dados.set(k, v), removeItem: k => dados.delete(k) };
    assert.equal(syncBAtivo({ href: 'https://exemplo.test/app?syncB=1' }, storage), true);
    assert.equal(syncBAtivo({ href: 'https://exemplo.test/app' }, storage), true);
    assert.equal(syncBAtivo({ href: 'https://exemplo.test/app?syncB=0' }, storage), false);
    assert.equal(syncBAtivo({ href: 'https://exemplo.test/app' }, storage), false);
});

test('planejar publicação: semeadura só cria ausentes com carimbo mínimo', () => {
    const conhecidos = new Map([[chaveDespesa, documentoRegistroV2(itemDespesa(999), 5000)]]);
    const escritas = planejarPublicacaoRegistros(estadoBase(), conhecidos, 9000, { semeadura: true });
    assert.equal(escritas.length, 1);
    assert.equal(escritas[0].documento.id, 'r1');
    assert.equal(escritas[0].documento.updatedAtMs, MS_SEMEADURA);
    assert.equal(escritas[0].documento.deleted, false);
});

test('planejar publicação: edição, criação e exclusão viram documentos LWW', () => {
    const estado = estadoBase();
    estado.meses['2026-10'].despesas[0].valor = 120;
    estado.meses['2026-10'].receitas = [];
    const conhecidos = new Map([
        [chaveDespesa, documentoRegistroV2(itemDespesa(100), 9500)],
        [recordEntityKey(itemReceita()), documentoRegistroV2(itemReceita(), 8000)]
    ]);
    const escritas = planejarPublicacaoRegistros(estado, conhecidos, 9000);
    const porId = Object.fromEntries(escritas.map(e => [e.documento.id, e.documento]));
    // Carimbo monotônico: nunca abaixo do último conhecido do registro.
    assert.equal(porId.d1.updatedAtMs, 9501);
    assert.equal(porId.d1.record.valor, 120);
    assert.equal(porId.r1.deleted, true);
    assert.equal('record' in porId.r1, false);
    assert.equal(porId.r1.updatedAtMs, 9000);
    // Sem divergência, nenhuma escrita.
    const iguais = new Map([[chaveDespesa, documentoRegistroV2(itemDespesa(120), 9501)]]);
    assert.deepEqual(planejarPublicacaoRegistros(estado, iguais, 9900), []);
});

test('reconciliar remoto: mais novo vence, tombstone remove, obsoleto republica, inválido é ignorado', () => {
    const conhecidos = new Map([[chaveDespesa, documentoRegistroV2(itemDespesa(100), 5000)]]);
    const resultado = reconciliarDocumentosRemotos(estadoBase(), [
        { ...documentoRegistroV2(itemDespesa(130), 6000), _docId: chaveDespesa },
        { month: '2026-10', type: 'receitas', id: 'r1', deleted: true, updatedAtMs: 6000 },
        { lixo: true },
        { ...documentoRegistroV2(itemDespesa(1), 4000), _docId: 'chave-errada' }
    ], conhecidos);
    assert.equal(resultado.estado.meses['2026-10'].despesas[0].valor, 130);
    assert.equal(resultado.estado.meses['2026-10'].receitas.length, 0);
    assert.equal(resultado.invalidos, 2);
    assert.equal(resultado.conhecidos.get(chaveDespesa).updatedAtMs, 6000);

    const obsoleto = reconciliarDocumentosRemotos(resultado.estado,
        [documentoRegistroV2(itemDespesa(50), MS_SEMEADURA)], resultado.conhecidos);
    assert.equal(obsoleto.alterado, false);
    assert.equal(obsoleto.estado.meses['2026-10'].despesas[0].valor, 130);
    assert.equal(obsoleto.republicar.length, 1);
    assert.equal(obsoleto.republicar[0].documento.record.valor, 130);
    assert.equal(obsoleto.republicar[0].documento.updatedAtMs, 6000);
});

test('configurações: documento único, tema do aparelho não decide LWW', () => {
    const estado = estadoBase();
    const semeadura = planejarPublicacaoConfiguracoes(estado, null, 9000, { semeadura: true });
    assert.equal(semeadura.updatedAtMs, MS_SEMEADURA);
    assert.deepEqual(semeadura.categories, ['Mercado', 'Outros']);
    assert.equal(validarDocumentoConfiguracoesV3(semeadura), true);
    assert.equal(validarDocumentoConfiguracoesV3({ ...semeadura, categories: ['Mercado', 'Mercado'] }), false);
    assert.equal(validarDocumentoConfiguracoesV3({ ...semeadura, budgets: { padrao: { Inexistente: 1 }, meses: {} } }), false);

    const remota = { version: 3, categories: ['Mercado', 'Outros', 'Transporte'], theme: 'escuro',
        budgets: { padrao: { Transporte: 200 }, meses: {} }, updatedAtMs: 7000 };
    const resultado = reconciliarConfiguracoesRemotas(estado, remota, null);
    assert.equal(resultado.alterado, true);
    assert.deepEqual(resultado.estado.categorias, remota.categories);
    assert.deepEqual(resultado.estado.orcamentos, remota.budgets);
    assert.equal(resultado.estado.tema, 'claro');
    // Só o tema divergente não gera publicação.
    const soTema = { ...resultado.estado, tema: 'rosa' };
    assert.equal(planejarPublicacaoConfiguracoes(soTema, resultado.conhecida, 9000), null);
    // Documento obsoleto republica o conhecido.
    const obsoleta = reconciliarConfiguracoesRemotas(resultado.estado,
        { ...remota, categories: ['Outros'], budgets: { padrao: {}, meses: {} }, updatedAtMs: MS_SEMEADURA },
        resultado.conhecida);
    assert.equal(obsoleta.alterado, false);
    assert.equal(obsoleta.republicar.updatedAtMs, 7000);
});

test('validação de documento recordsV2 rejeita formas fora do contrato', () => {
    assert.equal(validarDocumentoRegistroV2(documentoRegistroV2(itemDespesa(), 10)), true);
    assert.equal(validarDocumentoRegistroV2({ month: '2026-10', type: 'despesas', id: 'd1', deleted: true, updatedAtMs: 10 }), true);
    assert.equal(validarDocumentoRegistroV2({ month: '2026-10', type: 'despesas', id: 'd1', deleted: true, record: itemDespesa().record, updatedAtMs: 10 }), false);
    assert.equal(validarDocumentoRegistroV2({ ...documentoRegistroV2(itemDespesa(), 10), revision: 'x' }), false);
    assert.equal(validarDocumentoRegistroV2(documentoRegistroV2(itemDespesa(), -1)), false);
    assert.equal(validarDocumentoRegistroV2(documentoRegistroV2(itemDespesa(), 1.5)), false);
});

// --- Controlador com fakes -------------------------------------------------
function harness({ estado = estadoBase(), fila = {}, semeado = false, agoraMs = 10000,
    online = true, networkTimeoutMs = 45000 } = {}) {
    const dados = new Map();
    const db = {
        ler: async chave => dados.has(chave) ? structuredClone(dados.get(chave)) : null,
        alterar: async (chave, transformar) => {
            const valor = transformar(dados.has(chave) ? structuredClone(dados.get(chave)) : null);
            dados.set(chave, structuredClone(valor));
            return structuredClone(valor);
        },
        lerDocumentos: async chaves => new Map(chaves.map(c => [c, dados.has(c) ? structuredClone(dados.get(c)) : null])),
        alterarDocumentos: async (chaves, transformar) => {
            const docs = new Map(chaves.map(c => [c, dados.has(c) ? structuredClone(dados.get(c)) : null]));
            const resultado = transformar(docs);
            for (const [chave, valor] of resultado) if (valor !== null) dados.set(chave, structuredClone(valor));
            return resultado;
        }
    };
    const service = new ServicoFinanceiroAtomico(db,
        valor => validarBackup(valor) && validarTotaisMonetarios(valor),
        q => Boolean(q && Array.isArray(q.outbox) && Array.isArray(q.conflicts)),
        { request: (_nome, fn) => fn() });
    const escritas = [], status = [], estadosEmitidos = [];
    const client = {
        user: { uid: 'alice', email: 'alice@exemplo.test' },
        authenticatedUser: () => client.user,
        ready: async () => client.user,
        onUser: () => () => {},
        listenRecordsV2: (_uid, cb, falha) => { client.cbRegistros = cb; client.falhaRegistros = falha; return () => {}; },
        listenSettingsV3: (_uid, cb, falha) => { client.cbConfig = cb; client.falhaConfig = falha; return () => {}; },
        writeRecordV2: async (_uid, entityKey, documento) => { escritas.push({ entityKey, documento }); },
        writeSettingsV3: async (_uid, documento) => { escritas.push({ entityKey: 'settings', documento }); },
        waitForPendingWrites: async () => { client.aguardouPendentes = true; }
    };
    const storageDados = new Map(semeado ? [['controleFinanceiro:syncB:semeado:alice', '1']] : []);
    const storage = { getItem: k => storageDados.get(k) ?? null,
        setItem: (k, v) => storageDados.set(k, v), removeItem: k => storageDados.delete(k) };
    let agora = agoraMs;
    const controller = new RecordsV2Sync({
        client, db, service, storage, agora: () => agora, networkTimeoutMs,
        readLegacy: () => ({ estado: 'ausente' }),
        onTransition: () => {}, onAccount: async () => {},
        onState: (dadosEstado, meta) => estadosEmitidos.push({ dados: structuredClone(dadosEstado), meta }),
        onStatus: (texto, falhou, confirmadoEm) => status.push({ texto, falhou, confirmadoEm }),
        connectivity: { navigator: { onLine: online }, document: { visibilityState: 'visible',
            addEventListener: () => {}, removeEventListener: () => {} },
            addEventListener: () => {}, removeEventListener: () => {} }
    });
    return { controller, client, db, service, dados, escritas, status, estadosEmitidos, storageDados,
        avancar: ms => { agora += ms; },
        async iniciar() {
            await service.inicializar('alice', estado, { outbox: [], conflicts: [], lastConfirmed: null, ...fila });
            await controller.useAccount(client.user);
        },
        async entregarRegistros(documentos, metadata = { fromCache: false, hasPendingWrites: false }) {
            client.cbRegistros(documentos, metadata);
            await controller.session.cadeia;
        },
        async entregarConfig(documento, metadata = { fromCache: false, hasPendingWrites: false }) {
            client.cbConfig(documento, metadata);
            await controller.session.cadeia;
        },
        estadoLocal: async () => (await db.ler('estado:alice')).dados
    };
}

test('semeadura: remoto existente vence, ausente é criado, fila antiga vira arquivo', async () => {
    const h = harness({ fila: { outbox: [{ id: 'op-antiga' }], ackUnverifiable: { 'op-antiga': 'sync/ack-unverifiable' },
        compatibilityBlocked: { code: 'sync/upgrade-required' }, restoreJob: { generation: 'g1' } } });
    await h.iniciar();
    // Antes do snapshot do servidor nada é publicado às cegas.
    h.controller.localChanged();
    await h.controller.session.cadeia;
    assert.deepEqual(h.escritas, []);

    await h.entregarRegistros([{ ...documentoRegistroV2(itemDespesa(999), 5000), _docId: chaveDespesa }]);
    await h.entregarConfig({ version: 3, categories: ['Mercado', 'Outros', 'Transporte'], theme: 'escuro',
        budgets: { padrao: { Transporte: 200 }, meses: {} }, updatedAtMs: 5000 });

    const local = await h.estadoLocal();
    assert.equal(local.meses['2026-10'].despesas[0].valor, 999);
    assert.deepEqual(local.categorias, ['Mercado', 'Outros', 'Transporte']);
    assert.equal(local.tema, 'claro');
    const semeados = h.escritas.filter(e => e.documento.id === 'r1');
    assert.equal(semeados.length, 1);
    assert.equal(semeados[0].documento.updatedAtMs, MS_SEMEADURA);
    assert.equal(h.escritas.some(e => e.documento.id === 'd1'), false);
    assert.equal(h.storageDados.get('controleFinanceiro:syncB:semeado:alice'), '1');
    assert.equal(h.status.at(-1).texto, 'Sincronizado');

    const fila = await h.service.lerFila('alice');
    assert.equal(fila.outbox.length, 1);
    assert.equal(fila.compatibilityBlocked, undefined);
    assert.equal(fila.restoreJob, undefined);
    assert.equal(fila.syncB.ativo, true);
    assert.equal(h.estadosEmitidos.at(-1).meta.acknowledgementPending, 0);
});

test('edição e exclusão locais publicam documento e tombstone com carimbo atual', async () => {
    const h = harness({ semeado: true });
    await h.iniciar();
    await h.entregarRegistros([
        documentoRegistroV2(itemDespesa(100), 5000),
        documentoRegistroV2(itemReceita(), 5000)
    ]);
    await h.entregarConfig({ version: 3, categories: ['Mercado', 'Outros'], theme: 'claro',
        budgets: { padrao: { Mercado: 500 }, meses: {} }, updatedAtMs: 5000 });
    assert.deepEqual(h.escritas, []);

    const antes = await h.estadoLocal();
    const editado = structuredClone(antes);
    editado.meses['2026-10'].despesas[0].valor = 150;
    editado.meses['2026-10'].receitas = [];
    await h.service.aplicarEdicao('alice', antes, editado, () => [], () => {}, () => true, null);
    h.avancar(1000);
    h.controller.localChanged();
    await h.controller.session.cadeia;
    const porId = Object.fromEntries(h.escritas.map(e => [e.documento.id, e.documento]));
    assert.equal(porId.d1.record.valor, 150);
    assert.equal(porId.d1.updatedAtMs, 11000);
    assert.equal(porId.r1.deleted, true);
    assert.equal('record' in porId.r1, false);

    // Eco das próprias escritas não gera nova publicação nem reaplicação.
    h.escritas.length = 0;
    await h.entregarRegistros([porId.d1, porId.r1]);
    assert.deepEqual(h.escritas, []);
});

test('edição remota mais nova é aplicada e emitida para a interface', async () => {
    const h = harness({ semeado: true });
    await h.iniciar();
    await h.entregarRegistros([documentoRegistroV2(itemDespesa(100), 5000)]);
    await h.entregarConfig(null);
    h.escritas.length = 0;
    await h.entregarRegistros([documentoRegistroV2(itemDespesa(777), 20000)]);
    assert.equal((await h.estadoLocal()).meses['2026-10'].despesas[0].valor, 777);
    assert.equal(h.estadosEmitidos.at(-1).dados.meses['2026-10'].despesas[0].valor, 777);
});

test('sem permissão nas regras novas: status permanente e dados locais preservados', async () => {
    const h = harness();
    await h.iniciar();
    h.client.falhaRegistros(Object.assign(new Error('denied'), { code: 'permission-denied' }));
    assert.equal(h.controller.session.permanent, true);
    assert.match(h.status.at(-1).texto, /recordsV2\/settingsV3/);
    assert.equal(h.status.at(-1).falhou, true);
    assert.equal((await h.estadoLocal()).meses['2026-10'].despesas[0].valor, 100);
});

test('restaurar backup substitui, arquiva o anterior e tombstona ausentes', async () => {
    const h = harness({ semeado: true });
    await h.iniciar();
    await h.entregarRegistros([
        documentoRegistroV2(itemDespesa(100), 5000),
        documentoRegistroV2(itemReceita(), 5000)
    ]);
    await h.entregarConfig({ version: 3, categories: ['Mercado', 'Outros'], theme: 'claro',
        budgets: { padrao: { Mercado: 500 }, meses: {} }, updatedAtMs: 5000 });
    h.escritas.length = 0;
    const backup = estadoBase();
    backup.meses['2026-10'].receitas = [];
    backup.meses['2026-10'].despesas[0].valor = 42;
    let renovada = null;
    const restaurado = await h.controller.importBackup(backup, () => true,
        ({ session }) => { renovada = session; });
    await h.controller.session.cadeia;
    assert.ok(renovada);
    assert.equal(restaurado.meses['2026-10'].despesas[0].valor, 42);
    const porId = Object.fromEntries(h.escritas.map(e => [e.documento.id || e.entityKey, e.documento]));
    assert.equal(porId.d1.record.valor, 42);
    assert.equal(porId.r1.deleted, true);
    const fila = await h.service.lerFila('alice');
    assert.equal(fila.recoveryKeys.length, 1);
    assert.ok(await h.db.ler(fila.recoveryKeys[0]));
});

test('flushForLogout publica e aguarda a fila nativa do SDK', async () => {
    const h = harness({ semeado: true });
    await h.iniciar();
    await h.entregarRegistros([documentoRegistroV2(itemDespesa(100), 5000)]);
    await h.entregarConfig(null);
    await h.controller.flushForLogout();
    assert.equal(h.client.aguardouPendentes, true);
    await h.controller.reverConfirmacoes();
});

test('cache-first pós-semeadura online: não publica nem aplica antes do snapshot do servidor', async () => {
    const h = harness({ semeado: true });
    await h.iniciar();
    // Cache velho (d1=50) e cópia local divergente (d1=100): o marcador de
    // semeado não dispensa o snapshot do servidor quando há rede.
    await h.entregarRegistros([documentoRegistroV2(itemDespesa(50), 5000)],
        { fromCache: true, hasPendingWrites: false });
    await h.entregarConfig(configBase(), { fromCache: true, hasPendingWrites: false });
    h.controller.localChanged();
    await h.controller.session.cadeia;
    assert.deepEqual(h.escritas, []);
    assert.equal((await h.estadoLocal()).meses['2026-10'].despesas[0].valor, 100);

    // Servidor tem edição mais nova de outro aparelho: ela vence e nada
    // da cópia local velha é republicado por cima com carimbo "agora".
    await h.entregarRegistros([
        documentoRegistroV2(itemDespesa(999), 6000),
        documentoRegistroV2(itemReceita(), 5000)
    ]);
    await h.entregarConfig(configBase());
    assert.equal((await h.estadoLocal()).meses['2026-10'].despesas[0].valor, 999);
    assert.deepEqual(h.escritas, []);
    assert.equal(h.status.at(-1).texto, 'Sincronizado');
});

test('offline pós-semeadura: publica a partir do cache para a fila do SDK', async () => {
    const h = harness({ semeado: true, online: false });
    await h.iniciar();
    await h.entregarRegistros([
        documentoRegistroV2(itemDespesa(100), 5000),
        documentoRegistroV2(itemReceita(), 5000)
    ], { fromCache: true, hasPendingWrites: false });
    await h.entregarConfig(configBase(), { fromCache: true, hasPendingWrites: false });
    assert.deepEqual(h.escritas, []);

    const antes = await h.estadoLocal();
    const editado = structuredClone(antes);
    editado.meses['2026-10'].despesas[0].valor = 150;
    await h.service.aplicarEdicao('alice', antes, editado, () => [], () => {}, () => true, null);
    h.controller.localChanged();
    await h.controller.session.cadeia;
    assert.equal(h.escritas.length, 1);
    assert.equal(h.escritas[0].documento.record.valor, 150);
    assert.equal(h.escritas[0].documento.updatedAtMs, 10000);
});

test('escrita obsoleta negada pelas regras é ignorada, sem permanente nem republicação em loop', async () => {
    const h = harness({ semeado: true });
    await h.iniciar();
    await h.entregarRegistros([
        documentoRegistroV2(itemDespesa(100), 5000),
        documentoRegistroV2(itemReceita(), 5000)
    ]);
    await h.entregarConfig(configBase());
    const tentativas = [];
    let negar = true;
    h.client.writeRecordV2 = async (_uid, entityKey, documento) => {
        tentativas.push({ entityKey, documento });
        if (negar) throw Object.assign(new Error('denied'), { code: 'permission-denied' });
    };

    const antes = await h.estadoLocal();
    const editado = structuredClone(antes);
    editado.meses['2026-10'].despesas[0].valor = 150;
    await h.service.aplicarEdicao('alice', antes, editado, () => [], () => {}, () => true, null);
    h.avancar(1000);
    h.controller.localChanged();
    await h.controller.session.cadeia;
    await aguardarMicrotarefas();
    assert.equal(tentativas.length, 1);
    assert.equal(h.controller.session.permanent, false);
    assert.doesNotMatch(h.status.at(-1).texto, /sem permissão/);

    // Rollback do cache para o documento antigo do servidor não republica
    // o carimbo negado (sem loop), e edição nova com carimbo maior publica.
    await h.entregarRegistros([
        documentoRegistroV2(itemDespesa(100), 5000),
        documentoRegistroV2(itemReceita(), 5000)
    ]);
    assert.equal(tentativas.length, 1);
    negar = false;
    const antes2 = await h.estadoLocal();
    const editado2 = structuredClone(antes2);
    editado2.meses['2026-10'].despesas[0].valor = 160;
    await h.service.aplicarEdicao('alice', antes2, editado2, () => [], () => {}, () => true, null);
    h.avancar(1000);
    h.controller.localChanged();
    await h.controller.session.cadeia;
    assert.equal(tentativas.length, 2);
    assert.equal(tentativas[1].documento.record.valor, 160);
    assert.ok(tentativas[1].documento.updatedAtMs > tentativas[0].documento.updatedAtMs);
});

test('semeadura negada sobre documento existente é ignorada e o servidor reconcilia', async () => {
    const h = harness();
    await h.iniciar();
    const tentativas = [];
    const escritaOriginal = h.client.writeRecordV2;
    h.client.writeRecordV2 = async (uid, entityKey, documento) => {
        tentativas.push(documento);
        if (documento.id === 'd1') throw Object.assign(new Error('denied'), { code: 'permission-denied' });
        return escritaOriginal(uid, entityKey, documento);
    };
    h.client.writeSettingsV3 = async () => {
        throw Object.assign(new Error('denied'), { code: 'permission-denied' });
    };
    // Corrida: o documento de d1 surgiu no servidor entre o snapshot e a
    // semeadura; a escrita com updatedAtMs=1 é negada pela monotonicidade.
    await h.entregarRegistros([]);
    await h.entregarConfig(null);
    await aguardarMicrotarefas();
    assert.equal(h.controller.session.permanent, false);
    assert.equal(h.storageDados.get('controleFinanceiro:syncB:semeado:alice'), '1');
    const tentativasD1 = tentativas.filter(d => d.id === 'd1').length;
    assert.equal(tentativasD1, 1);

    await h.entregarRegistros([
        documentoRegistroV2(itemDespesa(999), 5000),
        documentoRegistroV2(itemReceita(), MS_SEMEADURA)
    ]);
    await h.entregarConfig({ version: 3, categories: ['Mercado', 'Outros', 'Transporte'], theme: 'escuro',
        budgets: { padrao: { Transporte: 200 }, meses: {} }, updatedAtMs: 5000 });
    assert.equal((await h.estadoLocal()).meses['2026-10'].despesas[0].valor, 999);
    assert.deepEqual((await h.estadoLocal()).categorias, ['Mercado', 'Outros', 'Transporte']);
    assert.equal(tentativas.filter(d => d.id === 'd1').length, tentativasD1);
    assert.equal(h.status.at(-1).texto, 'Sincronizado');
});

test('conflito parcial: registro concorrente vence local, resto do lote aplica e não é republicado', async () => {
    const h = harness({ semeado: true });
    await h.iniciar();
    await h.entregarRegistros([
        documentoRegistroV2(itemDespesa(100), 5000),
        documentoRegistroV2(itemReceita(), 5000)
    ]);
    await h.entregarConfig(configBase());
    h.escritas.length = 0;
    // Edição local concorrente em d1 entre a leitura do estado e a
    // aplicação do lote remoto (d1=999, r1=2000).
    const aplicarOriginal = h.service.aplicarEdicao.bind(h.service);
    let primeira = true;
    h.service.aplicarEdicao = async (...args) => {
        if (primeira) {
            primeira = false;
            const antes = await h.estadoLocal();
            const editado = structuredClone(antes);
            editado.meses['2026-10'].despesas[0].valor = 111;
            await aplicarOriginal('alice', antes, editado, () => [], () => {}, () => true, null);
        }
        return aplicarOriginal(...args);
    };
    await h.entregarRegistros([
        documentoRegistroV2(itemDespesa(999), 20000),
        documentoRegistroV2(itemReceita(2000), 20000)
    ]);
    const local = await h.estadoLocal();
    assert.equal(local.meses['2026-10'].despesas[0].valor, 111);
    assert.equal(local.meses['2026-10'].receitas[0].valor, 2000);
    // Só a edição local concorrente é publicada, sobre o carimbo remoto;
    // r1 aplicado do lote não é sobrescrito pela cópia local velha.
    assert.equal(h.escritas.length, 1);
    assert.equal(h.escritas[0].documento.id, 'd1');
    assert.equal(h.escritas[0].documento.record.valor, 111);
    assert.equal(h.escritas[0].documento.updatedAtMs, 20001);
});

test('erro ao aplicar lote remoto não confirma conhecidos nem republica; próximo snapshot aplica', async () => {
    const h = harness({ semeado: true });
    await h.iniciar();
    await h.entregarRegistros([
        documentoRegistroV2(itemDespesa(100), 5000),
        documentoRegistroV2(itemReceita(), 5000)
    ]);
    await h.entregarConfig(configBase());
    const aplicarOriginal = h.service.aplicarEdicao.bind(h.service);
    let falhar = true;
    h.service.aplicarEdicao = async (...args) => {
        if (falhar) { falhar = false; throw new Error('falha de armazenamento'); }
        return aplicarOriginal(...args);
    };
    await h.entregarRegistros([documentoRegistroV2(itemDespesa(999), 20000)]);
    assert.equal((await h.estadoLocal()).meses['2026-10'].despesas[0].valor, 100);
    assert.deepEqual(h.escritas, []);
    h.controller.localChanged();
    await h.controller.session.cadeia;
    assert.deepEqual(h.escritas, []);

    await h.entregarRegistros([documentoRegistroV2(itemDespesa(999), 20000)]);
    assert.equal((await h.estadoLocal()).meses['2026-10'].despesas[0].valor, 999);
    assert.deepEqual(h.escritas, []);
});

test('flushForLogout online sem snapshot do servidor não publica às cegas', async () => {
    const h = harness({ semeado: true, networkTimeoutMs: 50 });
    await h.iniciar();
    await h.entregarRegistros([documentoRegistroV2(itemDespesa(100), 5000)],
        { fromCache: true, hasPendingWrites: false });
    await assert.rejects(h.controller.flushForLogout(), { code: 'account/sync-pending' });
    assert.deepEqual(h.escritas, []);
});

test('restaurar backup online sem snapshot do servidor aguarda e depois publica forçado', async () => {
    const h = harness({ semeado: true });
    await h.iniciar();
    const backup = estadoBase();
    backup.meses['2026-10'].receitas = [];
    backup.meses['2026-10'].despesas[0].valor = 42;
    await h.controller.importBackup(backup, () => true);
    await h.controller.session.cadeia;
    assert.deepEqual(h.escritas, []);

    await h.entregarRegistros([
        documentoRegistroV2(itemDespesa(100), 5000),
        documentoRegistroV2(itemReceita(), 5000)
    ]);
    assert.deepEqual(h.escritas, []);
    await h.entregarConfig(configBase());
    const porId = Object.fromEntries(h.escritas.map(e => [e.documento.id, e.documento]));
    assert.equal(porId.d1.record.valor, 42);
    assert.equal(porId.r1.deleted, true);
});

test('entityKey de ID longo acentuado passa de 512 e continua válido', () => {
    const idLongo = 'á'.repeat(128);
    const estado = estadoBase();
    estado.meses['2026-10'].despesas[0] = { ...estado.meses['2026-10'].despesas[0], id: idLongo };
    const escritas = planejarPublicacaoRegistros(estado, new Map(), 9000, { semeadura: true });
    const escrita = escritas.find(e => e.documento.id === idLongo);
    assert.ok(escrita.entityKey.length > 512);
    assert.ok(escrita.entityKey.length <= 1024);
    assert.equal(escrita.entityKey, recordEntityKey(escrita.documento));
    assert.equal(validarDocumentoRegistroV2({ ...escrita.documento, _docId: escrita.entityKey }), true);
});
