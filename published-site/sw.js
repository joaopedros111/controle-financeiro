const PREFIXO_CACHE = "controle-financeiro-pwa-cache-";
const CACHE = PREFIXO_CACHE + "v57";
const VERSAO_SERVICE_WORKER = "1.2.0";
const CACHE_ANTIGO = "controle-financeiro-v5";
// Admission limits, not eviction targets. Old windows need not cooperate.
const MAX_BYTES_RETIDOS = 64 * 1024 * 1024;
const MAX_BYTES_RELEASE = 16 * 1024 * 1024;
const RESERVA_META_RELEASE = 1024;
// Filled by the official build after all release files have been rendered.
const INTEGRIDADE_RELEASE = {"./":{"bytes":29793,"sha256":"8b06911bc3555e3b89c3d8d6e7e139579991f9161d1a3f90f44975aa39be94d4"},"./index.html":{"bytes":29793,"sha256":"8b06911bc3555e3b89c3d8d6e7e139579991f9161d1a3f90f44975aa39be94d4"},"./style.css":{"bytes":132614,"sha256":"5a37155a05ea0f66f64771c5c24859e0aa4506b94dd9a7f51c1c09a2f53c0c4c"},"./controls.css":{"bytes":13428,"sha256":"baab8b65e33e60cf6aa293304764dda35f895756c718b9a2303f053b992712ba"},"./cube3d-preview.css":{"bytes":1923,"sha256":"2066f07c15348d8ab3448abb1cdae5a7243bafd5edc1a8d2c3d8968bd277cd34"},"./cube3d-preview.js":{"bytes":6067,"sha256":"1a35840e85bc5b2b42f6f00fe5caff0c5aa7fd3675f8b09e9ec31b4ee508a1aa"},"./app.js":{"bytes":178366,"sha256":"d2294de211e310492fb211d6f1fa0ba4c974e41a8426811439d70db1aaedc785"},"./finance-core.js":{"bytes":25111,"sha256":"da09fa6cae1624d476265dbd8eca62bb9bf3db0d29347ab12caea1f75a887050"},"./preferences.js":{"bytes":4936,"sha256":"f5a4413d8086e317140c45ee279867443b7df1848adff8975dc6ce3c66c5422d"},"./localization.js":{"bytes":135385,"sha256":"05c820a8105393eef5a14fa633e13a1b07b3468ea3b4b07501adad513efa1c34"},"./storage.js":{"bytes":6456,"sha256":"036b1269190366435aa0f2cd1d1f31fd8d14eb739d987b841b3393c079ca5c26"},"./account-data-policy.js":{"bytes":16795,"sha256":"1d06aeed78668b864ca5bea67a4e54ca5b89d86cba1df336b546f93ebbad4191"},"./account-offline-access.js":{"bytes":3216,"sha256":"d5ca11b0dd13595b9d51033b5e874d057628811bd5745d1e72e28f51b7fa80b0"},"./account-local-migration.js":{"bytes":39249,"sha256":"aaaecaebd3945df547df85184cf68d009fbd6b94570c8cf89f8db0045f79be5b"},"./sync-core.js":{"bytes":26405,"sha256":"e213fe7855c29c3608d3b98f0d324a39289259b6ba038d6afda28e407f3c44ad"},"./automatic-sync-policy.js":{"bytes":13042,"sha256":"64fdd8dbf1802c167a00a88d49438e3cbfb68ae7ded8c3cbf6bda1ce63d6819d"},"./indexeddb-persistence.js":{"bytes":14979,"sha256":"90475082b2e3c525318b1e2db6dd6f2e66c6d72b95cb2532f278db8949f61ca5"},"./transactional-state.js":{"bytes":2156,"sha256":"326676abf9cccaab2ad67a6fb7c431fef5b1bb4745f3f0c2d058b8106051fd18"},"./financial-intents.js":{"bytes":4573,"sha256":"d3bbfebab0f33d46a013c7ca90bdb96cc2b8187e456b9c6bc64e29d9f3f30658"},"./financial-atomic-service.js":{"bytes":8660,"sha256":"eed3eb3a936cad47e7c2708c3b84567e71a38cea20192f1633e058dcd852cdfb"},"./firebase-config.js":{"bytes":600,"sha256":"544d1577d2ad3df95292cfc9274c8aafb1c56731a95a9471a3cb24d0ca66ceee"},"./firebase-sync.bundle.js":{"bytes":672739,"sha256":"27c93a92a56101cde4e5c3af498c5028d14fd44f08d190c5eac1363702036e72"},"./update-manager.js":{"bytes":13407,"sha256":"6665e3055131b3b3b0da194d6a269996be7e90053c268c30738e59cb9fba34ea"},"./update-persistence-barrier.js":{"bytes":9549,"sha256":"b93b31c66c9254b5998b119bdc1cf20bf6b989344913aa118995d689f40931f4"},"./version.json":{"bytes":58,"sha256":"53bfb8d73b463cf317dcc1f8d88526b2cdf065400e152b303da5a528f4f335d1"},"./manifest.json":{"bytes":939,"sha256":"39008ce040899267d7f086e8d6ac72257cc69e3f550e87acadace05bd3e42bbf"},"./icons/apple-touch-icon.png":{"bytes":48461,"sha256":"373706f45e37d4e92cebebd48cc5c570855faf688546d779db32e7ee8fe71a00"},"./icons/icon-192.png":{"bytes":44677,"sha256":"1ee78185f839c331748a5de2e95866c640787ce8f209d64e19c079b1c45e3040"},"./icons/icon-512.png":{"bytes":257661,"sha256":"9b966f88f94b211ccf0f660eeca3f07f552949e7bc83c091b8c15a7dd92f0e40"},"./icons/icon-maskable-192.png":{"bytes":50941,"sha256":"1585af24f3980642cccc5aca53b88808b413616cf886f91fc4b1a82a98c7dc42"},"./icons/icon-maskable-512.png":{"bytes":317487,"sha256":"6d14e151ebc692adf2de75240770a3b978b67fcdbec2a0533436d72058994218"},"./records-v2-sync.js":{"bytes":46729,"sha256":"f06ea766519e2549113aac9b4b7dcf3ad97cac1b4b2f80c02b2753f3a1c04d9c"}};
const ARQUIVOS = [
    "./",
    "./index.html",
    "./style.css",
    "./controls.css",
    "./cube3d-preview.css",
    "./cube3d-preview.js",
    "./app.js",
    "./finance-core.js",
    "./preferences.js",
    "./localization.js",
    "./storage.js",
    "./account-data-policy.js",
    "./account-offline-access.js",
    "./account-local-migration.js",
    "./sync-core.js",
    "./records-v2-sync.js",
    "./automatic-sync-policy.js",
    "./indexeddb-persistence.js",
    "./transactional-state.js",
    "./financial-intents.js",
    "./financial-atomic-service.js",
    "./firebase-config.js",
    "./firebase-sync.bundle.js",
    "./update-manager.js",
    "./update-persistence-barrier.js",
    "./version.json",
    "./manifest.json",
    "./icons/apple-touch-icon.png",
    "./icons/icon-192.png",
    "./icons/icon-512.png",
    "./icons/icon-maskable-192.png",
    "./icons/icon-maskable-512.png"
];

const urlEscopo = new URL(self.registration.scope);
function urlRelease(arquivo) {
    const url = new URL(arquivo, urlEscopo);
    if (!url.pathname.endsWith("/version.json")) url.searchParams.set("_release", VERSAO_SERVICE_WORKER);
    return url.href;
}
const urlsPrecache = new Set(ARQUIVOS.map(urlRelease));
const urlIndexRelease = urlRelease("./index.html");
const chaveEstadoRelease = new URL('./.__controle-financeiro-release-state-v1.json', urlEscopo).href;

const cacheDoApp = nome => nome.startsWith(PREFIXO_CACHE) || nome === CACHE_ANTIGO;
async function validarConteudo(resposta, esperado) {
    if (!resposta || !resposta.ok || resposta.type === 'opaque') throw new Error('Recurso de release indisponível.');
    const bytes = await resposta.clone().arrayBuffer();
    if (bytes.byteLength !== esperado.bytes) throw new Error('Tamanho incompatível com o release.');
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
    if (hash !== esperado.sha256) throw new Error('Conteúdo incompatível com o release.');
}
async function validarCache(cache, instalando = false) {
    const marcador = await cache.match(chaveEstadoRelease);
    if (marcador) {
        const estado = await marcador.json();
        if (estado.version !== VERSAO_SERVICE_WORKER || !(estado.status === 'ready' || instalando && estado.status === 'installing')) throw new Error('Cache de release ainda não disponível.');
    }
    const versao = await cache.match(new URL('./version.json', urlEscopo).href);
    if (!versao || (await versao.json()).version !== VERSAO_SERVICE_WORKER) throw new Error('Metadados incompatíveis com o release.');
    let bytes = 0;
    for (const arquivo of ARQUIVOS) {
        const resposta = await cache.match(urlRelease(arquivo));
        if (!resposta || !resposta.ok) throw new Error('Precache de release incompleto.');
        bytes += (await resposta.clone().arrayBuffer()).byteLength;
        if (INTEGRIDADE_RELEASE) await validarConteudo(resposta, INTEGRIDADE_RELEASE[arquivo]);
    }
    if (bytes + RESERVA_META_RELEASE > MAX_BYTES_RELEASE) throw new Error('Release excede o limite de armazenamento.');
}
const indisponivel = () => new Response('Release indisponível neste dispositivo. Nenhuma versão foi substituída.',
    { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });

self.addEventListener("install", (event) => {
    event.waitUntil((async () => {
        const existentes = (await caches.keys()).filter(cacheDoApp);
        // A reused cache name may still belong to a running worker. Never
        // overwrite it, including after a failed/retried installation.
        if (existentes.includes(CACHE)) {
            await validarCache(await caches.open(CACHE));
            await self.skipWaiting();
            return;
        }
        // Caches antigos do app serão apagados no activate: não contam na
        // admissão, senão um aparelho já acima do limite nunca instala o
        // worker que faria a limpeza e o PWA fica preso na versão antiga.
        // (Fisicamente coexistem durante o precache; se a cota real do
        // navegador estourar, a instalação falha como antes, sem piorar.)
        let total = 0;
        for (const nome of existentes.filter(nome => nome === CACHE)) {
            const cache = await caches.open(nome);
            for (const chave of await cache.keys()) {
                const resposta = await cache.match(chave);
                if (resposta) total += (await resposta.arrayBuffer()).byteLength;
            }
        }
        const previsto = INTEGRIDADE_RELEASE ? Object.values(INTEGRIDADE_RELEASE).reduce((sum, item) => sum + item.bytes, RESERVA_META_RELEASE) : MAX_BYTES_RELEASE;
        if (previsto > MAX_BYTES_RELEASE || total + previsto > MAX_BYTES_RETIDOS) throw new Error('Limite de armazenamento de releases.');
        let criado = false;
        try {
            const requisicoes = [...urlsPrecache].map((url) => new Request(url, { cache: "reload" }));
            // Verify before persisting: even an interrupted installation must
            // not expose incompatible bytes through another worker's lookup.
            const respostas = await Promise.all(requisicoes.map(async request => {
                const resposta = await fetch(request);
                const arquivo = ARQUIVOS.find(arquivo => urlRelease(arquivo) === request.url);
                if (!resposta.ok || resposta.type === 'opaque') throw new Error('Recurso de release indisponível.');
                if (INTEGRIDADE_RELEASE) await validarConteudo(resposta, INTEGRIDADE_RELEASE[arquivo]);
                return resposta;
            }));
            let tamanho = 0;
            for (const resposta of respostas) tamanho += (await resposta.clone().arrayBuffer()).byteLength;
            if (tamanho + RESERVA_META_RELEASE > MAX_BYTES_RELEASE || total + tamanho + RESERVA_META_RELEASE > MAX_BYTES_RETIDOS) throw new Error('Limite de armazenamento de releases.');
            // Downloads yield to other workers. A cache that appeared meanwhile
            // is not ours to overwrite or to clean up on failure.
            if ((await caches.keys()).includes(CACHE)) {
                await validarCache(await caches.open(CACHE));
                await self.skipWaiting();
                return;
            }
            const cache = await caches.open(CACHE);
            criado = true;
            await cache.put(chaveEstadoRelease, new Response(JSON.stringify({ status: 'installing', version: VERSAO_SERVICE_WORKER })));
            for (let i = 0; i < requisicoes.length; i++) await cache.put(requisicoes[i], respostas[i]);
            await validarCache(cache, true);
            await cache.put(chaveEstadoRelease, new Response(JSON.stringify({ status: 'ready', version: VERSAO_SERVICE_WORKER })));
            // Ativa já nesta abertura: sem skipWaiting o worker novo fica
            // "waiting" enquanto o PWA instalado mantiver um cliente vivo,
            // e a versão antiga continua servindo o app indefinidamente.
            await self.skipWaiting();
        } catch (cause) {
            // Only this new, unsuccessful candidate is eligible for cleanup.
            if (criado) await caches.delete(CACHE);
            throw cause;
        }
    })());
});

self.addEventListener("activate", (event) => {
    // Remove caches de releases anteriores (só Cache Storage; IndexedDB e
    // localStorage com os dados do usuário não são tocados). Sem esta
    // limpeza os caches retidos crescem a cada versão até a instalação do
    // worker novo falhar no limite de admissão (MAX_BYTES_RETIDOS) e o
    // PWA ficar preso na versão antiga.
    event.waitUntil((async () => {
        // Clientes controlados pelo worker antigo: a página aberta (PWA)
        // não tem o reload em controllerchange do código novo e os imports
        // preguiçosos _release antigos quebram com o cache antigo apagado.
        // Navega esses clientes para a versão nova. Na primeira instalação
        // não há cliente controlado, então nada recarrega.
        const antigos = await self.clients.matchAll({ type: 'window' }).catch(() => []);
        const chaves = await caches.keys();
        await Promise.all(chaves.filter((chave) => cacheDoApp(chave) && chave !== CACHE)
            .map((chave) => caches.delete(chave)));
        await self.clients.claim();
        await Promise.all(antigos.map((cliente) =>
            cliente.navigate(cliente.url).catch(() => null)));
    })());
});

self.addEventListener("message", (event) => {
    const resposta = event.ports?.[0];
    if (event.data?.tipo === "OBTER_VERSAO") {
        resposta?.postMessage({ tipo: "VERSAO_SERVICE_WORKER", versao: VERSAO_SERVICE_WORKER });
        return;
    }
    if (event.data?.tipo !== "ATIVAR_ATUALIZACAO") return;
    if (event.data.versao !== VERSAO_SERVICE_WORKER) {
        resposta?.postMessage({ tipo: "ATUALIZACAO_RECUSADA", versao: VERSAO_SERVICE_WORKER });
        return;
    }
    event.waitUntil(self.skipWaiting().then(() => {
        resposta?.postMessage({ tipo: "ATUALIZACAO_ACEITA", versao: VERSAO_SERVICE_WORKER });
    }).catch(() => {
        resposta?.postMessage({ tipo: "ATUALIZACAO_RECUSADA", versao: VERSAO_SERVICE_WORKER });
    }));
});

self.addEventListener("fetch", (event) => {
    const requisicao = event.request;
    if (requisicao.method !== "GET") return;

    const url = new URL(requisicao.url);
    if (url.origin !== urlEscopo.origin || !url.pathname.startsWith(urlEscopo.pathname)) return;

    event.respondWith((async () => {
        if (!url.searchParams.has('_release') && url.pathname === new URL("./version.json", urlEscopo).pathname
            && (url.searchParams.has("_verificacao") || requisicao.cache === "no-cache")) {
            return fetch(requisicao, { cache: "no-store" });
        }
        const nomes = (await caches.keys()).filter(cacheDoApp);
        const release = url.searchParams.get('_release');
        // A bare module URL carries no trustworthy identity for an old tab.
        // Official artifacts pin every application module to its release.
        if (!url.searchParams.has('_release') && /\.m?js$/.test(url.pathname)) return indisponivel();
        // A shortcut installed in an older PWA may retain an obsolete
        // index.html?_release=... start URL. Only top-level app navigations
        // are redirected to the active release; module URLs stay pinned.
        const navegacaoInicial = requisicao.mode === 'navigate' && (
            url.pathname === urlEscopo.pathname ||
            url.pathname === new URL('./index.html', urlEscopo).pathname
        );
        const chave = navegacaoInicial ? urlIndexRelease : requisicao;
        // Exact URL lookup only; never infer a release from a tab heartbeat.
        for (const nome of [CACHE, ...nomes.filter(nome => nome !== CACHE)]) {
            if (!nomes.includes(nome)) continue;
            const cache = await caches.open(nome), marcador = await cache.match(chaveEstadoRelease);
            if (marcador) {
                try { if ((await marcador.json()).status !== 'ready') continue; }
                catch { continue; }
            }
            const armazenada = await cache.match(chave);
            if (armazenada) return armazenada;
        }
        if (url.searchParams.has('_release')) {
            const arquivo = ARQUIVOS.find(arquivo => urlRelease(arquivo) === url.href);
            const esperado = release === VERSAO_SERVICE_WORKER && INTEGRIDADE_RELEASE?.[arquivo];
            if (!esperado) return indisponivel();
            try {
                const resposta = await fetch(requisicao, { cache: 'no-store' });
                await validarConteudo(resposta, esperado);
                return resposta;
            } catch { return indisponivel(); }
        }
        if (requisicao.mode === 'navigate') return indisponivel();

        try {
            const resposta = await fetch(requisicao);
            return resposta;
        } catch {
            return Response.error();
        }
    })());
});
