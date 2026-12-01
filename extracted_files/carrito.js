// ============================================================
// CARRITO.JS — Carrito de compras compartido (catálogo, inicio y pedido).
// Guarda solo id + cantidad en el navegador del cliente; los precios siempre
// se leen de Firestore (VJCatalogo), así que nunca quedan precios viejos.
// Precios: el público siempre paga el precio de lista, sin importar cuántas piezas compre.
// Solo una cuenta autorizada (mayorista, medio mayorista, distribuidor o cambaceo, ver
// distribuidor.js) paga el precio especial de su nivel, sin importar la cantidad.
// Envío: si el envío por C.P. está activo (envio.js / admin-envios.html) se calcula con
// el peso total del carrito y el C.P. del cliente; si no, se suma el costo de envío
// fijo de cada producto.
// ============================================================
(function () {
    const KEY = 'vj_carrito_v1';
    const MAX_POR_LINEA = 9999;
    let memoria = [];

    const num = v => (v === undefined || v === null || v === '' || isNaN(Number(v))) ? undefined : Number(v);
    const dinero = n => '$' + Number(n || 0).toLocaleString('es-MX', { minimumFractionDigits: Number(n) % 1 ? 2 : 0, maximumFractionDigits: 2 });
    const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

    function leer() {
        try {
            const a = JSON.parse(localStorage.getItem(KEY) || '[]');
            if (Array.isArray(a)) return a.filter(x => x && x.id && Number(x.cantidad) > 0).map(x => ({ id: String(x.id), cantidad: Math.min(MAX_POR_LINEA, Math.floor(Number(x.cantidad))) }));
        } catch (e) { return memoria.slice(); }
        return [];
    }
    function guardar(items) {
        memoria = items.slice();
        try { localStorage.setItem(KEY, JSON.stringify(items)); } catch (e) { /* sin almacenamiento: queda en memoria */ }
        window.dispatchEvent(new Event('vj-carrito'));
    }

    const items = () => leer();
    const cantidadTotal = () => leer().reduce((s, x) => s + x.cantidad, 0);

    function agregar(id, cantidad) {
        const a = leer();
        const l = a.find(x => x.id === id);
        if (l) l.cantidad = Math.min(MAX_POR_LINEA, l.cantidad + (cantidad || 1));
        else a.push({ id, cantidad: Math.min(MAX_POR_LINEA, cantidad || 1) });
        guardar(a);
    }
    function setCantidad(id, cantidad) {
        let a = leer();
        const c = Math.floor(Number(cantidad));
        if (!c || c < 1) a = a.filter(x => x.id !== id);
        else { const l = a.find(x => x.id === id); if (l) l.cantidad = Math.min(MAX_POR_LINEA, c); }
        guardar(a);
    }
    const quitar = id => setCantidad(id, 0);
    const vaciar = () => guardar([]);

    // Calcula líneas, nivel de precio aplicado, envío y total con los datos actuales de Firestore.
    async function calcular() {
        const { productos, niveles } = await VJCatalogo.cargar();
        const cfgEnvio = window.VJEnvio ? await VJEnvio.cargar() : null;
        const dist = window.VJDistribuidor;
        if (dist) { try { await dist.listo; } catch (e) { /* sigue como público */ } }
        const esDist = !!(dist && dist.activo);
        const guardados = leer();
        const lineas = [];
        const noDisponibles = [];
        guardados.forEach(g => {
            const p = productos.find(x => x.id === g.id);
            if (!p || p.disponible === false) { noDisponibles.push(g.id); return; }
            lineas.push({ p, id: p.id, nombre: p.nombre, imagen: p.imagen, cantidad: g.cantidad, esCaja: p.tipo === 'caja', lista: VJCatalogo.precioFinal(p), costoEnvio: Number(p.costoEnvio || 0) });
        });
        if (noDisponibles.length) guardar(guardados.filter(g => !noDisponibles.includes(g.id)));

        const piezas = lineas.filter(l => !l.esCaja).reduce((s, l) => s + l.cantidad, 0);
        // Sin descuento por cantidad: solo una cuenta autorizada tiene precio especial
        const nivel = esDist ? { clave: dist.nivel, etiqueta: dist.etiqueta, minimo: 0 } : null;

        lineas.forEach(l => {
            let unit = l.lista;
            if (nivel && !l.esCaja) {
                const v = num(dist.precios[l.id]);
                if (v && v > 0) unit = Math.min(v, l.lista);
            }
            l.precioUnitario = unit;
            l.subtotal = unit * l.cantidad;
        });
        const subtotal = lineas.reduce((s, l) => s + l.subtotal, 0);
        // Compra mínima por pedido del nivel de la cuenta (se edita en admin-precios.html → Niveles especiales)
        const minimoCompra = esDist ? Number((niveles && niveles[dist.nivel] && niveles[dist.nivel].minimoCompra) || 0) : 0;
        const faltaMinimo = minimoCompra > subtotal ? minimoCompra - subtotal : 0;
        let envio, envioInfo = null, pesoTotal = 0;
        if (cfgEnvio) {
            pesoTotal = Math.round(lineas.reduce((s, l) => s + VJEnvio.pesoDe(l.p, l.cantidad, cfgEnvio), 0) * 1000) / 1000;
            envioInfo = VJEnvio.calcular(cfgEnvio, VJEnvio.cpGuardado(), pesoTotal);
            envio = envioInfo.monto || 0;
        } else {
            envio = lineas.reduce((s, l) => s + l.costoEnvio, 0);
        }
        return { lineas, piezas, nivel, distribuidor: esDist ? { correo: dist.correo, nombre: dist.nombre, nivel: dist.nivel, etiqueta: dist.etiqueta } : null, siguiente: null, faltan: 0, minimoCompra, faltaMinimo, subtotal, envio, envioInfo, pesoTotal, total: subtotal + envio, noDisponibles };
    }

    // ---------------- Interfaz (botón flotante + panel) ----------------
    const css = `
    #vjc-btn{position:fixed;right:18px;bottom:18px;z-index:9998;width:58px;height:58px;border-radius:50%;background:#154212;color:#fff;border:0;box-shadow:0 6px 20px rgba(0,0,0,.28);cursor:pointer;display:none;align-items:center;justify-content:center}
    #vjc-btn.on{display:flex}
    #vjc-btn .material-symbols-outlined{font-size:28px}
    #vjc-badge{position:absolute;top:-4px;right:-4px;min-width:22px;height:22px;padding:0 5px;border-radius:11px;background:#E85D04;color:#fff;font:700 12px/22px system-ui,sans-serif;text-align:center}
    #vjc-fondo{position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:9998;display:none}
    #vjc-panel{position:fixed;top:0;right:0;height:100%;width:min(420px,100%);background:#fff;z-index:9999;box-shadow:-8px 0 30px rgba(0,0,0,.2);display:none;flex-direction:column;font-family:'Plus Jakarta Sans',system-ui,sans-serif;color:#1f2937}
    #vjc-panel.on,#vjc-fondo.on{display:flex}
    #vjc-fondo.on{display:block}
    .vjc-cab{display:flex;align-items:center;justify-content:space-between;padding:16px 18px;border-bottom:1px solid #e5e7eb}
    .vjc-cab h2{font-size:18px;font-weight:800;color:#154212;margin:0}
    .vjc-x{background:none;border:0;cursor:pointer;font-size:26px;line-height:1;color:#6b7280}
    .vjc-cuerpo{flex:1;overflow-y:auto;padding:14px 18px}
    .vjc-l{display:flex;gap:12px;padding:12px 0;border-bottom:1px solid #f3f4f6}
    .vjc-l img{width:64px;height:64px;object-fit:contain;border:1px solid #e5e7eb;border-radius:10px;background:#fff;flex:none}
    .vjc-l .n{font-weight:700;font-size:14px;line-height:1.25}
    .vjc-l .u{font-size:12px;color:#6b7280;margin-top:2px}
    .vjc-q{display:inline-flex;align-items:center;border:1px solid #d1d5db;border-radius:999px;margin-top:6px}
    .vjc-q button{background:none;border:0;width:30px;height:30px;font-size:18px;cursor:pointer;color:#154212;font-weight:700}
    .vjc-q input{width:4ch;min-width:4ch;max-width:9ch;text-align:center;font-weight:700;font-size:14px;border:0;background:transparent;padding:0;margin:0;color:#111827;-moz-appearance:textfield;appearance:textfield;outline:none}
    .vjc-q input:focus{background:#f0fdf4;border-radius:6px}
    .vjc-s{margin-left:auto;text-align:right;font-weight:800;font-size:14px;white-space:nowrap}
    .vjc-del{background:none;border:0;color:#9ca3af;font-size:12px;cursor:pointer;margin-top:6px;padding:0;text-decoration:underline}
    .vjc-aviso{background:#ecfdf5;color:#065f46;border-radius:10px;padding:10px 12px;font-size:13px;margin-bottom:10px}
    .vjc-aviso.hint{background:#fff7ed;color:#9a3412}
    .vjc-pie{border-top:1px solid #e5e7eb;padding:16px 18px}
    .vjc-r{display:flex;justify-content:space-between;font-size:14px;color:#4b5563;margin-bottom:6px}
    .vjc-r.t{font-size:18px;font-weight:800;color:#154212;margin:10px 0 12px}
    .vjc-ir{display:block;text-align:center;background:#154212;color:#fff;text-decoration:none;font-weight:800;padding:14px;border-radius:12px}
    .vjc-cp input{width:100%;box-sizing:border-box;border:1px solid #d1d5db;border-radius:10px;padding:9px 12px;font-size:14px;margin:2px 0 4px}
    .vjc-cp small{display:block;font-size:12px;color:#6b7280;margin-bottom:10px}
    .vjc-vac{text-align:center;color:#6b7280;padding:40px 10px;font-size:14px}
    #vjc-toast{position:fixed;left:50%;bottom:90px;transform:translateX(-50%);background:#111827;color:#fff;padding:10px 18px;border-radius:999px;font:600 13px system-ui,sans-serif;z-index:10000;opacity:0;pointer-events:none;transition:opacity .25s}
    #vjc-toast.on{opacity:1}`;

    let btn, fondo, panel, cuerpo, pie, badge, toastEl;

    function montar() {
        if (document.getElementById('vjc-btn')) return;
        const st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);
        btn = document.createElement('button');
        btn.id = 'vjc-btn'; btn.type = 'button'; btn.setAttribute('aria-label', 'Abrir carrito');
        btn.innerHTML = '<span class="material-symbols-outlined">shopping_cart</span><span id="vjc-badge">0</span>';
        fondo = document.createElement('div'); fondo.id = 'vjc-fondo';
        panel = document.createElement('aside'); panel.id = 'vjc-panel'; panel.setAttribute('aria-label', 'Carrito');
        panel.innerHTML = '<div class="vjc-cab"><h2>Tu carrito</h2><button type="button" class="vjc-x" aria-label="Cerrar">×</button></div><div class="vjc-cuerpo"></div><div class="vjc-pie"></div>';
        toastEl = document.createElement('div'); toastEl.id = 'vjc-toast';
        document.body.append(btn, fondo, panel, toastEl);
        cuerpo = panel.querySelector('.vjc-cuerpo'); pie = panel.querySelector('.vjc-pie'); badge = btn.querySelector('#vjc-badge');

        btn.addEventListener('click', abrir);
        fondo.addEventListener('click', cerrar);
        panel.querySelector('.vjc-x').addEventListener('click', cerrar);
        document.addEventListener('keydown', e => { if (e.key === 'Escape') cerrar(); });
        cuerpo.addEventListener('click', e => {
            const m = e.target.closest('[data-mas],[data-menos],[data-quitar]');
            if (!m) return;
            const id = m.dataset.mas || m.dataset.menos || m.dataset.quitar;
            const l = leer().find(x => x.id === id);
            if (!l) return;
            if (m.dataset.mas) setCantidad(id, l.cantidad + 1);
            else if (m.dataset.menos) setCantidad(id, l.cantidad - 1);
            else quitar(id);
        });
        cuerpo.addEventListener('focusin', e => { if (e.target.matches('[data-cant]')) e.target.select(); });
        cuerpo.addEventListener('input', e => {
            if (!e.target.matches('[data-cant]')) return;
            e.target.value = e.target.value.replace(/\D/g, '').slice(0, 4);
            e.target.style.width = Math.max(4, e.target.value.length + 1) + 'ch';
        });
        cuerpo.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.matches('[data-cant]')) e.target.blur(); });
        cuerpo.addEventListener('change', e => {
            if (!e.target.matches('[data-cant]')) return;
            const n = Math.floor(Number(e.target.value));
            setCantidad(e.target.dataset.cant, n >= 1 ? n : 1);
            pintar();
        });
        pie.addEventListener('input', e => {
            if (e.target.id !== 'vjc-cp' || !window.VJEnvio) return;
            const v = VJEnvio.limpiaCP(e.target.value);
            e.target.value = v;
            if (v.length === 5) { VJEnvio.guardarCP(v); pintar(); }
        });
        window.addEventListener('vj-carrito', actualizar);
        window.addEventListener('vj-distribuidor', actualizar);
        window.addEventListener('storage', e => { if (e.key === KEY) actualizar(); });
        actualizar();
    }

    function avisar(t) {
        if (!toastEl) return;
        toastEl.textContent = t; toastEl.classList.add('on');
        clearTimeout(avisar._t); avisar._t = setTimeout(() => toastEl.classList.remove('on'), 1800);
    }

    function abrir() { if (!panel) return; panel.classList.add('on'); fondo.classList.add('on'); pintar(); }
    function cerrar() { if (!panel) return; panel.classList.remove('on'); fondo.classList.remove('on'); }

    function actualizar() {
        if (!btn) return;
        const n = cantidadTotal();
        badge.textContent = n;
        // En el catálogo y en la página de producto el botón siempre se ve; en otras páginas solo si hay algo en el carrito
        btn.classList.toggle('on', n > 0 || /product/i.test(location.pathname));
        if (panel.classList.contains('on')) pintar();
    }

    async function pintar() {
        if (!leer().length) {
            cuerpo.innerHTML = '<div class="vjc-vac">Tu carrito está vacío.<br>Agrega productos desde el catálogo.</div>';
            pie.innerHTML = '';
            return;
        }
        cuerpo.innerHTML = '<div class="vjc-vac">Calculando…</div>';
        let c;
        try { c = await calcular(); }
        catch (e) { cuerpo.innerHTML = '<div class="vjc-vac">No se pudieron cargar los precios. Revisa tu conexión e inténtalo de nuevo.</div>'; pie.innerHTML = ''; return; }
        if (!c.lineas.length) { cuerpo.innerHTML = '<div class="vjc-vac">Los productos de tu carrito ya no están disponibles.</div>'; pie.innerHTML = ''; return; }

        let aviso = '';
        if (c.distribuidor) aviso += `<div class="vjc-aviso">✓ Precio <b>${esc(c.distribuidor.etiqueta)}</b> aplicado.</div>`;
        if (c.faltaMinimo > 0) aviso += `<div class="vjc-aviso hint">Tu compra mínima como <b>${esc(c.distribuidor.etiqueta)}</b> es de <b>${dinero(c.minimoCompra)}</b> por pedido. Te faltan <b>${dinero(c.faltaMinimo)}</b> en productos.</div>`;

        cuerpo.innerHTML = aviso + c.lineas.map(l => `
            <div class="vjc-l">
                <img src="${esc(l.imagen)}" alt="" onerror="this.src='producto.webp'">
                <div>
                    <div class="n">${esc(l.nombre)}</div>
                    <div class="u">${dinero(l.precioUnitario)} c/u${l.precioUnitario < l.lista ? ` <s>${dinero(l.lista)}</s>` : ''}</div>
                    <div class="vjc-q"><button type="button" data-menos="${esc(l.id)}" aria-label="Quitar una">−</button><input type="text" inputmode="numeric" data-cant="${esc(l.id)}" value="${l.cantidad}" style="width:${Math.max(4, String(l.cantidad).length + 1)}ch" aria-label="Cantidad"><button type="button" data-mas="${esc(l.id)}" aria-label="Agregar una">+</button></div><br>
                    <button type="button" class="vjc-del" data-quitar="${esc(l.id)}">Quitar</button>
                </div>
                <div class="vjc-s">${dinero(l.subtotal)}</div>
            </div>`).join('');

        pie.innerHTML = `
            <div class="vjc-r"><span>Subtotal</span><span>${dinero(c.subtotal)}</span></div>
            ${c.envioInfo ? `<div class="vjc-cp"><input id="vjc-cp" type="text" inputmode="numeric" maxlength="5" placeholder="Tu código postal (5 dígitos)" value="${esc(VJEnvio.cpGuardado())}"><small>${esc(c.envioInfo.mensaje)}</small></div>` : ''}
            <div class="vjc-r"><span>Envío</span><span>${c.envioInfo && c.envioInfo.monto === null ? (c.envioInfo.tipo === 'consultar' ? 'Por confirmar' : 'Con tu C.P.') : (c.envio ? dinero(c.envio) : 'GRATIS')}</span></div>
            <div class="vjc-r t"><span>Total</span><span>${dinero(c.total)}</span></div>
            ${c.faltaMinimo > 0 ? `<div class="vjc-ir" style="background:#d1d5db;color:#6b7280;cursor:not-allowed">Faltan ${dinero(c.faltaMinimo)} para el mínimo</div>` : '<a class="vjc-ir" href="checkout.html?carrito=1">Finalizar pedido</a>'}` +
            ((window.VJDistribuidor && !c.distribuidor) ? '<p style="text-align:center;font-size:12px;margin:12px 0 0"><a href="#" data-distribuidor style="color:#154212;text-decoration:underline">¿Eres mayorista o distribuidor? Inicia sesión</a></p>' : '');
    }

    // Botones "Agregar al carrito": cualquier elemento con data-add="ID_PRODUCTO"
    document.addEventListener('click', e => {
        const b = e.target.closest('[data-add]');
        if (!b) return;
        e.preventDefault();
        agregar(b.dataset.add, 1);
        avisar('Agregado al carrito ✓');
    });

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', montar);
    else montar();

    window.VJCarrito = { items, cantidadTotal, agregar, setCantidad, quitar, vaciar, calcular, abrir, cerrar, dinero };
})();
