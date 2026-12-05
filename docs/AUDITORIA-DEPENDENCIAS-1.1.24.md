# Auditoria de dependências — 1.1.24

Auditoria executada em 2026-12-05, com Node.js 24.22.3 e npm 11.19.1, consultando o registry do NPM.

| Comando | Resultado |
|---|---:|
| `npm audit` | 14 moderadas, 0 altas, 0 críticas |
| `npm audit --omit=dev` | 0 vulnerabilidades |

As ocorrências moderadas residuais estão na árvore de ferramentas de desenvolvimento do `firebase-tools@15.38.1`; nenhuma está no conjunto de dependências de produção. O NPM sugere `firebase-tools@13.11.2`, uma alteração major e downgrade; essa opção não foi aplicada. As ferramentas de emulador e teste permanecem na versão 15.38.1, validada pelas suítes do projeto.

| Pacote afetado | Versão instalada | Faixa afetada indicada pelo NPM |
|---|---:|---|
| `@google-cloud/pubsub` | 5.3.1 | 5.1.0–6.0.0 |
| `@opentelemetry/core` | 1.30.1 | <2.8.0 |
| `archiver` | 7.0.1 | 7.0.0–7.0.1 |
| `archiver-utils` | 5.0.2 | >=5.0.1 (via `glob`) |
| `exegesis` | 4.3.0 | >=4.1.2 (via `glob`) |
| `firebase-tools` | 15.38.1 | >=13.11.3 (dependências transitivas) |
| `gaxios` | 6.7.1 e 7.1.3 | 6.4.0–6.7.1 e 7.1.3 |
| `gcp-metadata` | 8.1.4 | 8.1.3–8.1.4 |
| `glob` | 10.5.0 | <=14.0.5 |
| `google-gax` | 5.0.8 | 5.0.5–5.0.8 |
| `minimatch` | 9.0.9 | 7.0.0–11.0.7 |
| `rimraf` | 5.0.10 | 4.2.0–6.1.1 |
| `uuid` | 9.0.1 | <11.1.1 |
| `zip-stream` | 6.0.1 | 6.0.0–6.0.1 |

Os avisos primários reportados incluem:

- OpenTelemetry Core: [GHSA-8988-4f7v-96qf](https://github.com/advisories/GHSA-8988-4f7v-96qf).
- Glob: [GHSA-3g3m-2fjr-6pw4](https://github.com/advisories/GHSA-3g3m-2fjr-6pw4) e [GHSA-c6wh-w8c3-cv3g](https://github.com/advisories/GHSA-c6wh-w8c3-cv3g).
- minimatch: [GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249) e [GHSA-c859-jr93-m5j4](https://github.com/advisories/GHSA-c859-jr93-m5j4).
- uuid: [GHSA-w5hq-g745-h8pq](https://github.com/advisories/GHSA-w5hq-g745-h8pq).

As correções dos achados originais foram mantidas: `websocket-driver@0.8.3`, `cross-spawn@7.1.1`, `tar@8.1.2` e `ws@8.23.1`. Esses pacotes e os demais itens de desenvolvimento não integram o `published-site`: o artefato é estático, sem `node_modules`, `package.json` ou lockfile. O bundle de navegador contém as dependências necessárias do Firebase e `npm audit --omit=dev` confirma que a árvore de produção está limpa.

## Critério de acompanhamento

Reexecutar as duas auditorias após mudanças no lockfile. Esta exceção cobre somente os 14 avisos moderados da árvore de desenvolvimento identificados acima; qualquer aviso alto/crítico ou qualquer vulnerabilidade de produção bloqueia a publicação.
