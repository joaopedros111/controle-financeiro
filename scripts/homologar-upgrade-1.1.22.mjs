import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { chromium } from '@playwright/test';

const raiz = process.cwd();
const candidato = path.join(raiz, 'published-site');
const temporario = fs.mkdtempSync(
    path.join(os.tmpdir(), 'cf-upgrade-1121-1122-')
);
const anterior = path.join(temporario, 'anterior');
const evidencias = path.join(temporario, 'evidencias');

fs.mkdirSync(anterior);
fs.mkdirSync(evidencias);

let servidor;
let navegador;
let contexto;
let pagina;
let versaoServida = '1.1.21';
let fase = 'preparacao';
const dialogos = [];
const errosPagina = [];

function exigir(condicao, mensagem) {
    if (!condicao) throw new Error(mensagem);
}

function log(mensagem) {
    console.log(`[${fase}] ${mensagem}`);
}

function sha256(arquivo) {
    return crypto.createHash('sha256')
        .update(fs.readFileSync(arquivo))
        .digest('hex');
}

function listarArquivos(diretorio, prefixo = '') {
    const resultado = [];
    for (const item of fs.readdirSync(diretorio, { withFileTypes: true })) {
        const relativo = path.posix.join(prefixo, item.name);
        const absoluto = path.join(diretorio, item.name);
        if (item.isDirectory()) {
            resultado.push(...listarArquivos(absoluto, relativo));
        } else if (item.isFile()) {
            resultado.push(relativo);
        }
    }
    return resultado;
}

function extrairVersaoAnterior() {
    const arquivos = execFileSync(
        'git',
        ['ls-tree', '-r', '--name-only', 'origin/main', 'published-site'],
        { cwd: raiz, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 }
    ).trim().split(/\r?\n/).filter(Boolean);

    exigir(arquivos.length > 0, 'Nenhum arquivo encontrado em origin/main.');

    for (const nome of arquivos) {
        exigir(
            nome.startsWith('published-site/'),
            `Caminho inesperado: ${nome}`
        );
        const relativo = nome.slice('published-site/'.length);
        const destino = path.resolve(anterior, relativo);
        exigir(
            destino.startsWith(anterior + path.sep),
            `Caminho inseguro: ${nome}`
        );
        fs.mkdirSync(path.dirname(destino), { recursive: true });
        const conteudo = execFileSync(
            'git', ['show', `origin/main:${nome}`],
            { cwd: raiz, encoding: 'buffer', maxBuffer: 32 * 1024 * 1024 }
        );
        fs.writeFileSync(destino, conteudo);
    }

    const v = JSON.parse(
        fs.readFileSync(path.join(anterior, 'version.json'), 'utf8')
    ).version;

    exigir(v === '1.1.21', `origin/main nao e 1.1.21: ${v}`);

    const nova = JSON.parse(
        fs.readFileSync(path.join(candidato, 'version.json'), 'utf8')
    ).version;

    exigir(nova === '1.1.22', `Candidata inesperada: ${nova}`);

    const arquivosCandidatos = listarArquivos(candidato);
    const hashes = new Map(
        arquivosCandidatos.map(nome => [
            nome, sha256(path.join(candidato, nome))
        ])
    );

    return hashes;
}

const tipos = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.webp': 'image/webp',
    '.ico': 'image/x-icon',
    '.webmanifest': 'application/manifest+json',
    '.woff2': 'font/woff2'
};

function iniciarServidor() {
    return new Promise((resolve, reject) => {
        servidor = http.createServer((req, res) => {
            try {
                const base = versaoServida === '1.1.21'
                    ? anterior : candidato;
                const url = new URL(req.url, 'http://127.0.0.1');
                const relativo = decodeURIComponent(url.pathname)
                    .replace(/^\/+/, '') || 'index.html';
                const arquivo = path.resolve(base, relativo);

                if (
                    !arquivo.startsWith(base + path.sep) ||
                    !fs.existsSync(arquivo) ||
                    !fs.statSync(arquivo).isFile()
                ) {
                    res.writeHead(404);
                    res.end('Not found');
                    return;
                }

                res.writeHead(200, {
                    'Content-Type':
                        tipos[path.extname(arquivo)] ||
                        'application/octet-stream',
                    'Cache-Control': 'no-store',
                    'X-Content-Type-Options': 'nosniff',
                    'Service-Worker-Allowed': '/'
                });
                fs.createReadStream(arquivo).pipe(res);
            } catch (erro) {
                res.writeHead(500);
                res.end(String(erro.message));
            }
        });

        servidor.once('error', reject);
        servidor.listen(0, '127.0.0.1', () => {
            resolve(
                `http://127.0.0.1:${servidor.address().port}/`
            );
        });
    });
}

async function versaoControladora() {
    return pagina.evaluate(async () => {
        const worker = navigator.serviceWorker.controller;
        if (!worker) return null;

        return new Promise((resolve, reject) => {
            const canal = new MessageChannel();
            const timer = setTimeout(
                () => reject(new Error('Timeout consultando SW')),
                5000
            );

            canal.port1.onmessage = evento => {
                clearTimeout(timer);
                canal.port1.close();
                resolve(evento.data?.versao || null);
            };

            worker.postMessage(
                { tipo: 'OBTER_VERSAO' },
                [canal.port2]
            );
        });
    });
}

async function aguardarControlador(versao) {
    await pagina.waitForFunction(async esperado => {
        const worker = navigator.serviceWorker.controller;
        if (!worker) return false;

        try {
            return await new Promise(resolve => {
                const canal = new MessageChannel();
                const timer = setTimeout(() => resolve(false), 1500);

                canal.port1.onmessage = evento => {
                    clearTimeout(timer);
                    canal.port1.close();
                    resolve(evento.data?.versao === esperado);
                };

                worker.postMessage(
                    { tipo: 'OBTER_VERSAO' },
                    [canal.port2]
                );
            });
        } catch {
            return false;
        }
    }, versao, { timeout: 30000 });
}

async function snapshot() {
    return pagina.evaluate(async () => {
        const banco = await new Promise((resolve, reject) => {
            const req = indexedDB.open('controleFinanceiro:integridade:v1');
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        });

        try {
            if (!banco.objectStoreNames.contains('documents')) {
                throw new Error('Object store documents ausente');
            }

            const dados = await new Promise((resolve, reject) => {
                const tx = banco.transaction('documents', 'readonly');
                const store = tx.objectStore('documents');
                const estado = store.get('estado:local');
                const fila = store.get('fila:local');

                tx.oncomplete = () => resolve({
                    estado: estado.result,
                    fila: fila.result
                });
                tx.onerror = () => reject(tx.error);
                tx.onabort = () => reject(tx.error);
            });

            return JSON.parse(JSON.stringify(dados));
        } finally {
            banco.close();
        }
    });
}

function registros(dados) {
    const meses = dados?.estado?.dados?.meses || {};
    const resultado = [];

    for (const [mes, valores] of Object.entries(meses)) {
        for (const tipo of ['receitas', 'despesas']) {
            for (const item of valores[tipo] || []) {
                resultado.push({
                    mes,
                    tipo,
                    id: item.id,
                    nome: item.nome,
                    valor: item.valor
                });
            }
        }
    }

    return resultado;
}

function conferirRegistros(dados) {
    exigir(dados?.estado?.dados, 'Estado local ausente no IndexedDB');
    exigir(dados?.fila, 'Fila local ausente no IndexedDB');

    const lista = registros(dados);

    for (const nome of [
        'TESTE UPGRADE RECEITA 1122',
        'TESTE UPGRADE DESPESA 1122'
    ]) {
        const encontrados = lista.filter(item => item.nome === nome);
        exigir(
            encontrados.length === 1,
            `Esperado exatamente um registro "${nome}", encontrados: ${encontrados.length}`
        );
        exigir(
            encontrados[0].id,
            `Registro sem identificador: ${nome}`
        );
    }

    return lista;
}

async function cadastrar() {
    await pagina.locator('#nav-adicionar').click(); await pagina.locator('#adicionar-escolha-receita').click();
    await pagina.locator('#receita-nome')
        .fill('TESTE UPGRADE RECEITA 1122');
    await pagina.locator('#receita-valor').fill('1234.56');
    await pagina.locator('#form-receita button[type="submit"]').click();

    await pagina.locator('#nav-adicionar').click(); await pagina.locator('#adicionar-escolha-despesa').click();
    await pagina.locator('#despesa-nome')
        .fill('TESTE UPGRADE DESPESA 1122');
    await pagina.locator('#despesa-valor').fill('78.90');
    await pagina.locator('#despesa-tipo').selectOption('unica');
    await pagina.locator('#form-despesa button[type="submit"]').click();

    await pagina.waitForFunction(async () => {
        const db = await new Promise((resolve, reject) => {
            const req = indexedDB.open('controleFinanceiro:integridade:v1');
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        });

        try {
            const estado = await new Promise((resolve, reject) => {
                const tx = db.transaction('documents', 'readonly');
                const req = tx.objectStore('documents').get('estado:local');
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
            });

            const itens = Object.values(estado?.dados?.meses || {})
                .flatMap(m => [...(m.receitas || []), ...(m.despesas || [])]);

            return [
                'TESTE UPGRADE RECEITA 1122',
                'TESTE UPGRADE DESPESA 1122'
            ].every(nome => itens.filter(i => i.nome === nome).length === 1);
        } finally {
            db.close();
        }
    }, null, { timeout: 20000 });
}

function compararDados(antes, depois) {
    const a = conferirRegistros(antes);
    const b = conferirRegistros(depois);

    const normalizar = lista => lista
        .map(item => JSON.stringify(item))
        .sort();

    exigir(
        JSON.stringify(normalizar(a)) === JSON.stringify(normalizar(b)),
        'Os registros financeiros mudaram apos a atualizacao.'
    );

    const filaAnterior = structuredClone(antes.fila);
    const filaAtual = structuredClone(depois.fila);

    // A versao 1.1.22 pode inicializar este campo novo e vazio.
    // Nenhum conteudo existente pode ser removido ou alterado.
    if (
        !Object.hasOwn(filaAnterior, 'ackJournalKeys') &&
        Array.isArray(filaAtual.ackJournalKeys) &&
        filaAtual.ackJournalKeys.length === 0
    ) {
        delete filaAtual.ackJournalKeys;
    }

    const normalizarObjeto = valor => {
        if (Array.isArray(valor)) {
            return valor.map(normalizarObjeto);
        }
        if (valor && typeof valor === 'object') {
            return Object.fromEntries(
                Object.entries(valor)
                    .sort(([a], [b]) => a.localeCompare(b))
                    .map(([chave, item]) => [
                        chave,
                        normalizarObjeto(item)
                    ])
            );
        }
        return valor;
    };

    exigir(
        JSON.stringify(normalizarObjeto(filaAnterior)) ===
        JSON.stringify(normalizarObjeto(filaAtual)),
        'A fila IndexedDB apresentou alteracoes nao permitidas.'
    );
}

async function executar() {
    fase = 'preparacao';
    const hashes = extrairVersaoAnterior();
    log('Versoes 1.1.21 e 1.1.22 verificadas.');

    const base = await iniciarServidor();
    const url = `${base}?indexeddb_homologacao=1`;

    navegador = await chromium.launch({ headless: true });
    contexto = await navegador.newContext({
        serviceWorkers: 'allow',
        acceptDownloads: false
    });

    await contexto.route('**/*', rota => {
        const endereco = new URL(rota.request().url());

        if (
            endereco.hostname === '127.0.0.1' &&
            endereco.port === new URL(base).port
        ) {
            return rota.continue();
        }

        return rota.abort('blockedbyclient');
    });

    pagina = await contexto.newPage();

    pagina.on('pageerror', erro => {
        errosPagina.push(erro.message);
    });

    pagina.on('dialog', async dialogo => {
        dialogos.push({
            tipo: dialogo.type(),
            mensagem: dialogo.message()
        });

        if (
            dialogo.type() === 'confirm' &&
            dialogo.message().includes('Uma nova versão')
        ) {
            await dialogo.accept();
        } else {
            await dialogo.dismiss();
        }
    });

    fase = 'instalacao-1.1.21';
    await pagina.goto(url, { waitUntil: 'load' });
    await pagina.evaluate(() => navigator.serviceWorker.ready);
    await pagina.reload({ waitUntil: 'load' });
    await aguardarControlador('1.1.21');
    log('Service Worker 1.1.21 controla a pagina.');

    fase = 'dados-sinteticos';
    await cadastrar();

    const antes = await snapshot();
    conferirRegistros(antes);
    log('Receita e despesa gravadas no IndexedDB.');

    fase = 'atualizacao';
    versaoServida = '1.1.22';

    await pagina.locator('[data-nav="ajustes"]').click();
    await pagina.locator('#atualizar-app').click();

    await pagina.waitForFunction(() => {
        const texto = document.querySelector('#status-atualizacao')
            ?.textContent || '';
        return (
            texto.includes('1.1.22') ||
            texto.includes('atualizad') ||
            texto.includes('Atualizad')
        );
    }, null, { timeout: 75000 });

    await aguardarControlador('1.1.22');

    await pagina.waitForFunction(() => {
        return document.querySelector('meta[name="app-version"]')
            ?.content === '1.1.22';
    }, null, { timeout: 30000 });

    exigir(
        dialogos.some(d =>
            d.tipo === 'confirm' &&
            d.mensagem.includes('1.1.22')
        ),
        'A confirmacao de atualizacao nao foi observada.'
    );

    const depois = await snapshot();
    compararDados(antes, depois);
    log('Service Worker 1.1.22 ativo; dados preservados.');

    fase = 'offline';
    await contexto.setOffline(true);
    await pagina.reload({ waitUntil: 'load' });

    await aguardarControlador('1.1.22');

    const offline = await snapshot();
    compararDados(antes, offline);
    log('Aplicativo recarregado offline; dados preservados.');

    fase = 'integridade-final';

    for (const [nome, esperado] of hashes) {
        const atual = sha256(path.join(candidato, nome));
        exigir(
            atual === esperado,
            `Arquivo de release alterado durante o teste: ${nome}`
        );
    }

    log('Arquivos da release permanecem inalterados.');

    const relatorio = {
        resultado: 'APROVADO',
        origem: '1.1.21',
        destino: '1.1.22',
        registros: registros(offline),
        confirmacoes: dialogos,
        errosPagina,
        firebase: 'desativado pelo modo de homologacao',
        publicacao: 'nao realizada'
    };

    console.log('\n=== HOMOLOGACAO APROVADA ===');
    console.log(JSON.stringify(relatorio, null, 2));
}

try {
    await executar();
} catch (erro) {
    console.error('\n=== HOMOLOGACAO NAO APROVADA ===');
    console.error(`Fase: ${fase}`);
    console.error(erro.stack || erro.message);

    if (pagina) {
        try {
            await pagina.screenshot({
                path: path.join(evidencias, 'falha.png'),
                fullPage: true,
                timeout: 5000
            });
        } catch {}
    }

    console.error(`Evidencias temporarias: ${evidencias}`);
    process.exitCode = 1;
} finally {
    try { await contexto?.close(); } catch {}
    try { await navegador?.close(); } catch {}
    if (servidor) {
        await new Promise(resolve => servidor.close(resolve));
    }

    if (!process.exitCode) {
        fs.rmSync(temporario, { recursive: true, force: true });
    }
}