// Sync B (recordsV2): um documento Firestore por lançamento em
// users/<uid>/recordsV2, um único documento de configurações em
// users/<uid>/settingsV3/finance e a fila offline nativa do SDK
// (persistentLocalCache, ativada no cliente quando a flag está ligada).
//
// Não há outbox, journal, recibo nem CAS neste caminho: a escrita é um
// setDoc idempotente por entityKey e o conflito é last-writer-wins por
// registro, ordenado por updatedAtMs (relógio do aparelho que escreveu,
// sempre monotônico em relação ao último valor conhecido do registro).
// As regras impõem a monotonicidade no update (updatedAtMs nunca regride):
// escrita obsoleta é negada e o cliente a ignora, sem travar a sessão.
// Online, nada é publicado a partir do cache antes do snapshot do
// servidor — nem depois da semeadura, nem forçado (logout/restauração);
// offline, a divergência entra na fila nativa do SDK.
// Exclusão é tombstone (deleted: true, sem `record`), nunca deleteDoc.
//
// A estrutura antiga (records/settingsV2/operations/conflicts/gerações e a
// fila local) fica intacta como arquivo: este controlador só lê o estado
// local (estado:<uid>) e escreve nas coleções novas. A semeadura é de
// melhor esforço a partir do estado local: na primeira sessão, documentos
// que já existem no servidor vencem a cópia local divergente e só os
// ausentes são criados (com updatedAtMs mínimo, para nunca vencer uma
// edição real de outro aparelho). Divergência não bloqueia a sincronização.
import { registrosFinanceiros, recordEntityKey, recordsEquivalent, validConflictRecord, validSyncIdentity, chaveLocalConta } from './sync-core.js?_release=1.1.42';
import { normalizarEstado, validarBackup, validarTotaisMonetarios } from './finance-core.js?_release=1.1.42';
import { financeSettings, prepareGenerationRestore, transientSyncError } from './automatic-sync-policy.js?_release=1.1.42';

const error = (code, message) => Object.assign(new Error(message), { code });
const copy = value => structuredClone(value);

// Flag por aparelho, desligada por padrão: ?syncB=1 grava a preferência,
// ?syncB=0 remove. Sem parâmetro, vale a preferência gravada.
export const CHAVE_SYNC_B = 'controleFinanceiro:syncB';
export function resolverFlagSyncB(parametro, gravado) {
    if (parametro === '1') return { ativo: true, acao: 'gravar' };
    if (parametro === '0') return { ativo: false, acao: 'remover' };
    return { ativo: gravado === '1', acao: null };
}
export function syncBAtivo(locationLike = globalThis.location, storage = globalThis.localStorage) {
    try {
        const parametro = new URL(locationLike.href).searchParams.get('syncB');
        const { ativo, acao } = resolverFlagSyncB(parametro, storage?.getItem(CHAVE_SYNC_B));
        if (acao === 'gravar') storage?.setItem(CHAVE_SYNC_B, '1');
        if (acao === 'remover') storage?.removeItem(CHAVE_SYNC_B);
        return ativo;
    } catch { return false; }
}

// Semeadura usa o menor carimbo possível: qualquer edição real (agora) ou
// documento já semeado/editado em outro aparelho vence a cópia semeada.
export const MS_SEMEADURA = 1;
const MS_MAXIMO = 4102444800000; // 2100-01-01, mesmo teto das regras.
const msValido = value => Number.isSafeInteger(value) && value >= 0 && value <= MS_MAXIMO;

export function documentoRegistroV2(item, updatedAtMs) {
    const documento = { month: item.month, type: item.type, id: item.id, deleted: item.deleted === true, updatedAtMs };
    if (!documento.deleted) documento.record = copy(item.record);
    return documento;
}
export function validarDocumentoRegistroV2(documento) {
    if (!documento || typeof documento !== 'object' || Array.isArray(documento)) return false;
    if (Object.keys(documento).some(key => !['month', 'type', 'id', 'record', 'deleted', 'updatedAtMs', 'updatedAt', '_docId', 'hasPendingWrites'].includes(key))) return false;
    if (!msValido(documento.updatedAtMs) || !validSyncIdentity(documento.id)) return false;
    if (documento._docId !== undefined && documento._docId !== recordEntityKey(documento)) return false;
    return validConflictRecord(documento);
}
const valorRegistro = documento => documento.deleted
    ? { month: documento.month, type: documento.type, id: documento.id, deleted: true }
    : { month: documento.month, type: documento.type, id: documento.id, deleted: false, record: documento.record };
const registrosEquivalentes = (a, b) => recordsEquivalent(valorRegistro(a), valorRegistro(b));

export function documentoConfiguracoesV3(settings, updatedAtMs) {
    return { version: 3, categories: [...settings.categories].sort(), theme: settings.theme,
        budgets: copy(settings.budgets), updatedAtMs };
}
export function validarDocumentoConfiguracoesV3(documento) {
    if (!documento || typeof documento !== 'object' || Array.isArray(documento)) return false;
    if (Object.keys(documento).some(key => !['version', 'categories', 'theme', 'budgets', 'updatedAtMs', 'updatedAt'].includes(key))) return false;
    if (documento.version !== 3 || !msValido(documento.updatedAtMs)) return false;
    if (!Array.isArray(documento.categories) || documento.categories.length > 1000
        || documento.categories.some(name => typeof name !== 'string' || !name.trim() || name.length > 40)
        || new Set(documento.categories).size !== documento.categories.length) return false;
    if (!['claro', 'escuro', 'rosa', 'floresta', 'pangolim'].includes(documento.theme)) return false;
    const budgets = documento.budgets;
    if (!budgets || typeof budgets !== 'object' || Array.isArray(budgets)
        || Object.keys(budgets).some(key => !['padrao', 'meses'].includes(key))) return false;
    const mapaValido = mapa => mapa && typeof mapa === 'object' && !Array.isArray(mapa)
        && Object.keys(mapa).length <= 1000
        && Object.entries(mapa).every(([categoria, valor]) => categoria.trim() && categoria.length <= 40
            && documento.categories.includes(categoria)
            && typeof valor === 'number' && Number.isFinite(valor) && valor >= 0 && valor <= 2 ** 44);
    return mapaValido(budgets.padrao) && budgets.meses && typeof budgets.meses === 'object' && !Array.isArray(budgets.meses)
        && Object.entries(budgets.meses).every(([mes, mapa]) => /^(20\d{2}|2100)-(0[1-9]|1[0-2])$/.test(mes) && mapaValido(mapa));
}
// Tema é preferência do aparelho (comportamento atual): não decide LWW.
const configuracoesEquivalentes = (a, b) => recordsEquivalent(
    { categories: [...a.categories].sort(), budgets: a.budgets },
    { categories: [...b.categories].sort(), budgets: b.budgets });

// Escritas necessárias para o estado local alcançar o remoto conhecido.
// Na semeadura só cria ausentes; depois, divergência local publica com
// carimbo atual e ausência local de registro ativo conhecido vira tombstone.
export function planejarPublicacaoRegistros(estado, conhecidos, agoraMs, { semeadura = false } = {}) {
    const escritas = [], locais = new Map();
    for (const item of registrosFinanceiros(estado)) {
        if (!validSyncIdentity(item.id)) continue;
        const entityKey = recordEntityKey(item);
        locais.set(entityKey, item);
        const conhecido = conhecidos.get(entityKey);
        if (!conhecido) {
            escritas.push({ entityKey, documento: documentoRegistroV2(item, semeadura ? MS_SEMEADURA : agoraMs) });
        } else if (!semeadura && !registrosEquivalentes(conhecido, { ...item, deleted: false })) {
            escritas.push({ entityKey, documento: documentoRegistroV2(item,
                Math.max(agoraMs, conhecido.updatedAtMs + 1)) });
        }
    }
    if (!semeadura) {
        for (const [entityKey, conhecido] of conhecidos) {
            if (!conhecido.deleted && !locais.has(entityKey)) {
                escritas.push({ entityKey, documento: documentoRegistroV2(
                    { month: conhecido.month, type: conhecido.type, id: conhecido.id, deleted: true },
                    Math.max(agoraMs, conhecido.updatedAtMs + 1)) });
            }
        }
    }
    return escritas;
}
export function planejarPublicacaoConfiguracoes(estado, conhecida, agoraMs, { semeadura = false } = {}) {
    const local = financeSettings(estado);
    if (!conhecida) return documentoConfiguracoesV3(local, semeadura ? MS_SEMEADURA : agoraMs);
    if (semeadura || configuracoesEquivalentes(local, conhecida)) return null;
    return documentoConfiguracoesV3(local, Math.max(agoraMs, conhecida.updatedAtMs + 1));
}

function aplicarDocumentoNoEstado(estado, documento) {
    estado.meses ||= {};
    estado.meses[documento.month] ||= { receitas: [], despesas: [] };
    const lista = estado.meses[documento.month][documento.type];
    const indice = lista.findIndex(item => item.id === documento.id);
    if (documento.deleted) { if (indice >= 0) lista.splice(indice, 1); return indice >= 0; }
    if (indice >= 0) {
        if (recordsEquivalent(lista[indice], documento.record)) return false;
        lista[indice] = copy(documento.record); return true;
    }
    lista.push(copy(documento.record)); return true;
}

// LWW por registro: documento mais novo (ou desconhecido, ou empate
// divergente) vence e é aplicado ao estado local. Documento mais velho que
// o conhecido é uma sobrescrita obsoleta (ex.: semeadura atrasada de outro
// aparelho): o valor conhecido é republicado e nada é aplicado.
export function reconciliarDocumentosRemotos(estado, documentos, conhecidos) {
    const proximo = copy(estado), conhecidosNovos = new Map(conhecidos), republicar = [], mudancas = [];
    let alterado = false, invalidos = 0;
    for (const documento of documentos || []) {
        if (!validarDocumentoRegistroV2(documento)) { invalidos++; continue; }
        const entityKey = recordEntityKey(documento), conhecido = conhecidosNovos.get(entityKey);
        if (conhecido && documento.updatedAtMs < conhecido.updatedAtMs) {
            if (!registrosEquivalentes(documento, conhecido)) republicar.push({ entityKey, documento: copy(conhecido) });
            continue;
        }
        if (conhecido && documento.updatedAtMs === conhecido.updatedAtMs && registrosEquivalentes(documento, conhecido)) continue;
        const limpo = documentoRegistroV2(documento, documento.updatedAtMs);
        conhecidosNovos.set(entityKey, limpo);
        // Mudanças do lote: só viram "conhecidas" depois de aplicadas ao
        // estado local (ou de o registro conflitar com edição local).
        mudancas.push({ entityKey, documento: copy(limpo) });
        if (aplicarDocumentoNoEstado(proximo, limpo)) alterado = true;
    }
    return { estado: proximo, conhecidos: conhecidosNovos, republicar, mudancas, alterado, invalidos };
}
export function reconciliarConfiguracoesRemotas(estado, documento, conhecida) {
    if (!documento || !validarDocumentoConfiguracoesV3(documento)) {
        return { estado, conhecida, republicar: null, alterado: false, invalido: Boolean(documento) };
    }
    const limpo = documentoConfiguracoesV3(documento, documento.updatedAtMs);
    if (conhecida && documento.updatedAtMs < conhecida.updatedAtMs) {
        return { estado, conhecida, republicar: configuracoesEquivalentes(documento, conhecida) ? null : copy(conhecida),
            alterado: false, invalido: false };
    }
    if (conhecida && documento.updatedAtMs === conhecida.updatedAtMs && configuracoesEquivalentes(documento, conhecida)) {
        return { estado, conhecida, republicar: null, alterado: false, invalido: false };
    }
    const proximo = { ...copy(estado), categorias: copy(documento.categories), orcamentos: copy(documento.budgets) };
    const alterado = !recordsEquivalent(estado.categorias, proximo.categorias)
        || !recordsEquivalent(estado.orcamentos, proximo.orcamentos);
    return { estado: proximo, conhecida: limpo, republicar: null, alterado, invalido: false };
}

const chaveSemeadura = uid => `controleFinanceiro:syncB:semeado:${uid}`;
const mensagemRede = 'Conexão lenta ou indisponível. Dados locais preservados; tentando novamente.';
const mensagemPermissao = 'Sync B sem permissão no Firestore. Publique as regras de recordsV2/settingsV3 ou desative com ?syncB=0. Dados locais preservados.';

export class RecordsV2Sync {
    constructor({ client, db, service, readLegacy, onAccount, onState, onStatus, onTransition = () => {},
        waitLocal = async () => {}, storageBlocked = () => false, connectivity = globalThis,
        networkTimeoutMs = 45000, localBarrier = null, accountPolicy = null, beforeAccountSync = null,
        onMigrationGate = () => {}, storage = globalThis.localStorage, agora = () => Date.now() }) {
        Object.assign(this, { client, db, service, readLegacy, accountPolicy, beforeAccountSync,
            onMigrationGate, onAccount, onState, onStatus, onTransition, waitLocal, storageBlocked,
            connectivity, networkTimeoutMs, localBarrier, storage, agora });
        this.session = null; this.sessionContext = {};
        this.online = connectivity.navigator?.onLine !== false;
    }
    current(s) { return this.session === s; }
    hidden() { return this.connectivity.document?.visibilityState === 'hidden'; }
    status(message, failed = false, confirmedAt = null) { this.onStatus(message, failed, confirmedAt); }
    novaSessao(user) {
        let semeado = false;
        try { semeado = this.storage?.getItem(chaveSemeadura(user.uid)) === '1'; } catch { /* sem marcador: semeia de novo, sem risco */ }
        return { uid: user.uid, user, stops: [], ready: false, permanent: false,
            localMigration: this.beforeAccountSync ? { pending: true, checking: true } : null,
            conhecidos: new Map(), configuracaoConhecida: null, semeado,
            snapshotRecebido: false, snapshotServidor: false,
            configSnapshotRecebido: false, configSnapshotServidor: false,
            // Escritas negadas por monotonicidade (obsoletas): não repetir
            // nem republicar o mesmo carimbo; edição nova tem carimbo maior.
            negadas: new Map(), configNegadaMs: null,
            publicacaoForcadaPendente: false, esperasServidor: [],
            pendentes: false, ouvindo: false, cadeia: Promise.resolve(), statusAtual: null };
    }
    async start() {
        if (this.unAuth) return;
        this.online = this.connectivity.navigator?.onLine !== false;
        let settleInitial;
        const initial = new Promise(resolve => { settleInitial = resolve; });
        let awaitingInitial = true;
        this.unAuth = this.client.onUser(user => {
            if (this.session?.localOnly && this.accountPolicy?.access?.kind === 'local'
                && (!user || !this.resumeGoogle || user.uid !== this.session.uid)) {
                if (awaitingInitial) { awaitingInitial = false; settleInitial(); } return;
            }
            if (this.accountPolicy && typeof this.client.authenticatedUser === 'function'
                && user !== this.client.authenticatedUser()) return;
            if (user && this.session?.user === user) {
                if (awaitingInitial) { awaitingInitial = false; settleInitial(); } return;
            }
            const transition = this.useAccount(user), session = this.session;
            void transition.catch(cause => this.report(cause, session)).finally(() => {
                if (awaitingInitial) { awaitingInitial = false; settleInitial(); }
            });
        });
        this.offline = () => { this.online = false; if (!this.session?.localOnly) this.status('Offline'); };
        this.reconnect = () => {
            this.online = this.connectivity.navigator?.onLine !== false;
            if (this.online && this.session && !this.session.localOnly) {
                if (!this.session.ouvindo && !this.session.localMigration?.pending) this.ouvir(this.session);
                this.localChanged();
            }
        };
        this.foreground = () => { if (!this.hidden()) this.reconnect(); };
        this.visibility = () => { if (!this.hidden()) this.foreground(); };
        this.connectivity.addEventListener?.('online', this.reconnect);
        this.connectivity.addEventListener?.('offline', this.offline);
        this.connectivity.addEventListener?.('focus', this.foreground);
        this.connectivity.addEventListener?.('pageshow', this.foreground);
        this.connectivity.document?.addEventListener?.('visibilitychange', this.visibility);
        try { await this.deadline(this.client.ready()); }
        catch (cause) {
            if (cause.code !== 'deadline-exceeded') throw cause;
            if (!this.session?.ready && !this.session?.localOnly) this.status(mensagemRede);
            return;
        }
        try { await this.deadline(initial); }
        catch (cause) {
            if (cause.code !== 'deadline-exceeded') throw cause;
            if (!this.session?.localOnly) this.status(mensagemRede);
        }
    }
    stop() {
        this.closeSession();
        this.unAuth?.(); this.unAuth = null;
        this.connectivity.removeEventListener?.('online', this.reconnect);
        this.connectivity.removeEventListener?.('offline', this.offline);
        this.connectivity.removeEventListener?.('focus', this.foreground);
        this.connectivity.removeEventListener?.('pageshow', this.foreground);
        this.connectivity.document?.removeEventListener?.('visibilitychange', this.visibility);
    }
    closeSession() {
        const s = this.session;
        this.session = null; this.sessionContext = {};
        if (s) { clearTimeout(s.timer); s.stops.forEach(stop => stop()); s.stops = []; s.ouvindo = false;
            s.esperasServidor?.splice(0).forEach(resolver => resolver()); }
    }
    deadline(task) {
        let timer;
        const timeout = new Promise((_, reject) => {
            timer = setTimeout(() => reject(error('deadline-exceeded', mensagemRede)), this.networkTimeoutMs);
        });
        return Promise.race([task, timeout]).finally(() => clearTimeout(timer));
    }
    assertRemote(s) {
        if (s?.localOnly || this.accountPolicy?.access?.kind === 'local') {
            throw error('account/local-only', 'Modo local não autoriza operações remotas. Entre novamente com Google.');
        }
        if (s && typeof this.client.authenticatedUser === 'function'
            && this.client.authenticatedUser()?.uid !== s.uid) {
            throw error('auth/user-token-expired', 'Sessão Google indisponível. Dados locais preservados; reconecte a conta.');
        }
    }
    emitState(s, stored, queue) {
        if (!this.current(s) || (s.visibleRevision ?? -1) > stored.revisao) return;
        s.visibleRevision = stored.revisao;
        // Confirmações pendentes da estrutura antiga são arquivo no sync B:
        // não geram aviso nem bloqueiam nada.
        this.onState(stored.dados, { generation: queue?.generation || 'legacy',
            recoveryNotices: (queue?.recoveryNotices || []).filter(item => !item.acknowledged),
            compatibilityBlocked: false, acknowledgementPending: 0 });
    }
    async useLocal(unlocked) {
        const access = unlocked?.access;
        if (!access || access.kind !== 'local' || this.accountPolicy?.access !== access
            || !await this.accountPolicy.isCurrent()) throw error('account/access-revoked', 'Acesso local alterado.');
        this.closeSession();
        const user = { uid: access.uid, localOnly: true };
        const s = { uid: access.uid, user, localOnly: true, stops: [], generation: access.generation, ready: false };
        this.session = s; this.onTransition(user);
        await this.onAccount(user);
        if (!this.current(s) || this.accountPolicy.access !== access || !await this.accountPolicy.isCurrent()) return;
        this.emitState(s, unlocked.state, unlocked.queue);
        this.status('Modo local — sem sessão Google e sem sincronização remota.');
    }
    async hydrateCurrent(s = this.session) {
        if (!s || !this.current(s)) return;
        const access = this.accountPolicy?.access;
        const active = () => this.current(s) && (!this.accountPolicy || this.accountPolicy.access === access);
        if (this.accountPolicy && !await this.accountPolicy.isCurrent() || !active()) return;
        const docs = await this.db.lerDocumentos(['estado:' + s.uid, 'fila:' + s.uid]);
        if (!active() || this.accountPolicy && !await this.accountPolicy.isCurrent() || !active()) return;
        const state = docs.get('estado:' + s.uid), queue = docs.get('fila:' + s.uid);
        if (!state || !Number.isSafeInteger(state.revisao) || !validarBackup(state.dados)
            || !validarTotaisMonetarios(state.dados) || !Array.isArray(queue?.outbox) || !Array.isArray(queue?.conflicts)) {
            throw error('sync/invalid-local', 'Cópia local incompleta. Recuperação necessária.');
        }
        this.emitState(s, state, queue);
    }
    async useAccount(user) {
        const formerUid = this.session?.uid;
        this.closeSession();
        const context = this.sessionContext;
        this.onTransition(user);
        if (!user) {
            this.accountPolicy?.hide();
            await this.waitLocal();
            if (this.sessionContext === context) {
                if (formerUid && this.accountPolicy && !this.accountPolicy.closing) await this.accountPolicy.revoke(formerUid);
                if (this.sessionContext === context) await this.onAccount(null);
            }
            return;
        }
        const s = this.novaSessao(user);
        this.session = s; this.status('Sincronizando');
        await this.waitLocal(); if (!this.current(s)) return;
        if (this.accountPolicy) {
            try {
                await this.accountPolicy.identify(user,
                    () => this.current(s) && (!this.client.authenticatedUser || this.client.authenticatedUser() === user));
            } catch (cause) {
                if (this.current(s)) {
                    this.accountPolicy.hide(); this.closeSession(); this.onTransition(null);
                    await this.onAccount(null); this.status(cause.message, true);
                }
                throw cause;
            }
            if (!this.current(s)) return;
        }
        const cached = await this.db.ler('estado:' + s.uid);
        if (!this.current(s)) return;
        if (cached) {
            const queue = await this.service.lerFila(s.uid);
            if (!this.current(s)) return;
            if (!Number.isSafeInteger(cached.revisao) || cached.revisao < 0 || !validarBackup(cached.dados)
                || !validarTotaisMonetarios(cached.dados) || !Array.isArray(queue?.outbox) || !Array.isArray(queue?.conflicts)) {
                throw error('sync/invalid-local', 'Dados locais incompletos. Recuperação necessária.');
            }
            await this.onAccount(user); if (!this.current(s)) return;
            this.emitState(s, cached, queue);
        }
        if (this.beforeAccountSync) {
            const discovery = await this.beforeAccountSync(user, () => this.current(s));
            if (!this.current(s)) return;
            if (!discovery || typeof discovery.required !== 'boolean') {
                throw error('migration/discovery-unavailable', 'Não foi possível verificar as fontes locais. A sincronização foi pausada.');
            }
            s.localMigration = discovery.required ? { ...discovery, pending: true, checking: false } : null;
        }
        const saved = this.readLegacy(chaveLocalConta(s.uid));
        if (!['valido', 'ausente'].includes(saved.estado)) throw error('sync/invalid-local', 'Dados locais precisam de recuperação.');
        const initialized = await this.service.inicializar(s.uid,
            normalizarEstado(saved.estado === 'valido' ? saved.valor : null),
            { outbox: [], conflicts: [], lastConfirmed: null, settingsPristine: saved.estado === 'ausente' });
        if (!this.current(s)) return;
        await this.onAccount(user); if (!this.current(s)) return;
        // Única mutação na fila antiga: soltar travas do caminho anterior
        // (compatibilidade/restauração em curso) que bloqueariam a edição
        // local. Outbox, conflitos e históricos permanecem como arquivo.
        const queue = await this.service.lerFila(s.uid);
        if (!this.current(s)) return;
        if (queue.compatibilityBlocked || queue.restoreJob || !queue.syncB?.ativo) {
            await this.service.alterarFila(s.uid, q => {
                if (!this.current(s)) throw error('persistence/cancelled', 'Sessão alterada.');
                delete q.compatibilityBlocked; delete q.restoreJob;
                q.syncB = { ativo: true, desde: new Date(this.agora()).toISOString() };
                return q;
            });
            if (!this.current(s)) return;
        }
        s.generation = initialized.fila.generation || 'legacy';
        this.onMigrationGate(s.localMigration);
        this.emitState(s, initialized.estado, await this.service.lerFila(s.uid));
        if (!s.localMigration?.pending) this.ouvir(s);
    }
    async resumeAfterLocalReview(expectedSession, action, journalKey = null) {
        const s = expectedSession;
        if (!['keep-separate', 'import-applied'].includes(action) || !this.current(s) || !s.localMigration?.pending) {
            throw error('migration/review-required', 'Revisão explícita da sessão atual obrigatória.');
        }
        if (this.accountPolicy && !await this.accountPolicy.isCurrent()) throw error('persistence/cancelled', 'Sessão alterada.');
        if (action === 'import-applied') {
            if (!journalKey?.startsWith('restore-recovery:' + s.uid + ':migration-')) {
                throw error('migration/review-required', 'Diário obrigatório.');
            }
            const journal = await this.db.ler(journalKey);
            if (!this.current(s) || !journal || journal.version !== 1 || journal.kind !== 'anonymous-google-import'
                || journal.uid !== s.uid || !['applied', 'confirmed'].includes(journal.state)
                || !journal.consent?.explicit || !journal.consent?.ownershipAcknowledged) {
                throw error('migration/review-required', 'Importação durável não comprovada.');
            }
        }
        s.localMigration = null; this.onMigrationGate(null);
        this.ouvir(s);
    }
    ouvir(s) {
        if (!this.current(s) || s.localOnly || s.ouvindo) return;
        try {
            this.assertRemote(s);
            s.stops.push(
                this.client.listenRecordsV2(s.uid,
                    (documentos, metadata) => this.enfileirar(s, () => this.aoReceberRegistros(s, documentos, metadata)),
                    cause => this.aoFalharListener(s, cause)),
                this.client.listenSettingsV3(s.uid,
                    (documento, metadata) => this.enfileirar(s, () => this.aoReceberConfiguracoes(s, documento, metadata)),
                    cause => this.aoFalharListener(s, cause)));
            s.ouvindo = true; s.ready = true;
        } catch (cause) { this.report(cause, s); }
    }
    aoFalharListener(s, cause) {
        if (!this.current(s)) return;
        s.stops.splice(0).forEach(stop => stop()); s.ouvindo = false; s.ready = false;
        if (cause?.code === 'permission-denied') {
            s.permanent = true; this.status(mensagemPermissao, true); return;
        }
        this.report(cause, s);
        clearTimeout(s.timer);
        s.timer = setTimeout(() => { if (this.current(s) && this.online) this.ouvir(s); }, 5000);
        s.timer.unref?.();
    }
    enfileirar(s, tarefa) {
        s.cadeia = s.cadeia.then(async () => {
            if (!this.current(s)) return;
            try { await tarefa(); } catch (cause) { if (this.current(s)) this.report(cause, s); }
        });
        return s.cadeia;
    }
    async aplicarEstadoRemoto(s, base, proposta) {
        try {
            const result = await this.service.aplicarEdicao(s.uid, base, proposta, () => [], () => {},
                () => this.current(s), null);
            if (this.current(s)) this.emitState(s, result.estado, result.fila);
            return { aplicado: true, conflitos: [] };
        } catch (cause) {
            // Edição local concorrente no mesmo registro: ela acabou de ser
            // feita neste aparelho e vence; a publicação seguinte a envia
            // com carimbo atual sobre o documento remoto conhecido.
            if (cause?.name === 'ConflitoEdicao') return { aplicado: false, conflitos: cause.keys || [] };
            throw cause;
        }
    }
    servidorPronto(s) { return s.snapshotServidor && s.configSnapshotServidor; }
    notificarServidor(s) {
        if (this.servidorPronto(s)) s.esperasServidor.splice(0).forEach(resolver => resolver());
    }
    // Conflito parcial no lote: aplica registro a registro. O registro em
    // conflito com edição local concorrente confirma o conhecido remoto
    // (a publicação envia a edição local por cima); os demais só confirmam
    // depois de aplicados. Sem isso, publicar() sobrescreveria o lote
    // remoto inteiro com a cópia local velha.
    async aplicarMudancasIndividuais(s, mudancas, conflitos) {
        const conflitantes = new Set(conflitos);
        for (const { entityKey, documento } of mudancas) {
            if (!this.current(s)) return;
            const chaveConflito = `registro:${JSON.stringify([documento.month, documento.type, documento.id])}`;
            if (conflitantes.has(chaveConflito)) { s.conhecidos.set(entityKey, copy(documento)); continue; }
            const stored = await this.db.ler('estado:' + s.uid);
            if (!this.current(s) || !stored) return;
            const unico = reconciliarDocumentosRemotos(stored.dados, [documento], s.conhecidos);
            if (!unico.alterado) { s.conhecidos = unico.conhecidos; continue; }
            const aplicacao = await this.aplicarEstadoRemoto(s, stored.dados, normalizarEstado(unico.estado));
            if (aplicacao.aplicado) s.conhecidos = unico.conhecidos;
            else if (aplicacao.conflitos.includes(chaveConflito)) s.conhecidos.set(entityKey, copy(documento));
            // Outro conflito: não confirma o conhecido. A cópia local segue
            // igual ao conhecido antigo, então publicar() não sobrescreve
            // nada e o próximo snapshot tenta aplicar de novo.
        }
    }
    async aoReceberRegistros(s, documentos, metadata) {
        s.snapshotRecebido = true;
        if (!metadata?.fromCache) s.snapshotServidor = true;
        s.pendentes = Boolean(metadata?.hasPendingWrites);
        this.notificarServidor(s);
        // Online, snapshot só do cache (antes do servidor) não é aplicado
        // nem publicado: ele pode estar velho em relação ao servidor e à
        // cópia local. O snapshot do servidor reconcilia em seguida.
        // Offline, o cache é a única fonte e reconcilia normalmente.
        if (this.online && !s.snapshotServidor && metadata?.fromCache) { this.atualizarStatus(s); return; }
        const stored = await this.db.ler('estado:' + s.uid);
        if (!this.current(s) || !stored) return;
        const resultado = reconciliarDocumentosRemotos(stored.dados, documentos, s.conhecidos);
        if (resultado.invalidos) console.warn(`Sync B: ${resultado.invalidos} documento(s) recordsV2 inválido(s) ignorado(s).`);
        // Conhecidos só são confirmados após aplicar com sucesso. Erro na
        // aplicação propaga sem confirmar e sem publicar: o próximo
        // snapshot (coleção inteira) tenta de novo. Exceção: restauração
        // com publicação forçada pendente confirma os conhecidos sem
        // aplicar — o backup restaurado vence na publicação, e aplicar o
        // snapshot por cima dele desfaria a restauração.
        if (s.publicacaoForcadaPendente) s.conhecidos = resultado.conhecidos;
        else if (!resultado.alterado) s.conhecidos = resultado.conhecidos;
        else {
            const aplicacao = await this.aplicarEstadoRemoto(s, stored.dados, normalizarEstado(resultado.estado));
            if (!this.current(s)) return;
            if (aplicacao.aplicado) s.conhecidos = resultado.conhecidos;
            else await this.aplicarMudancasIndividuais(s, resultado.mudancas, aplicacao.conflitos);
        }
        for (const [entityKey, conhecido] of s.conhecidos) {
            if ((s.negadas.get(entityKey) ?? -1) < conhecido.updatedAtMs) s.negadas.delete(entityKey);
        }
        for (const escrita of s.publicacaoForcadaPendente ? [] : resultado.republicar) {
            if ((s.negadas.get(escrita.entityKey) ?? -1) >= escrita.documento.updatedAtMs) continue;
            this.escreverRegistro(s, escrita);
        }
        await this.publicar(s);
        this.atualizarStatus(s);
    }
    async aoReceberConfiguracoes(s, documento, metadata) {
        s.configSnapshotRecebido = true;
        if (!metadata?.fromCache) s.configSnapshotServidor = true;
        s.pendentesConfig = Boolean(metadata?.hasPendingWrites);
        this.notificarServidor(s);
        if (this.online && !s.configSnapshotServidor && metadata?.fromCache) { this.atualizarStatus(s); return; }
        const stored = await this.db.ler('estado:' + s.uid);
        if (!this.current(s) || !stored) return;
        const resultado = reconciliarConfiguracoesRemotas(stored.dados, documento, s.configuracaoConhecida);
        if (resultado.invalido) console.warn('Sync B: documento settingsV3 inválido ignorado.');
        // Restauração pendente: confirma a conhecida sem aplicar, idem registros.
        if (s.publicacaoForcadaPendente) s.configuracaoConhecida = resultado.conhecida;
        else if (!resultado.alterado) s.configuracaoConhecida = resultado.conhecida;
        else {
            const aplicacao = await this.aplicarEstadoRemoto(s, stored.dados, normalizarEstado(resultado.estado));
            if (!this.current(s)) return;
            // Documento único: no conflito, a edição local concorrente
            // vence e a publicação a envia sobre o conhecido confirmado.
            if (aplicacao.aplicado || aplicacao.conflitos.length) s.configuracaoConhecida = resultado.conhecida;
        }
        if (s.configuracaoConhecida && (s.configNegadaMs ?? -1) < s.configuracaoConhecida.updatedAtMs) {
            s.configNegadaMs = null;
        }
        if (resultado.republicar && !s.publicacaoForcadaPendente
            && (s.configNegadaMs ?? -1) < resultado.republicar.updatedAtMs) {
            this.escreverConfiguracoes(s, resultado.republicar);
        }
        await this.publicar(s);
        this.atualizarStatus(s);
    }
    escreverRegistro(s, { entityKey, documento }) {
        const anterior = s.conhecidos.get(entityKey);
        s.conhecidos.set(entityKey, copy(documento));
        let escrita;
        try { escrita = this.client.writeRecordV2(s.uid, entityKey, copy(documento)); }
        catch (cause) { escrita = Promise.reject(cause); }
        Promise.resolve(escrita).catch(cause => {
            if (!this.current(s)) return;
            if (cause?.code === 'permission-denied') {
                // Monotonicidade das regras: já existe documento com
                // carimbo maior no servidor (ex.: semeadura =1 sobre
                // documento existente). Escrita obsoleta é ignorada, sem
                // travar a sessão; o snapshot do servidor traz o documento
                // vencedor e reconcilia. O conhecido otimista fica para
                // não republicar a cópia velha antes disso, e o carimbo
                // negado não é repetido nem republicado.
                s.negadas.set(entityKey, documento.updatedAtMs);
                console.warn('Sync B: escrita recordsV2 obsoleta ignorada (documento mais novo no servidor).');
                this.atualizarStatus(s);
                return;
            }
            // Sem a escrita, o conhecido otimista suprimiria a retentativa.
            if (recordsEquivalent(s.conhecidos.get(entityKey), documento)) {
                if (anterior) s.conhecidos.set(entityKey, anterior); else s.conhecidos.delete(entityKey);
            }
            this.aoFalharEscrita(s, cause);
        });
    }
    escreverConfiguracoes(s, documento) {
        const anterior = s.configuracaoConhecida;
        s.configuracaoConhecida = copy(documento);
        let escrita;
        try { escrita = this.client.writeSettingsV3(s.uid, copy(documento)); }
        catch (cause) { escrita = Promise.reject(cause); }
        Promise.resolve(escrita).catch(cause => {
            if (!this.current(s)) return;
            if (cause?.code === 'permission-denied') {
                // Idem registros: configurações obsoletas são ignoradas.
                s.configNegadaMs = Math.max(s.configNegadaMs ?? -1, documento.updatedAtMs);
                console.warn('Sync B: escrita settingsV3 obsoleta ignorada (documento mais novo no servidor).');
                this.atualizarStatus(s);
                return;
            }
            if (recordsEquivalent(s.configuracaoConhecida, documento)) s.configuracaoConhecida = anterior;
            this.aoFalharEscrita(s, cause);
        });
    }
    aoFalharEscrita(s, cause) {
        // permission-denied de escrita é tratado como obsoleto em
        // escreverRegistro/escreverConfiguracoes; regras ausentes negam
        // também a leitura e o listener marca a sessão como permanente.
        this.report(cause, s);
    }
    // Publica a diferença entre o estado local e o remoto conhecido.
    // Online, aguarda o snapshot do servidor (registros e configurações)
    // antes de publicar qualquer divergência — antes e depois da
    // semeadura, com ou sem marcador, inclusive publicação forçada:
    // a partir do cache (ou sem cache, no fallback de memória) a cópia
    // local velha sobrescreveria edição mais nova de outro aparelho com
    // carimbo "agora". Offline, depois de semeado, a divergência entra
    // na fila nativa do SDK a partir do snapshot do cache.
    async publicar(s, { forcar = false } = {}) {
        if (!this.current(s) || s.localOnly || s.localMigration?.pending || s.permanent) return;
        if (this.storageBlocked()) return;
        const forcarEfetivo = forcar || s.publicacaoForcadaPendente;
        const servidorPronto = this.servidorPronto(s);
        if (this.online && !servidorPronto) return;
        if (!forcarEfetivo && (!s.snapshotRecebido || (!s.semeado && !servidorPronto))) return;
        await this.waitLocal();
        if (!this.current(s)) return;
        const stored = await this.db.ler('estado:' + s.uid);
        if (!this.current(s) || !stored) return;
        const semeadura = !s.semeado && !forcarEfetivo;
        for (const escrita of planejarPublicacaoRegistros(stored.dados, s.conhecidos, this.agora(), { semeadura })) {
            if ((s.negadas.get(escrita.entityKey) ?? -1) >= escrita.documento.updatedAtMs) continue;
            this.escreverRegistro(s, escrita);
        }
        if (s.configSnapshotRecebido || forcarEfetivo) {
            const documento = planejarPublicacaoConfiguracoes(stored.dados, s.configuracaoConhecida,
                this.agora(), { semeadura });
            if (documento && (s.configNegadaMs ?? -1) < documento.updatedAtMs) {
                this.escreverConfiguracoes(s, documento);
            }
        }
        s.publicacaoForcadaPendente = false;
        if (!s.semeado && servidorPronto) {
            s.semeado = true;
            try { this.storage?.setItem(chaveSemeadura(s.uid), '1'); } catch { /* marcador é só otimização */ }
        }
        this.atualizarStatus(s);
    }
    localChanged() {
        const s = this.session;
        if (s?.localOnly) { this.status('Modo local — sem sessão Google e sem sincronização remota.'); return; }
        if (!s) return;
        if (!this.online) this.status('Offline');
        else if (!s.permanent) this.status('Sincronizando');
        this.enfileirar(s, () => this.publicar(s));
    }
    request() { this.localChanged(); }
    atualizarStatus(s) {
        if (!this.current(s) || s.localOnly || s.permanent) return;
        let texto;
        if (!this.online) texto = 'Offline';
        else if (!s.snapshotServidor || !s.configSnapshotServidor || s.pendentes || s.pendentesConfig) texto = 'Sincronizando';
        else texto = 'Sincronizado';
        const confirmado = texto === 'Sincronizado' && s.statusAtual !== 'Sincronizado'
            ? new Date(this.agora()).toISOString() : null;
        s.statusAtual = texto;
        this.status(texto, false, confirmado);
    }
    report(cause, s = this.session) {
        if (!s || !this.current(s) || cause?.code === 'persistence/cancelled' || cause?.code === 'update/draining') return;
        if (cause?.code === 'permission-denied') {
            s.permanent = true; this.status(mensagemPermissao, true); return;
        }
        if (transientSyncError(cause) || !this.online) { this.status(this.online ? mensagemRede : 'Offline'); return; }
        this.status(cause?.message || 'Falha na sincronização.', true);
    }
    // Nada a rever no sync B: não há confirmações pendentes neste caminho.
    async reverConfirmacoes() {}
    async flushForLogout() {
        const s = this.session;
        if (s?.localMigration?.pending) throw error('migration/review-required', 'Fontes locais preservadas; revise antes de sincronizar.');
        if (!s || s.localOnly || !this.online || this.connectivity.navigator?.onLine === false) {
            throw error('account/offline', 'Offline: copies preserved');
        }
        // Forçar não publica às cegas online: sem o snapshot do servidor,
        // aguarda ele chegar (fora da cadeia, que o processa) ou desiste
        // com sync-pending, preservando as cópias locais.
        if (!this.servidorPronto(s)) {
            if (s.permanent || !s.ouvindo) throw error('account/sync-pending', 'Synchronization still pending');
            try {
                await this.deadline(new Promise(resolve => s.esperasServidor.push(resolve)));
            } catch (cause) {
                if (!this.current(s)) throw error('persistence/cancelled', 'Session changed');
                if (cause.code !== 'deadline-exceeded') throw cause;
                throw error('account/sync-pending', 'Synchronization still pending');
            }
            if (!this.current(s)) throw error('persistence/cancelled', 'Session changed');
            if (!this.servidorPronto(s)) throw error('account/sync-pending', 'Synchronization still pending');
        }
        await this.enfileirar(s, () => this.publicar(s, { forcar: true }));
        await this.deadline(this.client.waitForPendingWrites());
        if (!this.current(s)) throw error('persistence/cancelled', 'Session changed');
        const stored = await this.db.ler('estado:' + s.uid);
        const restantes = planejarPublicacaoRegistros(stored.dados, s.conhecidos, this.agora());
        const config = planejarPublicacaoConfiguracoes(stored.dados, s.configuracaoConhecida, this.agora());
        if (restantes.length || config) throw error('account/sync-pending', 'Synchronization still pending');
    }
    // Restaurar backup substitui o estado local e publica a diferença com
    // carimbo atual: registros ausentes no backup viram tombstone e as
    // configurações do backup vencem. O estado anterior fica arquivado na
    // chave de recuperação, como no caminho antigo.
    async importBackup(raw, confirm = () => false, onSessionRenewed = () => {}, updateContext = null) {
        if (this.localBarrier && !updateContext) {
            return this.localBarrier.executar(ctx => this.importBackup(raw, confirm, onSessionRenewed, ctx));
        }
        const db = updateContext ? updateContext.banco(this.db) : this.db;
        let s = this.session;
        if (s?.localMigration?.pending) throw error('migration/review-required', 'Revisão das fontes locais obrigatória antes de restaurar.');
        if (s?.localOnly) throw error('account/local-only', 'Restauração remota indisponível no modo local.');
        if (!s) throw error('sync/sign-in-required', 'Entre com Google antes de importar para a conta.');
        const previousSession = s;
        const assertCurrent = () => {
            if (!this.current(s)) throw error('persistence/cancelled', 'Sessão alterada durante a restauração.');
        };
        assertCurrent();
        const previous = await db.ler(`estado:${s.uid}`);
        assertCurrent();
        const restored = prepareGenerationRestore(raw, previous?.dados?.tema);
        if (!validarTotaisMonetarios(restored)) throw error('sync/invalid-backup', 'Backup excede os limites financeiros.');
        if (!confirm()) return null;
        assertCurrent();
        await this.waitLocal();
        assertCurrent();
        const conhecidos = s.conhecidos, configuracaoConhecida = s.configuracaoConhecida, semeado = s.semeado;
        const negadas = s.negadas, configNegadaMs = s.configNegadaMs;
        this.closeSession();
        s = this.novaSessao(previousSession.user);
        s.conhecidos = conhecidos; s.configuracaoConhecida = configuracaoConhecida; s.semeado = semeado;
        s.negadas = negadas; s.configNegadaMs = configNegadaMs;
        // Publicação forçada da restauração: online, só depois do snapshot
        // do servidor (publicar() segura a pendência até lá); offline,
        // entra na fila nativa do SDK.
        s.publicacaoForcadaPendente = true;
        s.localMigration = null;
        s.snapshotRecebido = previousSession.snapshotRecebido;
        s.snapshotServidor = previousSession.snapshotServidor;
        s.configSnapshotRecebido = previousSession.configSnapshotRecebido;
        s.configSnapshotServidor = previousSession.configSnapshotServidor;
        s.generation = previousSession.generation;
        this.session = s;
        onSessionRenewed(Object.freeze({ controller: this, previousSession, session: s }));
        assertCurrent();
        const recoveryKey = `restore-recovery:${s.uid}:syncb-${this.agora()}`;
        const result = await db.alterarDocumentos([`estado:${s.uid}`, `fila:${s.uid}`, recoveryKey], docs => {
            assertCurrent();
            const stored = docs.get(`estado:${s.uid}`), queue = docs.get(`fila:${s.uid}`);
            docs.set(recoveryKey, { state: copy(stored.dados), queue: copy(queue), reason: 'explicit-restore-syncb' });
            queue.recoveryKeys = [...new Set([...(queue.recoveryKeys || []), recoveryKey])];
            delete queue.compatibilityBlocked; delete queue.restoreJob;
            stored.dados = restored; stored.revisao++;
            docs.set(`estado:${s.uid}`, stored); docs.set(`fila:${s.uid}`, queue);
            return docs;
        });
        assertCurrent();
        this.emitState(s, result.get(`estado:${s.uid}`), result.get(`fila:${s.uid}`));
        this.ouvir(s);
        this.enfileirar(s, () => this.publicar(s, { forcar: true }));
        return result.get(`estado:${s.uid}`).dados;
    }
}
