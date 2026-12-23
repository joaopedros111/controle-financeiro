# Sync B — recordsV2 (release 1.1.42, atrás de flag)

Substitui o caminho de sincronização por um modelo simples, sem tocar na
estrutura antiga:

- **Um documento por lançamento** em `users/<uid>/recordsV2/<entityKey>`,
  com o mesmo `entityKey` (hex de `mes/tipo/id`) já usado hoje.
  Documento ativo: `{month, type, id, record, deleted:false, updatedAtMs,
  updatedAt}`. Exclusão é tombstone: `deleted:true`, sem `record`, nunca
  `deleteDoc`.
- **Um único documento de configurações** em
  `users/<uid>/settingsV3/finance`:
  `{version:3, categories, theme, budgets, updatedAtMs, updatedAt}`.
  O tema continua preferência do aparelho e não decide conflito.
- **Offline nativo do SDK**: com a flag ligada, o cliente Firestore usa
  `persistentLocalCache` com `persistentMultipleTabManager`; a fila de
  escritas offline, retry e reconexão são do SDK.
- **Sem outbox/journal/recibo/CAS nossos** no caminho novo: escrita é
  `setDoc` idempotente por `entityKey`; conflito é last-writer-wins por
  registro, ordenado por `updatedAtMs` (relógio do aparelho que escreveu,
  monotônico em relação ao último valor conhecido daquele registro).
  As regras impõem a monotonicidade no update (`updatedAtMs` nunca
  regride, em `recordsV2` e `settingsV3`): escrita obsoleta — inclusive
  semeadura com `updatedAtMs = 1` sobre documento existente — é negada e
  o cliente a ignora sem travar a sessão; o snapshot do servidor traz o
  documento vencedor e reconcilia. Documento mais velho que o conhecido
  (ex.: semeadura atrasada) é sobrescrito de volta pelo valor conhecido.
  O `entityKey` hex de ID longo/unicode (128 caracteres acentuados já
  passam de 512) é aceito até 1024 caracteres hexadecimais nas regras.
- **Estrutura antiga intacta como arquivo**: `records`, `settingsV2`,
  `operations`, `conflicts`, gerações e a fila local não são lidos nem
  escritos pelo caminho novo. A única mutação local é soltar as travas
  `compatibilityBlocked`/`restoreJob` da fila (que bloqueariam a edição) e
  marcar `queue.syncB`; outbox, conflitos e históricos permanecem.
  Avisos de "confirmação pendente" da estrutura antiga não aparecem no
  sync B.

## Flag (desligada por padrão)

A 1.1.42 publica com o sync B **desligado**. Por aparelho:

- Abrir o app com `?syncB=1` ativa e grava a preferência
  (`localStorage controleFinanceiro:syncB=1`).
- Abrir com `?syncB=0` desativa e apaga a preferência.
- Sem parâmetro, vale a preferência gravada.

Motivo: o merge publica para todos os aparelhos ao mesmo tempo. Com a flag,
dá para semear a partir de um aparelho, conferir, e só depois ativar no
outro — e reverter sem tocar nos dados antigos.

## Semeadura (melhor esforço)

Na primeira sessão com a flag em um aparelho, o controlador aguarda o
snapshot do servidor antes de publicar qualquer coisa:

- Documento que já existe em `recordsV2`/`settingsV3` **vence** a cópia
  local divergente (a cópia local é atualizada).
- Registro local ausente no servidor é criado com `updatedAtMs = 1`, para
  nunca vencer uma edição real de outro aparelho.
- Depois da semeadura, um marcador local
  (`controleFinanceiro:syncB:semeado:<uid>`) registra que a semeadura já
  foi feita, mas **não** dispensa o snapshot do servidor quando há rede:
  online, nenhuma divergência é publicada (nem aplicada a partir do
  cache) antes do snapshot do servidor de registros e configurações —
  publicar a cópia local velha com carimbo "agora" sobrescreveria edição
  mais nova de outro aparelho, inclusive no fallback de cache em memória
  com marcador persistido. Offline, depois de semeado, a divergência
  publica a partir do snapshot do cache para a fila nativa do SDK.
- Publicação forçada também não publica às cegas online: o logout aguarda
  o snapshot do servidor (ou falha com sincronização pendente, cópias
  preservadas) e a restauração de backup fica pendente até o snapshot
  chegar, quando publica a diferença e tombstona os ausentes.
- Conhecidos remotos só são confirmados após aplicar o lote ao estado
  local. Em conflito parcial com edição local concorrente, o registro em
  conflito vence localmente e o restante do lote é aplicado registro a
  registro — nada do lote é republicado com a cópia local velha. Erro ao
  aplicar não confirma conhecidos nem publica; o próximo snapshot tenta
  de novo.
- Divergência não bloqueia: documento remoto inválido é ignorado com aviso
  no console; o restante sincroniza.

Consequência prática: **ative primeiro no aparelho com os dados certos**,
espere "Sincronizado", e só então ative no outro. Se o segundo aparelho
tiver registros locais que não existem no servidor, eles serão semeados
(mesmo que tenham sido excluídos um dia pelo caminho antigo em outro
aparelho).

## Pré-requisito: regras do Firestore

As regras de `recordsV2`/`settingsV3` estão neste PR em `firestore.rules`,
**sem deploy**. Antes de ativar `?syncB=1` em qualquer aparelho, publique
as regras (console do Firebase ou `firebase deploy --only firestore:rules`
a partir desta branch). Sem isso, o app mostra "Sync B sem permissão no
Firestore…" e os dados locais ficam preservados; nada é publicado.

## Homologação sugerida

1. Backup manual nos dois aparelhos (Ajustes → Salvar backup) e baixar o
   histórico, por precaução.
2. Publicar as regras novas (acima).
3. Merge da 1.1.42 e confirmar a atualização nos dois aparelhos **sem**
   ativar a flag: o comportamento deve ser idêntico ao da 1.1.41.
4. No aparelho com os dados certos (ex.: celular), abrir com `?syncB=1`,
   entrar com Google e esperar "Sincronizado". Conferir no console do
   Firestore que `users/<uid>/recordsV2` tem um documento por lançamento
   e que `settingsV3/finance` existe.
5. Criar/editar/excluir um lançamento de teste no celular; conferir o
   documento correspondente (exclusão vira `deleted:true`).
6. No PC, abrir com `?syncB=1`: os dados devem chegar do `recordsV2`
   (divergências locais do PC perdem para o servidor nesta primeira vez).
7. Testar offline: modo avião, editar nos dois aparelhos registros
   diferentes, voltar online — os dois convergem. Editar o **mesmo**
   registro nos dois: vence a edição com maior `updatedAtMs` (em geral, a
   última feita; relógio do aparelho muito adiantado/atrasado pode inverter
   o resultado).
8. Restaurar um backup com a flag ligada: substitui o estado, arquiva o
   anterior no histórico de recuperação e tombstona o que não está no
   backup.

## Reversão

- `?syncB=0` volta ao caminho antigo imediatamente. A estrutura antiga não
  foi alterada pelo sync B.
- Ressalva: edições feitas **enquanto o sync B estava ligado** só existem
  em `recordsV2` e no estado local; o caminho antigo não as lê do servidor.
  Ao reverter, o estado local continua no aparelho, mas o outro aparelho
  (no caminho antigo) não recebe essas edições e a reconciliação antiga
  pode arquivar divergências no histórico. Por isso a homologação é em um
  aparelho de cada vez, com backup antes.
- Apagar `recordsV2`/`settingsV3` no console volta a semeadura ao estado
  inicial (o marcador local de semeado deve ser limpo junto, ou a próxima
  publicação usa carimbos atuais).

## Limitações conhecidas

- LWW usa o relógio do aparelho; sem relógio confiável não há ordem total.
- Excluir offline e limpar os dados do site antes de reconectar pode
  ressuscitar o registro a partir do servidor (não há journal local).
- Restaurar backup offline antes da primeira semeadura/sincronização pode
  trazer de volta registros que só existiam no servidor (online, a
  restauração aguarda o snapshot do servidor e tombstona os ausentes).
- O bundle cresce ~90 KB minificados pelo cache persistente do SDK.
