# Sincronização recordsV2 (único caminho desde a 1.1.43)

A 1.1.42 introduziu o sync B atrás da flag `?syncB=1`; com o sync B ativo
e funcionando, a 1.1.43 remove o modelo antigo do código publicado e torna
o recordsV2 o caminho único, sem flag nem parâmetro:

- **Um documento por lançamento** em `users/<uid>/recordsV2/<entityKey>`,
  com o mesmo `entityKey` (hex de `mes/tipo/id`) já usado hoje.
  Documento ativo: `{month, type, id, record, deleted:false, updatedAtMs,
  updatedAt}`. Exclusão é tombstone: `deleted:true`, sem `record`, nunca
  `deleteDoc`.
- **Um único documento de configurações** em
  `users/<uid>/settingsV3/finance`:
  `{version:3, categories, theme, budgets, updatedAtMs, updatedAt}`.
  O tema continua preferência do aparelho e não decide conflito.
- **Offline nativo do SDK**: o cliente Firestore usa sempre
  `persistentLocalCache` com `persistentMultipleTabManager` (fallback para
  cache em memória se o IndexedDB do SDK estiver indisponível); a fila de
  escritas offline, retry e reconexão são do SDK.
- **Sem outbox/journal/recibo/CAS**: escrita é `setDoc` idempotente por
  `entityKey`; conflito é last-writer-wins por registro, ordenado por
  `updatedAtMs` (relógio do aparelho que escreveu, monotônico em relação
  ao último valor conhecido daquele registro). As regras impõem a
  monotonicidade no update (`updatedAtMs` nunca regride, em `recordsV2` e
  `settingsV3`): escrita obsoleta — inclusive semeadura com
  `updatedAtMs = 1` sobre documento existente — é negada e o cliente a
  ignora sem travar a sessão; o snapshot do servidor traz o documento
  vencedor e reconcilia. Documento mais velho que o conhecido (ex.:
  semeadura atrasada) é sobrescrito de volta pelo valor conhecido.
  O `entityKey` hex de ID longo/unicode é aceito até 1024 caracteres
  hexadecimais nas regras.

## O que foi removido na 1.1.43 (só código)

- A flag `?syncB=1`/`?syncB=0` e a preferência gravada: não há mais
  parâmetro nem reversão por URL. Voltar ao modelo antigo exigiria uma
  nova versão.
- O controlador antigo do site publicado
  (`published-site/automatic-finance-sync.js`), o bloco de sincronização
  manual legada do `app.js` publicado e a UI de "operações com
  confirmação pendente" / botão "Rever confirmação".
- Do cliente Firebase: `list`, `getSettings`/`saveSettings`, `listen`,
  `listenConflicts`/`resolveConflict`, `commit` (transação com CAS),
  histórico automático remoto e `verifyOperation` (recibos). A revisão de
  fontes locais antigas (`localMigrationSnapshot`) passou a ler
  `recordsV2`/`settingsV3` do servidor.
- Edições locais não geram mais operações de outbox nem marcam settings
  como sujas: o controlador publica a partir da divergência de estado.

**Nenhum dado foi apagado.** As coleções antigas no Firestore (`records`,
`settingsV2`, `operations`, `conflicts`, gerações) e a fila local
(`fila:<uid>`, com outbox/conflitos/históricos) permanecem intactas como
arquivo; o código novo não as lê nem escreve. A única mutação local é
soltar as travas `compatibilityBlocked`/`restoreJob` da fila (que
bloqueariam a edição) e marcar `queue.syncB`. A árvore-fonte histórica da
raiz do repositório (não embarcada no site publicado) não foi reescrita
nesta limpeza.

## Atualização do PWA (correção na 1.1.43)

Sintoma: navegadores atualizavam, o PWA instalado ficava na versão
antiga. Causas encontradas no service worker publicado:

1. A instalação **não chamava `skipWaiting()`**: o worker novo ficava em
   `waiting` enquanto o PWA mantivesse um cliente vivo, e a ativação
   dependia do fluxo de confirmação no app. Navegadores atualizavam
   porque abas fecham; o PWA standalone mantém o cliente por muito tempo.
2. A ativação publicada só fazia `clients.claim()` e **não apagava caches
   de releases anteriores**, que cresciam a cada versão até a instalação
   falhar no limite de admissão de 64 MB de bytes retidos.
3. O registro não usava `updateViaCache: 'none'` nem chamava
   `registration.update()` ao abrir.

Correção: `skipWaiting()` após o precache validado; a admissão da
instalação não conta os caches antigos que a ativação apaga (senão um
aparelho já acima do limite nunca instalaria o worker que limpa);
ativação apaga os caches antigos do app (só Cache Storage — IndexedDB e
localStorage, onde vivem os dados, não são tocados), faz
`clients.claim()` e navega os clientes controlados pelo worker antigo
para a versão nova (a página 1.1.42 aberta não tem o reload do código
novo e os imports `_release` antigos quebrariam com o cache apagado);
registro com `updateViaCache: 'none'` + `registration.update()` ao
abrir; e a página aberta recarrega uma vez quando o controlador troca.
Risco residual: um rascunho digitado e ainda não salvo no instante da
troca pode se perder no reload.

## Semeadura (melhor esforço)

Na primeira sessão recordsV2 em um aparelho (inclusive o que nunca ativou
a flag na 1.1.42), o controlador aguarda o snapshot do servidor antes de
publicar qualquer coisa:

- Documento que já existe em `recordsV2`/`settingsV3` **vence** a cópia
  local divergente (a cópia local é atualizada).
- Registro local ausente no servidor é criado com `updatedAtMs = 1`, para
  nunca vencer uma edição real de outro aparelho.
- Depois da semeadura, um marcador local
  (`controleFinanceiro:syncB:semeado:<uid>`) registra que a semeadura já
  foi feita, mas **não** dispensa o snapshot do servidor quando há rede:
  online, nenhuma divergência é publicada (nem aplicada a partir do
  cache) antes do snapshot do servidor de registros e configurações.
  Offline, depois de semeado, a divergência publica a partir do snapshot
  do cache para a fila nativa do SDK.
- Publicação forçada também não publica às cegas online: o logout aguarda
  o snapshot do servidor (ou falha com sincronização pendente, cópias
  preservadas) e a restauração de backup fica pendente até o snapshot
  chegar, quando publica a diferença e tombstona os ausentes.
- Conhecidos remotos só são confirmados após aplicar o lote ao estado
  local. Em conflito parcial com edição local concorrente, o registro em
  conflito vence localmente e o restante do lote é aplicado registro a
  registro. Erro ao aplicar não confirma conhecidos nem publica; o
  próximo snapshot tenta de novo.
- Divergência não bloqueia: documento remoto inválido é ignorado com aviso
  no console; o restante sincroniza.

Consequência prática: **antes do merge da 1.1.43, ative o sync B também
no segundo aparelho** (abrir a 1.1.42 com `?syncB=1` e esperar
"Sincronizado"). Assim os dois aparelhos já convergem em `recordsV2` e a
1.1.43 só remove código. Se o segundo aparelho só atualizar direto para a
1.1.43, a semeadura dele acontece nessa primeira abertura: divergências
locais perdem para o servidor e registros locais ausentes no servidor são
semeados (mesmo que tenham sido excluídos um dia pelo caminho antigo em
outro aparelho). Edições que só existiram no modelo antigo e nunca foram
semeadas não são lidas das coleções antigas; o estado local do aparelho é
a fonte de semeadura.

## Pré-requisito: regras do Firestore

As regras de `recordsV2`/`settingsV3` já estão em `firestore.rules` e
precisam estar **publicadas** no Firebase antes de qualquer aparelho
usar a 1.1.43 (console do Firebase ou
`firebase deploy --only firestore:rules`). Sem isso, o app mostra
"Sincronização sem permissão no Firestore…" e os dados locais ficam
preservados; nada é publicado.

## Limitações conhecidas

- LWW usa o relógio do aparelho; sem relógio confiável não há ordem total.
- Excluir offline e limpar os dados do site antes de reconectar pode
  ressuscitar o registro a partir do servidor (não há journal local).
- Restaurar backup offline antes da primeira semeadura/sincronização pode
  trazer de volta registros que só existiam no servidor (online, a
  restauração aguarda o snapshot do servidor e tombstona os ausentes).
- Sem reversão por URL: depois do merge, voltar exigiria nova versão/PR.
- Importação de fontes anônimas antigas fica bloqueada (a geração da fila
  antiga nunca casa com `recordsV2`): é seguro — nada é importado sem
  revisão — mas journal de importação pendente do caminho antigo não
  retoma; a saída é escolher não importar. A exportação de histórico não
  inclui mais os journals `ack-` antigos nem o histórico automático
  remoto (continuam como arquivo local/remoto, sem via de exportação).
