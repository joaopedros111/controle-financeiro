import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { relative, sep } from "node:path";
import { versaoValida } from "../update-manager.js";

const root = new URL("../", import.meta.url);
const read = (path) => readFile(new URL(path, root), "utf8");

function validarConsistenciaRelease(conteudoMetadados, codigoServiceWorker) {
    assert.equal(typeof conteudoMetadados, "string", "version.json está ausente");
    const metadados = JSON.parse(conteudoMetadados);
    assert.equal(metadados.name, "Controle Financeiro");
    assert.ok(versaoValida(metadados.version), "version.json contém versão inválida");

    const identidade = codigoServiceWorker.match(/const VERSAO_SERVICE_WORKER = "([^"]+)";/);
    assert.ok(identidade, "identidade de build ausente no Service Worker");
    assert.equal(identidade[1], metadados.version, "identidade do Service Worker diverge de version.json");

    const prefixoCache = codigoServiceWorker.match(/const PREFIXO_CACHE = "([^"]+)";/);
    const sufixoCache = codigoServiceWorker.match(/const CACHE = PREFIXO_CACHE \+ "(v[1-9]\d*)";/);
    assert.ok(prefixoCache?.[1], "prefixo do cache ausente");
    assert.ok(sufixoCache, "identificador do cache não segue o padrão PREFIXO_CACHE + vN");

    return {
        cache: `${prefixoCache[1]}${sufixoCache[1]}`,
        prefixoCache: prefixoCache[1]
    };
}

function lerRecursosPrecache(codigoServiceWorker) {
    const lista = codigoServiceWorker.match(/const ARQUIVOS = \[([\s\S]*?)\];/);
    assert.ok(lista, "lista ARQUIVOS do precache ausente");
    return [...lista[1].matchAll(/"([^"]+)"/g)].map((match) => match[1]);
}

test("referências estáticas do app apontam para IDs existentes e únicos", async () => {
    const [html, app] = await Promise.all([read("index.html"), read("app.js")]);
    const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]);
    const idSet = new Set(ids);
    assert.equal(idSet.size, ids.length, "há IDs duplicados no HTML");
    const usados = [...app.matchAll(/\$\("([^"]+)"\)/g)].map((match) => match[1]);
    assert.deepEqual([...new Set(usados.filter((id) => !idSet.has(id)))], [], "há seletores de ID sem elemento no HTML");
});

test("módulos e estilos usados pela página estão incluídos no cache offline", async () => {
    const [html, serviceWorker, manifest] = await Promise.all([
        read("index.html"), read("sw.js"), read("manifest.json")
    ]);
    const scope = new URL("https://example.test/finance/");
    const precache = new Set(lerRecursosPrecache(serviceWorker));
    const arquivosEssenciais = [
        ...[...html.matchAll(/<link[^>]+href="([^"]+)"/g)].map((match) => match[1]),
        ...[...html.matchAll(/<script[^>]+src="([^"]+)"/g)].map((match) => match[1]),
        ...JSON.parse(manifest).icons.map((icone) => icone.src)
    ];

    const pendentes = ["app.js"];
    const visitados = new Set();
    while (pendentes.length) {
        const arquivo = pendentes.pop();
        if (visitados.has(arquivo)) continue;
        visitados.add(arquivo);
        const codigo = await read(arquivo);
        for (const [, , dependencia] of codigo.matchAll(/(?:\bfrom\s+|\bimport\s*\(\s*|\bimport\s+)(["'])(\.\/[^"']+)\1/g)) {
            const caminho = fileURLToPath(new URL(dependencia, new URL(arquivo, root)));
            pendentes.push(relative(fileURLToPath(root), caminho).split(sep).join("/"));
        }
    }
    arquivosEssenciais.push(...visitados);

    for (const recurso of arquivosEssenciais) {
        const caminhoPrecache = recurso.startsWith("./") ? recurso : `./${recurso}`;
        assert.ok(precache.has(caminhoPrecache), `${caminhoPrecache} não consta no precache`);
        assert.ok(
            new URL(caminhoPrecache, scope).pathname.startsWith(scope.pathname),
            `${caminhoPrecache} escapa do escopo do app publicado em subdiretório`
        );
        assert.ok(
            caminhoPrecache === "./firebase-sync.bundle.js"
                ? existsSync(fileURLToPath(new URL("firebase-sync-entry.js", root)))
                : existsSync(fileURLToPath(new URL(caminhoPrecache, root))),
            `${caminhoPrecache} não existe no projeto`
        );
    }
    for (const recurso of precache) {
        assert.ok(
            new URL(recurso, scope).pathname.startsWith(scope.pathname),
            `${recurso} do precache escapa do escopo do app`
        );
        assert.ok(
            recurso === "./firebase-sync.bundle.js"
                ? existsSync(fileURLToPath(new URL("firebase-sync-entry.js", root)))
                : existsSync(fileURLToPath(new URL(recurso, root))),
            `${recurso} do precache não existe no projeto`
        );
    }
});

test("versão instalada e publicada usam metadados semver relativos e não cacheados para verificação", async () => {
    const [metadata, html, app, serviceWorker] = await Promise.all([
        read("version.json"), read("index.html"), read("app.js"), read("sw.js")
    ]);
    const release = validarConsistenciaRelease(metadata, serviceWorker);
    assert.match(release.cache.slice(release.prefixoCache.length), /^v\d+$/);
    for (const id of [
        "versao-instalada", "versao-publicada", "data-verificacao-atualizacao",
        "resultado-verificacao-atualizacao", "status-atualizacao"
    ]) assert.ok(html.includes(`id="${id}"`), `${id} ausente`);
    assert.match(app, /lerVersaoControlador\(navigator\.serviceWorker\)/);
    assert.match(app, /versaoControlador\s*\?\s*\{ version: versaoControlador \}\s*:\s*await lerVersaoInstalada\(\)/);
    assert.match(app, /lerVersaoPublicada\(\)/);
    assert.match(app, /navigator\.serviceWorker\.getRegistration\(escopo\)/);
    assert.match(app, /if \(verificacaoAtualizacaoAtiva\) return/);
    assert.match(app, /botao\.disabled = true;[\s\S]*botao\.textContent = "Verificando…"/);
    assert.match(app, /window\.confirm\([\s\S]*Versão instalada:[\s\S]*Versão disponível:/);
    assert.match(app, /resultado === "cancelado"/);
    assert.match(app, /await instalarAtualizacao\([\s\S]*publicada\.version\)/);
    assert.match(app, /if \(versaoAtivada !== publicada\.version\)/);
    assert.match(app, /Nova versão instalada e controlando esta página/);
    assert.ok(lerRecursosPrecache(serviceWorker).includes("./version.json"));
    assert.ok(lerRecursosPrecache(serviceWorker).includes("./update-manager.js"));
    assert.match(serviceWorker, /searchParams\.has\("_verificacao"\)/);
    assert.match(serviceWorker, /requisicao\.cache === "no-cache"/);
    assert.match(serviceWorker, /fetch\(requisicao, \{ cache: "no-store" \}\)/);
});

test("verificações do release detectam metadados ausentes, inválidos e incompatíveis", async () => {
    const serviceWorker = await read("sw.js");
    const metadadosValidos = await read("version.json");
    assert.throws(() => validarConsistenciaRelease(null, serviceWorker), /version\.json está ausente/);
    assert.throws(() => validarConsistenciaRelease("{", serviceWorker), SyntaxError);
    assert.throws(
        () => validarConsistenciaRelease('{"name":"Controle Financeiro","version":"inválida"}', serviceWorker),
        /versão inválida/
    );
    assert.throws(
        () => validarConsistenciaRelease(
            '{"name":"Controle Financeiro","version":"9.9.9"}',
            serviceWorker
        ),
        /diverge de version\.json/
    );
    assert.throws(
        () => validarConsistenciaRelease(
            metadadosValidos,
            serviceWorker.replace(/const CACHE = PREFIXO_CACHE \+ "v\d+";/, 'const CACHE = "cache-sem-versão";')
        ),
        /não segue o padrão/
    );
});

test("workflow de Pages publica main pelo artefato oficial sem gravar a versão na branch", async () => {
    const [workflow, builder] = await Promise.all([
        read(".github/workflows/pages.yml"), read("scripts/prepare-pages.mjs")
    ]);
    assert.match(workflow, /branches:\s*\n\s+- main/);
    assert.match(workflow, /uses: actions\/configure-pages@v5/);
    assert.match(workflow, /uses: actions\/upload-pages-artifact@v3/);
    assert.match(workflow, /uses: actions\/deploy-pages@v4/);
    const versaoPublicada = JSON.parse(
        await readFile(new URL("../published-site/version.json", import.meta.url), "utf8")
    ).version;
    assert.match(workflow, /version=\$\(node -p "require\('\.\/published-site\/version\.json'\)\.version"\)/);
    assert.match(workflow, /manifest="release-\$\{version\}\.sha256"/);
    assert.match(workflow, /if \[\[ ! -f "\$manifest" \]\]/);
    assert.match(workflow, /sha256sum -c "\.\.\/\$manifest"/);
    assert.match(workflow, /expected=\$\(find \. -type f \| wc -l\)/);
    assert.match(workflow, /actual=\$\(wc -l < "\.\.\/\$manifest"\)/);
    assert.match(workflow, /if \[\[ "\$expected" -ne "\$actual" \]\]/);
    assert.match(versaoPublicada, /^\d+\.\d+\.\d+$/);
    assert.doesNotMatch(workflow, /node scripts\/prepare-pages\.mjs/);
    assert.match(workflow, /Confirm this is still the latest main commit/);
    assert.match(workflow, /steps\.current\.outputs\.is_current == 'true'/);
    assert.doesNotMatch(workflow, /git push|git commit|contents:\s*write/i);
    assert.match(builder, /metadados\.version = versaoPublicada/);
    assert.match(builder, /VERSAO_SERVICE_WORKER = "\$\{versaoPublicada\}"/);
    assert.match(builder, /CACHE = PREFIXO_CACHE \+ "v\$\{numeroCache\}"/);
    assert.match(builder, /version\.json e a identidade do Service Worker estão inconsistentes/);
});

test('a aplicação só recarrega e marca conclusão após confirmar a nova versão', async () => {
    { // Cenário: a aplicação só recarrega depois de confirmar a identidade ativa e não duplica recargas
    const app = await read("app.js");
    const inicioVerificacao = app.indexOf("async function verificarAtualizacao");
    const fimVerificacao = app.indexOf("const verificarAtualizacaoAutomaticamente", inicioVerificacao);
    const fluxoVerificacao = app.slice(inicioVerificacao, fimVerificacao);
    const confirmacaoIdentidade = app.indexOf("if (versaoAtivada !== publicada.version)");
    const recarga = app.indexOf("window.location.reload()");
    assert.doesNotMatch(fluxoVerificacao, /storage\.(?:salvar|limpar)|localStorage|indexedDB/);
    assert.ok(confirmacaoIdentidade >= 0, "a versão ativa precisa ser comparada com a versão aceita");
    assert.ok(recarga > confirmacaoIdentidade, "a recarga deve ocorrer apenas após confirmar a versão ativa");
    assert.equal((app.match(/window\.location\.reload\(\)/g) || []).length, 1);
    }
    { // Cenário: a atualização só é marcada como concluída após confirmar os arquivos carregados
    const app = await read("app.js");
    const inicioCargaVersao = app.indexOf("async function carregarVersaoInstalada");
    const fimCargaVersao = app.indexOf("function registrarResultadoVerificacao", inicioCargaVersao);
    const cargaVersao = app.slice(inicioCargaVersao, fimCargaVersao);
    const inicioAtualizacao = app.indexOf("atualizar: async () => {");
    const fimRecarga = app.indexOf("window.location.reload()", inicioAtualizacao);
    const fluxoAntesDaRecarga = app.slice(inicioAtualizacao, fimRecarga);

    assert.match(cargaVersao, /validarVersaoAplicacao\(/);
    assert.match(cargaVersao, /if \(versaoAguardando === metadados\.version\)/);
    assert.match(cargaVersao, /registrarResultadoVerificacao\(.*Atualizado para a versão/);
    assert.doesNotMatch(fluxoAntesDaRecarga, /registrarResultadoVerificacao\(.*Atualizado para a versão/);
    assert.match(fluxoAntesDaRecarga, /sessionStorage\.setItem\(CHAVE_ATUALIZACAO_PENDENTE/);
    }
});

test("verificação automática roda ao iniciar, retornar ao app e recuperar conexão", async () => {
    const app = await read("app.js");
    assert.match(app, /criarVerificadorAutomatico\(\s*\(\) => verificarAtualizacao\(\{ automatico: true \}\)/);
    assert.match(app, /document\.addEventListener\("visibilitychange", \(\) => \{\s*if \(document\.visibilityState === "visible"\) solicitarVerificacaoAutomatica\(\)/);
    assert.match(app, /window\.addEventListener\("pageshow", \(evento\) => \{\s*if \(evento\.persisted\) solicitarVerificacaoAutomatica\(\)/);
    assert.match(app, /window\.addEventListener\("online", solicitarVerificacaoAutomatica\)/);
    assert.match(app, /document\.readyState === "complete"\) solicitarVerificacaoAutomatica\(\)/);
    assert.match(app, /if \(!navigator\.onLine\) return;\s*verificarAtualizacaoAutomaticamente\(\)/);
    assert.match(app, /automatico && confirmacaoAtualizacao\.foiAdiada\(publicada\.version\)/);
    assert.match(app, /confirmacaoAtualizacao\.confirmar\(versaoAtual, versaoNova, automatico\)/);
    assert.match(app, /ui\.atualizarApp\.addEventListener\("click", \(\) => \{ void verificarAtualizacao\(\); \}\)/);
});

test("estado financeiro não é salvo automaticamente após leitura inválida", async () => {
    const app = await read("app.js");
    const storage = await read("storage.js");
    assert.match(app, /lerJsonResultado\(chave, \{ protegerInvalido: true \}\)/);
    assert.match(app, /resultado\.estado === "valido"[\s\S]*?validarBackup\(resultado\.valor, \{ permitirTextoNumerico: true \}\)/);
    assert.match(app, /if \(recuperacaoFinanceira\.protegido\) return/);
    assert.match(app, /recuperacaoFinanceira\.restaurar\(\{/);
    assert.match(storage, /dadosProtegidos\.has\(chave\) && !substituirProtegido/);
});

test("mapa de integridade do Service Worker publicado confere com os arquivos do release", async () => {
    // Regressão 1.1.44: o mapa foi calculado antes de um ajuste final em três
    // arquivos; o install do worker novo falhava na validação de hash e o
    // PWA/navegador ficava preso na versão antiga.
    const sw = await read("published-site/sw.js");
    const mapa = sw.match(/const INTEGRIDADE_RELEASE = (\{[^\n]+\});/);
    assert.ok(mapa, "mapa INTEGRIDADE_RELEASE ausente no sw.js publicado");
    const integridade = JSON.parse(mapa[1]);
    for (const [arquivo, esperado] of Object.entries(integridade)) {
        const caminho = "published-site/" + (arquivo === "./" ? "index.html" : arquivo.slice(2));
        const conteudo = await readFile(new URL(caminho, root));
        assert.equal(conteudo.length, esperado.bytes, `${arquivo}: tamanho diverge do mapa de integridade`);
        assert.equal(
            createHash("sha256").update(conteudo).digest("hex"),
            esperado.sha256,
            `${arquivo}: hash diverge do mapa de integridade`
        );
    }
});
