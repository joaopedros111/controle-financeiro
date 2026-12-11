(() => {
    "use strict";

    const main = document.querySelector("main.container");
    const periodo = document.querySelector("nav.periodo");
    const anterior = document.getElementById("mes-anterior");
    const proximo = document.getElementById("mes-proximo");

    if (!main || !periodo || !anterior || !proximo) {
        console.warn("[Deslizamento] Controles de período não encontrados.");
        return;
    }

    const secaoAparencia = document.getElementById("titulo-aparencia")?.closest(".ajustes-secao");
    const linhaTema = document.getElementById("alternar-tema")?.closest(".ajuste-linha");
    if (!secaoAparencia) return;
    try { localStorage.removeItem("controleFinanceiro:cubo3d-preview"); } catch {}
    /* Preferências visuais locais: sem conexão com a conta ou registros financeiros. */
    const CHAVE_ANIMACOES = "controleFinanceiro:animacoes-interface-v1";
    const TIPOS_ANIMACAO = [
        ["barras", "Barras dos gráficos"],
        ["contadores", "Contadores do resumo"],
        ["mes", "Deslizamento entre meses"],
        ["botoes", "Efeito de toque nos botões"],
        ["lancamentos", "Entrada de novos lançamentos"],
        ["cartoes3d", "Profundidade 3D dos cartões"],
        ["skeleton", "Esqueleto de carregamento"]
    ];

    function lerAnimacoes() {
        let salvas = {};
        try {
            const valor = JSON.parse(localStorage.getItem(CHAVE_ANIMACOES) || "{}");
            if (valor && typeof valor === "object" && !Array.isArray(valor)) salvas = valor;
        } catch {}
        return Object.fromEntries(TIPOS_ANIMACAO.map(([id]) => [id, salvas[id] !== false]));
    }

    let animacoesAtuais = lerAnimacoes();
    const aplicarPreferencias = () => {
        for (const [id] of TIPOS_ANIMACAO) {
            document.documentElement.toggleAttribute("data-animacao-" + id + "-desativada",
                animacoesAtuais[id] === false);
        }
    };
    aplicarPreferencias();

    const painelAnimacoes = document.createElement("div");
    painelAnimacoes.className = "animacoes-interface-painel";
    const tituloGrupoAnimacoes = document.createElement("h3");
    tituloGrupoAnimacoes.className = "ajustes-grupo-titulo";
    tituloGrupoAnimacoes.textContent = "Anima\u00e7\u00f5es";
    painelAnimacoes.append(tituloGrupoAnimacoes);

    const botaoAnimacoes = document.createElement("button");
    botaoAnimacoes.id = "abrir-configuracoes-animacoes";
    botaoAnimacoes.type = "button";
    botaoAnimacoes.className = "btn btn-secundario abrir-animacoes-interface";
    botaoAnimacoes.textContent = "Configurar animações";
    botaoAnimacoes.setAttribute("aria-controls", "painel-configuracoes-animacoes");
    botaoAnimacoes.setAttribute("aria-expanded", "false");

    const grupoAnimacoes = document.createElement("fieldset");
    grupoAnimacoes.id = "painel-configuracoes-animacoes";
    grupoAnimacoes.className = "animacoes-interface-opcoes";
    grupoAnimacoes.hidden = true;
    botaoAnimacoes.addEventListener("click", () => {
        const expandir = grupoAnimacoes.hidden;
        grupoAnimacoes.hidden = !expandir;
        botaoAnimacoes.setAttribute("aria-expanded", String(expandir));
        botaoAnimacoes.textContent = expandir ? "Ocultar animações" : "Configurar animações";
    });
    const tituloAnimacoes = document.createElement("legend");
    tituloAnimacoes.textContent = "Animações da interface";
    grupoAnimacoes.append(tituloAnimacoes);
    for (const [id, descricao] of TIPOS_ANIMACAO) {
        if (id === "botoes") {
            const tituloEfeitos = document.createElement("h3");
            tituloEfeitos.className = "ajustes-grupo-titulo";
            tituloEfeitos.textContent = "Efeitos visuais";
            grupoAnimacoes.append(tituloEfeitos);
        }
        const linha = document.createElement("label");
        linha.className = "ajuste-linha ajuste-controle ajuste-alternancia animacao-interface-linha";
        const texto = document.createElement("span");
        texto.textContent = descricao;
        const campo = document.createElement("input");
        campo.type = "checkbox";
        campo.name = "animacao-" + id;
        campo.checked = animacoesAtuais[id];
        campo.addEventListener("change", () => {
            animacoesAtuais[id] = campo.checked;
            try {
                localStorage.setItem(CHAVE_ANIMACOES, JSON.stringify(animacoesAtuais));
            } catch {}
            aplicarPreferencias();
            window.dispatchEvent(new CustomEvent("controle-financeiro:animacoes-atualizadas",
                { detail: { ...animacoesAtuais } }));
        });
        linha.append(texto, campo);
        grupoAnimacoes.append(linha);
    }
    const avisoAnimacoes = document.createElement("p");
    avisoAnimacoes.className = "nota";
    avisoAnimacoes.textContent =
        "Ajustes apenas deste dispositivo. A preferência Reduzir Movimento tem prioridade.";
    grupoAnimacoes.append(avisoAnimacoes);
    painelAnimacoes.append(botaoAnimacoes, grupoAnimacoes);
    if (linhaTema && secaoAparencia.contains(linhaTema)) {
        linhaTema.insertAdjacentElement("afterend", painelAnimacoes);
    } else {
        secaoAparencia.prepend(painelAnimacoes);
    }

    window.addEventListener("storage", evento => {
        if (evento.key !== CHAVE_ANIMACOES) return;
        animacoesAtuais = lerAnimacoes();
        const campos = grupoAnimacoes.querySelectorAll('input[type="checkbox"]');
        campos.forEach(campo => {
            campo.checked = animacoesAtuais[campo.name.slice("animacao-".length)];
        });
        aplicarPreferencias();
    });

    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    let gesture = null, busy = false, internal = false, suppressUntil = 0, animation = null, revision = 0;
    const enabled = () => !motion.matches && animacoesAtuais.mes !== false;
    const blocked = () => !!document.querySelector("dialog[open]");
    const width = () => Math.max(1, main.getBoundingClientRect().width);
    const transform = x => { main.style.transform = "translateX(" + x + "px)"; };
    function reset() {
        revision++;
        gesture = null; busy = false;
        animation?.cancel(); animation = null;
        main.style.removeProperty("transform");
        main.classList.remove("month-sliding");
    }
    async function settle(x, commit, direction) {
        busy = true;
        const rev = ++revision;
        const animate = async (from, to, duration) => {
            if (!enabled() || typeof main.animate !== "function") return;
            animation = main.animate([{transform:"translateX("+from+"px)"},{transform:"translateX("+to+"px)"}],
                {duration, easing:"cubic-bezier(.22,1,.36,1)",fill:"forwards"});
            try { await animation.finished; } catch {}
            if (rev !== revision) return;
            transform(to); animation.cancel(); animation = null;
        };
        main.classList.add("month-sliding");
        try {
            await animate(x, commit ? -direction * width() : 0, 180);
            if (rev !== revision || !commit || blocked()) return;
            const dest = direction > 0 ? proximo : anterior;
            if (dest.disabled) return;
            internal = true;
            try { dest.click(); } finally { internal = false; }
            if (enabled()) {
                transform(direction * width());
                await animate(direction * width(), 0, 220);
            }
        } finally { if (rev === revision) reset(); }
    }
    document.addEventListener("click", e => {
        if (internal) return;
        if (e.detail > 0 && performance.now() < suppressUntil && main.contains(e.target)) {
            e.preventDefault(); e.stopImmediatePropagation(); return;
        }
        const target = e.target.closest?.("button");
        if (target !== anterior && target !== proximo) return;
        if (blocked() || !enabled()) return;
        e.preventDefault(); e.stopImmediatePropagation();
        if (!busy) void settle(0, true, target === proximo ? 1 : -1);
    }, true);
    function begin(kind,id,x,y,target) {
        if (busy || blocked() || gesture || target.closest?.("input,select,textarea,dialog,[contenteditable=true],#abrir-ajustes")) return;
        gesture = {kind,id,x,y,dx:0,started:false,lastX:x,time:performance.now(),velocity:0};
    }
    function move(x,y,e) {
        const g=gesture;if(!g)return;
        const dx=x-g.x,dy=y-g.y,now=performance.now(),dt=now-g.time;
        if(dt>0&&x!==g.lastX){g.velocity=(x-g.lastX)/dt;g.lastX=x;g.time=now;}
        if(!g.started){
            if(Math.abs(dy)>8&&Math.abs(dy)>Math.abs(dx)*1.3){gesture=null;return;}
            if(Math.abs(dx)<4||Math.abs(dx)<Math.abs(dy)*1.1)return;
            if(g.kind==="touch"&&!e.cancelable){gesture=null;return;}
            g.started=true;main.classList.add("month-sliding");
            if(g.kind==="pointer"){try{main.setPointerCapture(g.id);}catch{}}
        }
        if(e.cancelable)e.preventDefault();
        g.dx=Math.max(-width(),Math.min(width(),dx));
        if(enabled())transform(g.dx);
    }
    function finish(x,cancel=false) {
        const g=gesture;if(!g)return;gesture=null;
        if(!g.started)return;
        suppressUntil=performance.now()+450;
        const dx=x-g.x,dir=dx<0?1:-1;
        const velocity=performance.now()-g.time<100?g.velocity:0;
        const commit=!cancel&&(Math.abs(dx)>=width()*.15||(Math.abs(dx)>=20&&velocity*(-dir)>=.35));
        void settle(enabled()?g.dx:0,commit,dir);
    }
    const touch=(list,id)=>Array.from(list).find(t=>t.identifier===id);
    main.addEventListener("touchstart",e=>{
        if(e.touches.length!==1){if(gesture)finish(gesture.lastX,true);return;}
        if(gesture?.kind==="pointer"&&!gesture.started)gesture=null;
        const t=e.touches[0];begin("touch",t.identifier,t.clientX,t.clientY,e.target);
    },{passive:true});
    window.addEventListener("touchmove",e=>{
        if(gesture?.kind!=="touch")return;
        if(e.touches.length!==1){finish(gesture.lastX,true);return;}
        const t=touch(e.touches,gesture.id);if(t)move(t.clientX,t.clientY,e);
    },{passive:false,capture:true});
    window.addEventListener("touchend",e=>{if(gesture?.kind==="touch"){const t=touch(e.changedTouches,gesture.id);if(t)finish(t.clientX);}},true);
    window.addEventListener("touchcancel",()=>{if(gesture?.kind==="touch")finish(gesture.lastX,true);},true);
    main.addEventListener("pointerdown",e=>{if(e.pointerType!=="touch"&&e.button===0&&e.isPrimary!==false)begin("pointer",e.pointerId,e.clientX,e.clientY,e.target);});
    window.addEventListener("pointermove",e=>{if(gesture?.kind==="pointer"&&gesture.id===e.pointerId)move(e.clientX,e.clientY,e);},{passive:false});
    window.addEventListener("pointerup",e=>{if(gesture?.kind==="pointer"&&gesture.id===e.pointerId)finish(e.clientX);});
    window.addEventListener("pointercancel",e=>{if(gesture?.kind==="pointer"&&gesture.id===e.pointerId)finish(gesture.lastX,true);});
    window.addEventListener("blur",reset);
    document.addEventListener("visibilitychange",()=>{if(document.hidden)reset();});
})();
