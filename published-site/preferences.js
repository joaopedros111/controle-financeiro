const PADRAO = {
    posicao: "centro", transparencia: 20, tamanhoBotao: 60, x: null, y: null,
    densidade: 0, mostrarResumo: true, telaInicial: "resumo",
    mostrarPlanejamento: true, mostrarDespesas: true, mostrarEntradas: true,
    ultimaTelaUtilizada: null,
    referenciaMes: "atual", ultimoPeriodo: null, ocultarAoIniciar: false,
    idioma: "pt-BR", moeda: "BRL",
    escopoCsv: "mes", ultimaOperacao: "Nenhum backup ou restauração registrado nesta instalação.",
    ultimaVerificacao: "Não registrada.", resultadoVerificacao: "Não verificada.",
    versaoPublicada: "Não verificada."
};

const DENSIDADES_ANTIGAS = {
    "muito-compacta": 0,
    compacta: 25,
    padrao: 50,
    confortavel: 75,
    "muito-confortavel": 100
};

const ESCALA_ESPACAMENTOS_DENSIDADE = {
    "--densidade-container-gap": [4, 12],
    "--densidade-bloco-vertical": [8, 28],
    "--densidade-bloco-horizontal": [8, 24],
    "--densidade-cabecalho-gap": [4, 12],
    "--densidade-cabecalho-margem": [6, 14],
    "--densidade-lista-gap": [4, 12],
    "--densidade-lancamento-vertical": [4, 20],
    "--densidade-lancamento-gap": [4, 10],
    "--densidade-lancamento-gap-mobile": [4, 7],
    "--densidade-itens-despesa-horizontal": [4, 12],
    "--densidade-opcoes-topo-margem": [8, 20],
    "--densidade-opcoes-secao-gap": [4, 16],
    "--densidade-opcoes-grupo-margem": [12, 28],
    "--densidade-opcoes-grupo-padding": [12, 24],
    "--densidade-opcoes-linha-padding": [7, 12],
    "--densidade-opcoes-linha-gap": [6, 12],
    "--densidade-opcoes-linha-padding-mobile": [6, 10],
    "--densidade-opcoes-linha-gap-mobile": [6, 8],
    "--densidade-opcoes-controle-gap": [4, 8]
};

export function calcularEspacamentosDensidade(densidade) {
    const valor = Number.isFinite(densidade) ? Math.max(0, Math.min(100, densidade)) : PADRAO.densidade;
    return Object.fromEntries(Object.entries(ESCALA_ESPACAMENTOS_DENSIDADE).map(([variavel, [minimo, maximo]]) => [
        variavel,
        `${Number((minimo + (maximo - minimo) * valor / 100).toFixed(2))}px`
    ]));
}

export function normalizarPreferenciasMenu(salvas) {
    const preferencias = { ...PADRAO, ...(salvas && typeof salvas === "object" && !Array.isArray(salvas) ? salvas : {}) };
    Object.assign(preferencias, {posicao:"centro", transparencia:20, tamanhoBotao:60, densidade:0, x:null, y:null});
    if (preferencias.telaInicial === "receitas" || preferencias.telaInicial === "despesas") {
        preferencias.telaInicial = "lancamentos";
    }
    // A seção de gráficos saiu da tela inicial: preferências antigas caem no resumo.
    if (preferencias.telaInicial === "graficos") preferencias.telaInicial = "resumo";
    if (preferencias.ultimaTelaUtilizada === "graficos") preferencias.ultimaTelaUtilizada = "resumo";
    delete preferencias.mostrarGraficos;
    if (!["resumo", "lancamentos", "ultimo"].includes(preferencias.telaInicial)) preferencias.telaInicial = PADRAO.telaInicial;
    if (!["resumo", "lancamentos"].includes(preferencias.ultimaTelaUtilizada)) {
        preferencias.ultimaTelaUtilizada = null;
    }
    if (!["atual", "ultimo"].includes(preferencias.referenciaMes)) preferencias.referenciaMes = PADRAO.referenciaMes;
    if (!["mes", "todos"].includes(preferencias.escopoCsv)) preferencias.escopoCsv = PADRAO.escopoCsv;
    if (!["pt-BR", "en", "es", "fr", "de", "ja"].includes(preferencias.idioma)) preferencias.idioma = PADRAO.idioma;
    if (!["BRL", "USD", "EUR", "JPY"].includes(preferencias.moeda)) preferencias.moeda = PADRAO.moeda;
    preferencias.mostrarResumo = preferencias.mostrarResumo !== false;
    preferencias.mostrarPlanejamento = preferencias.mostrarPlanejamento !== false;
    preferencias.mostrarDespesas = preferencias.mostrarDespesas !== false;
    preferencias.mostrarEntradas = preferencias.mostrarEntradas !== false;
    preferencias.ocultarAoIniciar = preferencias.ocultarAoIniciar === true;
    for (const chave of ["ultimaVerificacao", "resultadoVerificacao", "versaoPublicada"]) {
        if (typeof preferencias[chave] !== "string") preferencias[chave] = PADRAO[chave];
    }
    preferencias.x = Number.isFinite(preferencias.x) ? preferencias.x : null;
    preferencias.y = Number.isFinite(preferencias.y) ? preferencias.y : null;
    if (preferencias.referenciaMes !== "ultimo" || !/^\d{4}-(0[1-9]|1[0-2])$/.test(preferencias.ultimoPeriodo || "")) {
        preferencias.ultimoPeriodo = null;
    } else {
        const ano = Number(preferencias.ultimoPeriodo.slice(0, 4));
        if (ano < 2000 || ano > 2100) preferencias.ultimoPeriodo = null;
    }
    return preferencias;
}

export function resolverTelaInicial(preferencias) {
    if (preferencias.telaInicial !== "ultimo") return preferencias.telaInicial;
    return preferencias.ultimaTelaUtilizada || PADRAO.telaInicial;
}

export function apresentarValorFinanceiro(valor, ocultos, formatar) {
    return ocultos ? "••••" : formatar(valor);
}
