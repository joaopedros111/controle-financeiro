// Persistência local transacional (estado + fila-arquivo no IndexedDB).
// Sem outbox/journal/recibo: a sincronização recordsV2 publica a partir
// da divergência de estado; a fila local antiga permanece só como arquivo
// de recuperação e não recebe operações novas.
import { ConflitoPersistencia } from './transactional-state.js?_release=1.1.43';
import { combinarEdicaoFinanceira } from './financial-intents.js?_release=1.1.43';
import { operationId } from './sync-core.js?_release=1.1.43';

const copy = (value) => structuredClone(value);
const validRevision = (value) => Number.isSafeInteger(value) && value >= 0;
export class ServicoFinanceiroAtomico {
    constructor(db, validarEstado, validarFila = () => true, locks = globalThis.navigator?.locks) {
        this.db = db;
        this.settingsLocks = locks;
        this.validarEstado = validarEstado;
        this.validarFila = validarFila;
    }
    // Importação conservadora: ambos os documentos são criados juntos.
    // Estado IndexedDB já existente jamais é substituído pela origem local.
    // Shared across cooperating tabs; no IndexedDB transaction stays open during network I/O.
    // Local edits remain available without Web Locks, but publication fails closed.
    coordenarSettings(uid, executar, publicacao = false) {
        if (!(uid === '@local' || /^[A-Za-z0-9_-]{1,128}$/.test(uid || ''))) return Promise.reject(new Error('UID invalido'));
        if (this.settingsLocks) return this.settingsLocks.request('controleFinanceiro:settings:' + uid, executar);
        if (publicacao) return Promise.reject(Object.assign(new Error('Publicacao de configuracoes requer Web Locks para coordenar abas.'), {code:'sync/coordination-unavailable'}));
        return Promise.resolve().then(executar);
    }
    async inicializar(uid, estadoLegado, filaLegada) {
        if (typeof uid !== 'string' || !uid.trim() || uid.includes(':') ||
            !this.validarEstado(estadoLegado) || !this.validarFila(filaLegada)) {
            throw new Error('Origem legada inválida; migração bloqueada');
        }
        const stateKey = `estado:${uid}`, queueKey = `fila:${uid}`;
        const docs = await this.db.alterarDocumentos([stateKey, queueKey], (records) => {
            const s = records.get(stateKey), q = records.get(queueKey);
            if ((s === null) !== (q === null)) throw new Error('Migração parcial: revisão manual obrigatória');
            if (s === null) {
                records.set(stateKey, { revisao: 0, dados: copy(estadoLegado), origem: 'localStorage' });
                records.set(queueKey, copy(filaLegada));
            } else if (!validRevision(s.revisao) || !this.validarEstado(s.dados) || !this.validarFila(q)) {
                throw new Error('Dados IndexedDB inválidos; migração bloqueada');
            }
            return records;
        });
        return { estado: docs.get(stateKey), fila: docs.get(queueKey) };
    }
    // Recovery only: never creates financial operations, including deletions.
    async preservarEdicaoRejeitada(uid, base, proposta, reason) {
        if (!(uid === '@local' || /^[A-Za-z0-9_-]{1,128}$/.test(uid || ''))
            || !this.validarEstado(base) || !this.validarEstado(proposta)) throw new Error('Recuperação de edição inválida');
        const key = `restore-recovery:${uid}:edit-${operationId(uid, reason, { base, proposta })}`;
        const queueKey = `fila:${uid}`;
        const docs = await this.db.alterarDocumentos([queueKey, key], docs => {
            const queue = docs.get(queueKey);
            if (!queue || !this.validarFila(queue)) throw new Error('Fila não inicializada');
            if (!docs.get(key)) docs.set(key, { reason, base: copy(base), proposta: copy(proposta), state: copy(proposta) });
            queue.recoveryKeys = [...new Set([...(queue.recoveryKeys || []), key])];
            queue.recoveryNotices ||= [];
            if (!queue.recoveryNotices.some(item => item.id === key)) queue.recoveryNotices.push({ id: key, code: 'rejected-edit', acknowledged: false });
            docs.set(queueKey, queue); return docs;
        });
        return docs.get(queueKey);
    }
    // Merge transacional de intenções, sem exclusões decorrentes de snapshots velhos.
    async aplicarEdicao(uid, estadoBase, estadoEditado, criarOperacoes = () => [], editarFila = () => {}, isCurrent = () => true, expectedGeneration = null) {
        if (typeof uid !== 'string' || !uid.trim() || uid.includes(':') ||
            !this.validarEstado(estadoBase) || !this.validarEstado(estadoEditado)) {
            throw new Error('Edição financeira inválida');
        }
        const stateKey = `estado:${uid}`, queueKey = `fila:${uid}`;
        const docs = await this.db.alterarDocumentos([stateKey, queueKey], (records) => {
            if (!isCurrent()) throw Object.assign(new Error('Sessão de persistência invalidada'), { code: 'persistence/cancelled' });
            const previous = records.get(stateKey), queue = records.get(queueKey);
            if (!previous || !validRevision(previous.revisao) || !this.validarEstado(previous.dados) ||
                !queue || !this.validarFila(queue) || !Array.isArray(queue.outbox)) {
                throw new Error('Persistência não inicializada ou inválida');
            }
            if (queue.compatibilityBlocked) throw Object.assign(new Error('Atualize o aplicativo para continuar. Os dados locais foram preservados.'), { code: 'sync/upgrade-required' });
            if (queue.restoreJob) throw Object.assign(new Error('Restauração em preparação; alterações anteriores não serão reaplicadas.'), { code: 'sync/restore-in-progress' });
            if (expectedGeneration !== null && expectedGeneration !== (queue.generation || 'legacy')) throw Object.assign(new Error('A geração financeira mudou.'), { code: 'sync/generation-changed' });
            const merged = combinarEdicaoFinanceira(estadoBase, estadoEditado, previous.dados);
            if (!this.validarEstado(merged.estado)) throw new Error('Resultado financeiro inválido');
            const newQueue = copy(queue);
            const criticalEdit = merged.mudancas.length || JSON.stringify(previous.dados.categorias) !== JSON.stringify(merged.estado.categorias)
                || JSON.stringify(previous.dados.orcamentos) !== JSON.stringify(merged.estado.orcamentos);
            if (criticalEdit) {
                if (newQueue.settingsPristine === true) newQueue.settingsPristine = false;
                if (newQueue.firstLinkSource === 'anonymous') newQueue.firstLinkSource = 'account';
            }
            editarFila(newQueue, copy(merged.estado));
            if (!this.validarFila(newQueue)) throw new Error('Fila resultante inválida');
            if (!isCurrent()) throw Object.assign(new Error('Sessão de persistência invalidada'), { code: 'persistence/cancelled' });
            const alterado = JSON.stringify(previous.dados) !== JSON.stringify(merged.estado);
            records.set(stateKey, alterado ? { ...previous, revisao: previous.revisao + 1, dados: merged.estado } : previous);
            records.set(queueKey, newQueue);
            return records;
        });
        return { estado: docs.get(stateKey), fila: docs.get(queueKey) };
    }
    // A fila é modificada dentro da transação IndexedDB, nunca por read-modify-write
    // realizado em memória entre abas. O método não faz rede nem altera o estado.
    async lerFila(uid) {
        if (!(uid === '@local' || /^[A-Za-z0-9_-]{1,128}$/.test(uid || ''))) throw new Error('UID inválido');
        const fila = await this.db.ler(`fila:${uid}`);
        if (!fila || !this.validarFila(fila) || !Array.isArray(fila.outbox))
            throw new Error('Fila não inicializada ou inválida');
        return copy(fila);
    }
    async alterarFila(uid, transformar) {
        if (!(uid === '@local' || /^[A-Za-z0-9_-]{1,128}$/.test(uid || '')) || typeof transformar !== 'function')
            throw new Error('UID ou transformação inválida');
        return this.coordenarSettings(uid, () => this.db.alterar(`fila:${uid}`, (original) => {
            if (!original || !this.validarFila(original) || !Array.isArray(original.outbox))
                throw new Error('Fila não inicializada ou inválida');
            const atual = copy(original);
            const proxima = transformar(atual);
            if (!proxima || typeof proxima.then === 'function' || !this.validarFila(proxima)
                || !Array.isArray(proxima.outbox)) throw new Error('Fila resultante inválida');
            return copy(proxima);
        }));
    }
}
