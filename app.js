(function () {
  'use strict';

  if (window.top !== window.self) {
    window.addEventListener('DOMContentLoaded', function () {
      document.body.textContent = 'Por seguridad, Presupuesto Amorcito no puede abrirse dentro de otra página.';
    });
    return;
  }

  var Calc = window.CalcEngine;
  var GAS_EXEC_URL = 'https://script.google.com/macros/s/AKfycbzexQ7u6MwJIszqigIE1Se_xcvLxNvdLPg-Wqxfgc00sixrZxZ8vT4VjuBnsUrTnWU8/exec';
  var STORAGE_PREFIX = 'presupuesto_amorcito_v1_';
  var KEY_PRODUCTS = STORAGE_PREFIX + 'products';
  var KEY_TOKEN = STORAGE_PREFIX + 'device_token';
  var KEY_SERVER_REV = STORAGE_PREFIX + 'server_rev';
  var KEY_LOCAL_ONLY = STORAGE_PREFIX + 'local_only';
  var MAX_INSUMOS_PER_PRODUCT = 120;
  var MAX_AUTH_FIELD_CHARS = 128;

  var UNITS = ['g', 'kg', 'ml', 'L', 'cm', 'm', 'u'];

  var state = {
    products: [],
    serverRev: 0,
    deviceToken: '',
    localOnly: false,
    syncStatus: 'idle', // 'ok' | 'busy' | 'offline' | 'auth' | 'idle'
    syncMessage: 'Listo',
    searchQuery: '',
    view: 'home', // 'home' | 'detail' | 'editor'
    detailProductId: null,
    editorMode: 'new', // 'new' | 'edit'
    editorReturnTo: 'home', // 'home' | 'detail'
    editingId: null,
    draft: null,
    initialDraftJson: '',
    pendingCascade: null,
    activeAcIndex: -1,
    syncTimer: null,
    syncInFlight: false,
    syncQueued: false,
    lastToastBackTime: 0
  };

  /* ========================================================================
     Persistencia Local Segura
     ======================================================================== */
  function readStorage(key, fallback) {
    try {
      var val = localStorage.getItem(key);
      return val !== null ? val : fallback;
    } catch (e) {
      return fallback;
    }
  }

  function writeStorage(key, value) {
    try {
      localStorage.setItem(key, value);
    } catch (e) {
      showToast('No se pudo guardar en el almacenamiento del celu.');
    }
  }

  function loadLocalState() {
    try {
      var raw = readStorage(KEY_PRODUCTS, '[]');
      var parsed = JSON.parse(raw);
      state.products = Array.isArray(parsed) ? parsed : [];
    } catch (e) {
      state.products = [];
    }
    state.deviceToken = readStorage(KEY_TOKEN, '');
    state.serverRev = parseInt(readStorage(KEY_SERVER_REV, '0'), 10) || 0;
    state.localOnly = readStorage(KEY_LOCAL_ONLY, '') === '1';
  }

  function saveLocalProducts() {
    writeStorage(KEY_PRODUCTS, JSON.stringify(state.products));
    writeStorage(KEY_SERVER_REV, String(state.serverRev));
  }

  function newUid() {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') {
      return window.crypto.randomUUID();
    }
    if (window.crypto && typeof window.crypto.getRandomValues === 'function') {
      var arr = new Uint32Array(4);
      window.crypto.getRandomValues(arr);
      return 'id_' + Array.from(arr).map(function (n) { return n.toString(16).padStart(8, '0'); }).join('');
    }
    throw new Error('Web Crypto API no disponible');
  }

  /* ========================================================================
     Gestor LIFO de Navegacion (Android TWA Hardware Back)
     ======================================================================== */
  var nav = {
    stack: [],
    suppressPop: 0,
    init: function () {
      history.replaceState({ root: true }, '');
      window.addEventListener('popstate', function () {
        if (nav.suppressPop > 0) {
          nav.suppressPop -= 1;
          return;
        }
        if (nav.stack.length > 0) {
          var top = nav.stack.pop();
          if (typeof top.onPop === 'function') top.onPop();
          return;
        }
        if (state.view === 'editor') {
          if (isDraftDirty()) {
            history.pushState({ layer: 'editor' }, '');
            nav.stack.push({ id: 'editor', onPop: function () { closeEditorFromBack(); } });
            openUnsavedModal();
          } else {
            showHomeScreen(true);
          }
          return;
        }
        var now = Date.now();
        if (now - state.lastToastBackTime < 2200) {
          return;
        }
        state.lastToastBackTime = now;
        history.pushState({ rootGuard: true }, '');
        showToast('Tocá Atrás de nuevo para salir');
      });
    },
    push: function (id, onPop) {
      nav.stack.push({ id: id, onPop: onPop });
      history.pushState({ layer: id }, '');
    },
    popTopViaUi: function () {
      if (nav.stack.length === 0) return;
      nav.stack.pop();
      nav.suppressPop += 1;
      history.back();
    },
    replaceTopId: function (newId, newOnPop) {
      if (nav.stack.length > 0) {
        nav.stack[nav.stack.length - 1] = { id: newId, onPop: newOnPop };
        history.replaceState({ layer: newId }, '');
      } else {
        nav.push(newId, newOnPop);
      }
    }
  };

  /* ========================================================================
     Comunicacion con Google Apps Script (text/plain sin preflight CORS)
     ======================================================================== */
  async function postGas(payload) {
    var ctrl = new AbortController();
    var timer = setTimeout(function () { ctrl.abort(); }, 22000);
    try {
      var res = await fetch(GAS_EXEC_URL, {
        method: 'POST',
        redirect: 'follow',
        credentials: 'omit',
        cache: 'no-store',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(payload),
        signal: ctrl.signal
      });
      var rawText = await res.text();
      try {
        return JSON.parse(rawText);
      } catch (e) {
        return {
          ok: false,
          code: res.ok ? 'SERVER_HTML_RESPONSE' : 'SERVER_HTTP_ERROR',
          message: res.ok
            ? 'El servidor respondió un formato inesperado. Si actualizaste Apps Script hace poco, autorizá permisos en el editor.'
            : 'El servidor devolvió un error HTTP (' + res.status + ').'
        };
      }
    } catch (err) {
      return {
        ok: false,
        code: err && err.name === 'AbortError' ? 'TIMEOUT' : 'NETWORK_ERROR',
        message: 'Sin conexión en este momento.'
      };
    } finally {
      clearTimeout(timer);
    }
  }

  function setSyncPill(status, text) {
    state.syncStatus = status;
    state.syncMessage = text;
    var pill = document.getElementById('btnSyncPill');
    var label = document.getElementById('syncPillText');
    pill.classList.remove('is-ok', 'is-busy', 'is-warn');
    if (status === 'ok') pill.classList.add('is-ok');
    else if (status === 'busy') pill.classList.add('is-busy');
    else if (status === 'auth' || status === 'offline') pill.classList.add('is-warn');
    label.textContent = text;
  }

  function mergeServerProducts(serverList, pendingIds) {
    var byId = Object.create(null);
    for (var i = 0; i < serverList.length; i++) {
      var sp = serverList[i];
      if (!sp || !sp.id) continue;
      byId[sp.id] = Object.assign({}, sp, { dirty: false, baseRev: sp.rev || 0 });
    }
    // Preservar cambios locales que todavia siguen pendientes
    for (var j = 0; j < state.products.length; j++) {
      var lp = state.products[j];
      if (lp && lp.dirty && pendingIds[lp.id]) {
        byId[lp.id] = lp;
      }
    }
    state.products = Object.keys(byId).map(function (k) { return byId[k]; });
    saveLocalProducts();
  }

  function scheduleSync(immediate) {
    if (!state.deviceToken) {
      if (state.syncTimer) clearTimeout(state.syncTimer);
      if (!state.localOnly) setSyncPill('auth', 'Ingresar clave para nube');
      else setSyncPill('offline', 'Guardado en el celu');
      return;
    }
    if (state.syncInFlight) {
      state.syncQueued = true;
      return;
    }
    if (state.syncTimer) clearTimeout(state.syncTimer);
    setSyncPill('busy', 'Sincronizando...');
    state.syncTimer = setTimeout(function () {
      runSync();
    }, immediate ? 50 : 600);
  }

  async function runSync() {
    if (!state.deviceToken) return;
    if (state.syncInFlight) {
      state.syncQueued = true;
      return;
    }
    if (state.syncTimer) {
      clearTimeout(state.syncTimer);
      state.syncTimer = null;
    }
    state.syncInFlight = true;
    state.syncQueued = false;
    setSyncPill('busy', 'Sincronizando...');

    var syncToken = state.deviceToken;
    var sentMutations = Object.create(null);
    var resp;
    try {
      var dirtyItems = state.products.filter(function (p) { return p && p.dirty; });
      var changes = dirtyItems.map(function (p) {
        if (!p.clientMutationId) p.clientMutationId = newUid();
        sentMutations[p.id] = p.clientMutationId;
        return {
          id: p.id,
          baseRev: p.baseRev || 0,
          deleted: Boolean(p.deleted),
          clientMutationId: p.clientMutationId,
          nombre: p.nombre,
          cantidadLote: p.cantidadLote,
          precioVenta: p.precioVenta,
          paquetesEnteros: p.paquetesEnteros,
          insumos: p.insumos
        };
      });

      resp = await postGas({
        action: 'sync',
        deviceToken: syncToken,
        changes: changes
      });
    } finally {
      state.syncInFlight = false;
    }

    if (!state.deviceToken || state.deviceToken !== syncToken) {
      state.syncQueued = false;
      return;
    }

    if (resp && resp.ok) {
      var serverList = Array.isArray(resp.products) ? resp.products : [];
      var serverById = Object.create(null);
      for (var sIdx = 0; sIdx < serverList.length; sIdx++) {
        if (serverList[sIdx] && serverList[sIdx].id) {
          serverById[serverList[sIdx].id] = serverList[sIdx];
        }
      }

      var stillDirty = Object.create(null);
      state.products.forEach(function (p) {
        if (!p) return;
        if (sentMutations[p.id] && p.clientMutationId === sentMutations[p.id]) {
          p.dirty = false;
        } else if (p.dirty) {
          var sp = serverById[p.id];
          if (sp && sentMutations[p.id] && sp.lastMutationId === sentMutations[p.id]) {
            p.rev = sp.rev || p.rev;
            p.baseRev = sp.rev || p.baseRev;
          }
          stillDirty[p.id] = true;
        }
      });
      state.serverRev = resp.serverRev || state.serverRev;
      mergeServerProducts(serverList, stillDirty);
      if (state.syncQueued || Object.keys(stillDirty).length > 0) {
        state.syncQueued = false;
        scheduleSync(true);
      } else {
        setSyncPill('ok', 'Sincronizado');
        if (state.view === 'home') renderHome();
      }
      return;
    }

    if (resp && (resp.code === 'UNAUTHORIZED' || resp.code === 'SERVER_PIN_NOT_CONFIGURED')) {
      state.syncQueued = false;
      state.deviceToken = '';
      writeStorage(KEY_TOKEN, '');
      setSyncPill('auth', 'Clave requerida');
      openPinModal(resp.code === 'SERVER_PIN_NOT_CONFIGURED' ? resp.message : 'Sesión vencida o clave cambiada. Ingresá tu clave.');
      return;
    }

    if (resp && (
      resp.code === 'PRODUCT_TOO_LARGE' ||
      resp.code === 'PAYLOAD_TOO_LARGE' ||
      resp.code === 'TOO_MANY_CHANGES' ||
      resp.code === 'INVALID_PRODUCT_ID' ||
      resp.code === 'STORAGE_LIMIT_REACHED'
    )) {
      state.syncQueued = false;
      setSyncPill('offline', 'Revisar límite de datos');
      showToast(resp.message || 'Un producto supera el límite permitido en la nube.');
      return;
    }

    setSyncPill('offline', 'Sin señal · guardado local');
  }

  /* ========================================================================
     Toasts No Intrusivos
     ======================================================================== */
  function showToast(message, options) {
    var opts = options || {};
    var container = document.getElementById('toastContainer');
    var toast = document.createElement('div');
    toast.className = 'toast' + (opts.type === 'success' ? ' is-success' : '');

    var msgSpan = document.createElement('span');
    msgSpan.textContent = message;
    toast.appendChild(msgSpan);

    var timerId = null;
    if (typeof opts.onUndo === 'function') {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'toast-undo';
      btn.textContent = 'Deshacer';
      btn.addEventListener('click', function () {
        clearTimeout(timerId);
        toast.remove();
        opts.onUndo();
      });
      toast.appendChild(btn);
    }

    container.appendChild(toast);
    timerId = setTimeout(function () {
      toast.remove();
    }, opts.onUndo ? 6000 : 2800);
  }

  /* ========================================================================
     Vista 1: Mis Productos (Home)
     ======================================================================== */
  function getActiveProducts() {
    return state.products
      .filter(function (p) { return p && !p.deleted; })
      .sort(function (a, b) {
        return String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''));
      });
  }

  function createSvgElement(tag, attrs) {
    var el = document.createElementNS('http://www.w3.org/2000/svg', tag);
    var keys = Object.keys(attrs || {});
    for (var i = 0; i < keys.length; i++) {
      el.setAttribute(keys[i], attrs[keys[i]]);
    }
    return el;
  }

  function createBrandSealSvg(size) {
    var svg = createSvgElement('svg', {
      width: String(size),
      height: String(size),
      viewBox: '0 0 32 32',
      fill: 'none',
      'aria-hidden': 'true',
      focusable: 'false'
    });
    svg.appendChild(createSvgElement('path', {
      d: 'M11.5 6.5C12.3 11.2 13.6 12.6 16.5 13.5C13.6 14.4 12.3 15.8 11.5 20.5C10.7 15.8 9.4 14.4 6.5 13.5C9.4 12.6 10.7 11.2 11.5 6.5Z',
      fill: '#FAF8F6'
    }));
    svg.appendChild(createSvgElement('path', {
      d: 'M11.5 21.5C11.5 24.4 13.6 26.2 16.2 26.2C18.9 26.2 20.8 24.4 20.8 21.4V12.5C20.8 9.2 23.1 7.2 26.2 7.2',
      stroke: '#FAF8F6',
      'stroke-width': '2.1',
      'stroke-linecap': 'round'
    }));
    return svg;
  }

  function createCloseIconSvg() {
    var svg = createSvgElement('svg', {
      width: '17',
      height: '17',
      viewBox: '0 0 24 24',
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': '2',
      'stroke-linecap': 'round',
      'aria-hidden': 'true',
      focusable: 'false'
    });
    svg.appendChild(createSvgElement('path', { d: 'M18 6L6 18M6 6l12 12' }));
    return svg;
  }

  function renderHome() {
    var active = getActiveProducts();
    var searchWrap = document.getElementById('homeSearchWrap');
    var container = document.getElementById('homeListContainer');
    container.textContent = '';

    if (active.length === 0) {
      searchWrap.classList.add('hidden');
      var emptyCard = document.createElement('div');
      emptyCard.className = 'empty-home-card';

      var seal = document.createElement('div');
      seal.className = 'empty-seal';
      seal.setAttribute('aria-hidden', 'true');
      seal.appendChild(createBrandSealSvg(28));

      var h2 = document.createElement('h2');
      h2.textContent = 'Todavía no hay productos';
      var p = document.createElement('p');
      p.textContent = 'Cargá tu primer producto con sus insumos para saber en cuántas ventas empezás a ganar.';
      var bigBtn = document.createElement('button');
      bigBtn.type = 'button';
      bigBtn.className = 'btn btn-primary btn-hero-new';
      bigBtn.textContent = '+ Nuevo producto';
      bigBtn.addEventListener('click', function () { openNewEditor(); });

      emptyCard.appendChild(seal);
      emptyCard.appendChild(h2);
      emptyCard.appendChild(p);
      emptyCard.appendChild(bigBtn);
      container.appendChild(emptyCard);
      return;
    }

    searchWrap.classList.remove('hidden');
    var q = Calc.normalizeSearchText(state.searchQuery);
    var filtered = active.filter(function (prod) {
      if (!q) return true;
      if (Calc.normalizeSearchText(prod.nombre).indexOf(q) !== -1) return true;
      var ins = Array.isArray(prod.insumos) ? prod.insumos : [];
      for (var i = 0; i < ins.length; i++) {
        if (Calc.normalizeSearchText(ins[i].nombre).indexOf(q) !== -1) return true;
      }
      return false;
    });

    if (filtered.length === 0) {
      var noRes = document.createElement('div');
      noRes.className = 'empty-home-card';
      var msg = document.createElement('p');
      msg.textContent = 'No encontramos productos que coincidan con "' + state.searchQuery + '".';
      noRes.appendChild(msg);
      container.appendChild(noRes);
      return;
    }

    filtered.forEach(function (prod) {
      var m = Calc.computeProductMetrics(prod);
      var card = document.createElement('button');
      card.type = 'button';
      card.className = 'product-card';
      card.addEventListener('click', function () { openProductDetail(prod.id); });

      var top = document.createElement('div');
      top.className = 'product-card-top';

      var titleBox = document.createElement('div');
      var h3 = document.createElement('span');
      h3.className = 'product-card-name';
      h3.textContent = prod.nombre || 'Producto sin nombre';
      var sub = document.createElement('span');
      sub.className = 'product-card-sub';
      var insCount = Array.isArray(prod.insumos) ? prod.insumos.length : 0;
      sub.textContent = 'Lote de ' + Calc.formatNumber(m.cantidad) + ' u. · ' + insCount + (insCount === 1 ? ' insumo' : ' insumos');
      titleBox.appendChild(h3);
      titleBox.appendChild(sub);

      var badge = document.createElement('span');
      if (m.precioVenta <= m.costoUnitario || m.beUnidades > m.cantidad) {
        badge.className = 'badge-alert';
        badge.textContent = m.precioVenta <= m.costoUnitario ? 'Revisar precio' : 'No cubre lote';
      } else {
        badge.className = 'badge-ok';
        badge.textContent = 'Gana desde #' + m.desdeProducto;
      }

      top.appendChild(titleBox);
      top.appendChild(badge);
      card.appendChild(top);

      var stats = document.createElement('div');
      stats.className = 'product-card-stats';
      stats.appendChild(buildStatCol('Costo c/u', Calc.formatMoney(m.costoUnitario, true)));
      stats.appendChild(buildStatCol('Venta c/u', Calc.formatMoney(m.precioVenta)));
      stats.appendChild(buildStatCol(
        'Ganancia lote',
        (m.gananciaNetaLote >= 0 ? '+' : '') + Calc.formatMoney(m.gananciaNetaLote),
        m.gananciaNetaLote >= 0 ? 'var(--success-strong)' : 'var(--danger)'
      ));
      card.appendChild(stats);

      if (!m.valid) {
        var foot = document.createElement('div');
        foot.className = 'product-card-foot';
        var leftFoot = document.createElement('span');
        leftFoot.textContent = 'Completar precio de venta';
        foot.appendChild(leftFoot);
        card.appendChild(foot);
      }

      container.appendChild(card);
    });
  }

  function buildStatCol(label, val, color) {
    var div = document.createElement('div');
    var l = document.createElement('span');
    l.className = 'pc-stat-label';
    l.textContent = label;
    var v = document.createElement('span');
    v.className = 'pc-stat-val';
    v.textContent = val;
    if (color) v.style.color = color;
    div.appendChild(l);
    div.appendChild(v);
    return div;
  }

  function hideHomeView() {
    var homeEl = document.getElementById('viewHome');
    homeEl.classList.remove('is-boot');
    homeEl.classList.add('hidden');
  }

  function showHomeScreen(fromPop) {
    state.view = 'home';
    state.detailProductId = null;
    state.activeAcIndex = -1;
    document.getElementById('viewEditor').classList.add('hidden');
    document.getElementById('viewDetail').classList.add('hidden');
    document.getElementById('viewHome').classList.remove('hidden');
    renderHome();
    if (!fromPop) {
      while (nav.stack.length > 0 && (nav.stack[nav.stack.length - 1].id === 'editor' || nav.stack[nav.stack.length - 1].id === 'detail')) {
        nav.popTopViaUi();
      }
    }
    window.scrollTo({ top: 0, behavior: 'auto' });
  }

  /* ========================================================================
     Vista 1.5: Resumen / Detalle del Producto
     ======================================================================== */
  function openProductDetail(productId) {
    var prod = state.products.find(function (p) { return p.id === productId && !p.deleted; });
    if (!prod) return;
    state.view = 'detail';
    state.detailProductId = prod.id;
    hideHomeView();
    document.getElementById('viewEditor').classList.add('hidden');
    document.getElementById('viewDetail').classList.remove('hidden');
    renderProductDetail(prod);
    nav.push('detail', function () {
      state.view = 'home';
      state.detailProductId = null;
      document.getElementById('viewDetail').classList.add('hidden');
      document.getElementById('viewHome').classList.remove('hidden');
      renderHome();
    });
    window.scrollTo({ top: 0, behavior: 'auto' });
  }

  function showDetailFromEditor(fromPop) {
    var prod = state.products.find(function (p) { return p.id === state.detailProductId && !p.deleted; });
    if (!prod) {
      showHomeScreen(fromPop);
      return;
    }
    state.view = 'detail';
    state.activeAcIndex = -1;
    document.getElementById('viewEditor').classList.add('hidden');
    hideHomeView();
    document.getElementById('viewDetail').classList.remove('hidden');
    renderProductDetail(prod);
    if (!fromPop && nav.stack.length > 0 && nav.stack[nav.stack.length - 1].id === 'editor') {
      nav.popTopViaUi();
    }
    window.scrollTo({ top: 0, behavior: 'auto' });
  }

  function renderProductDetail(prod) {
    var m = Calc.computeProductMetrics(prod);
    var insumos = Array.isArray(prod.insumos) ? prod.insumos : [];
    document.getElementById('detailTitle').textContent = 'Resumen';
    document.getElementById('detailProductName').textContent = prod.nombre || 'Producto sin nombre';
    document.getElementById('detailProductSub').textContent =
      'Lote de ' + Calc.formatNumber(m.cantidad) + ' u. · ' + insumos.length + (insumos.length === 1 ? ' insumo' : ' insumos');
    document.getElementById('detailSellPrice').textContent = Calc.formatMoney(m.precioVenta);
    document.getElementById('detailInsumosTotalBadge').textContent = 'Total: ' + Calc.formatMoney(m.inversionTotal);

    renderResultsInto(document.getElementById('detailResultsContainer'), m, { interactive: false });

    var listEl = document.getElementById('detailInsumosList');
    listEl.textContent = '';
    insumos.forEach(function (ins) {
      var row = document.createElement('div');
      row.className = 'detail-insumo-row';

      var left = document.createElement('div');
      var nameSpan = document.createElement('span');
      nameSpan.className = 'detail-insumo-name';
      nameSpan.textContent = ins.nombre || 'Insumo sin nombre';
      var descSpan = document.createElement('span');
      descSpan.className = 'detail-insumo-desc';

      var unitCost = Calc.calcInsumoUnitCost(ins, m.cantidad);
      var totalItem = 0;
      if (ins.modo === 'paquete') {
        var paqs = Calc.ceilSafe((Calc.parseNum(ins.usaCantidad, 'qty') * m.cantidad) / Math.max(1e-9, Calc.parseNum(ins.traeCantidad, 'qty')));
        totalItem = paqs * Calc.parseNum(ins.precioCompra, 'money');
        descSpan.textContent = 'Paquete ' + Calc.formatMoney(ins.precioCompra) + ' (' + Calc.formatNumber(ins.traeCantidad) + ' ' + (ins.unidadMedida || 'g') + ') · Usa ' + Calc.formatNumber(ins.usaCantidad) + ' ' + (ins.unidadMedida || 'g');
      } else if (ins.modo === 'lote') {
        var cantC = Calc.parseNum(ins.usaCantidad, 'qty') || 1;
        totalItem = Calc.parseNum(ins.precioCompra, 'money') * cantC;
        descSpan.textContent = cantC > 1
          ? 'Para el lote · ' + Calc.formatNumber(cantC) + ' × ' + Calc.formatMoney(ins.precioCompra)
          : 'Para el lote · Gasto fijo';
      } else {
        totalItem = unitCost * m.cantidad;
        descSpan.textContent = 'Por producto · ' + Calc.formatMoney(ins.precioCompra) + ' × ' + Calc.formatNumber(ins.usaCantidad || 1);
      }

      left.appendChild(nameSpan);
      left.appendChild(descSpan);

      var right = document.createElement('div');
      right.className = 'detail-insumo-costs';
      var totSpan = document.createElement('span');
      totSpan.className = 'detail-insumo-total';
      totSpan.textContent = Calc.formatMoney(totalItem);
      var unitSpan = document.createElement('span');
      unitSpan.className = 'detail-insumo-unit';
      unitSpan.textContent = Calc.formatMoney(unitCost, true) + ' c/u';
      right.appendChild(totSpan);
      right.appendChild(unitSpan);

      row.appendChild(left);
      row.appendChild(right);
      listEl.appendChild(row);
    });
  }

  /* ========================================================================
     Vista 2: Editor Unificado de Producto
     ======================================================================== */
  function createEmptyInsumo() {
    return {
      id: newUid(),
      nombre: '',
      modo: 'lote',
      precioCompra: '',
      traeCantidad: '',
      unidadMedida: 'g',
      usaCantidad: '1'
    };
  }

  function createEmptyDraft() {
    return {
      id: newUid(),
      nombre: '',
      cantidadLote: '1',
      precioVenta: '',
      paquetesEnteros: true,
      insumos: [createEmptyInsumo()]
    };
  }

  function formatMoneyForInput(num) {
    var raw = Calc.formatEditableNum(num);
    return raw ? Calc.formatMoneyInput(raw, raw.length).value : '';
  }

  function draftFromProduct(prod) {
    return {
      id: prod.id,
      nombre: prod.nombre || '',
      cantidadLote: Calc.formatEditableNum(prod.cantidadLote || 1) || '1',
      precioVenta: formatMoneyForInput(prod.precioVenta || 0),
      paquetesEnteros: prod.paquetesEnteros !== false,
      insumos: (Array.isArray(prod.insumos) && prod.insumos.length > 0 ? prod.insumos : [createEmptyInsumo()]).map(function (ins) {
        return {
          id: ins.id || newUid(),
          nombre: ins.nombre || '',
          modo: ins.modo === 'paquete' || ins.modo === 'lote' ? ins.modo : 'unidad',
          precioCompra: formatMoneyForInput(ins.precioCompra),
          traeCantidad: Calc.formatEditableNum(ins.traeCantidad),
          unidadMedida: ins.unidadMedida || 'g',
          usaCantidad: Calc.formatEditableNum(ins.usaCantidad) || '1'
        };
      })
    };
  }

  function serializeDraftSnapshot(draft) {
    return JSON.stringify(draft);
  }

  function isDraftDirty() {
    return state.view === 'editor' && state.draft && serializeDraftSnapshot(state.draft) !== state.initialDraftJson;
  }

  function openNewEditor(prefilledDraft, returnTo) {
    state.editorMode = 'new';
    state.editorReturnTo = returnTo || 'home';
    state.editingId = null;
    state.draft = prefilledDraft || createEmptyDraft();
    state.initialDraftJson = prefilledDraft ? '' : serializeDraftSnapshot(state.draft);
    enterEditorView();
  }

  function openEditEditor(productId, returnTo) {
    var prod = state.products.find(function (p) { return p.id === productId && !p.deleted; });
    if (!prod) return;
    state.editorMode = 'edit';
    state.editorReturnTo = returnTo || 'home';
    state.editingId = prod.id;
    state.draft = draftFromProduct(prod);
    state.initialDraftJson = serializeDraftSnapshot(state.draft);
    enterEditorView();
  }

  function enterEditorView() {
    state.view = 'editor';
    state.activeAcIndex = -1;
    hideHomeView();
    document.getElementById('viewDetail').classList.add('hidden');
    document.getElementById('viewEditor').classList.remove('hidden');

    var isEdit = state.editorMode === 'edit';
    document.getElementById('editorTitle').textContent = isEdit ? 'Editar producto' : 'Nuevo producto';
    document.getElementById('btnSaveProduct').textContent = isEdit ? 'Guardar cambios' : 'Guardar producto';
    document.getElementById('btnDuplicateNew').classList.toggle('hidden', !isEdit);
    document.getElementById('btnResetOrDelete').textContent = isEdit ? 'Eliminar' : 'Limpiar';

    document.getElementById('prodName').value = state.draft.nombre;
    document.getElementById('prodBatchQty').value = state.draft.cantidadLote;
    document.getElementById('prodSellPrice').value = state.draft.precioVenta;

    renderInsumosList();
    updateEditorCalculations();

    nav.push('editor', function () {
      closeEditorFromBack();
    });
    window.scrollTo({ top: 0, behavior: 'auto' });
  }

  function closeEditorToOrigin(fromPop) {
    if (state.editorReturnTo === 'detail' && state.detailProductId) {
      showDetailFromEditor(fromPop);
    } else {
      showHomeScreen(fromPop);
    }
  }

  function closeEditorFromBack() {
    if (isDraftDirty()) {
      nav.push('editor', function () { closeEditorFromBack(); });
      openUnsavedModal();
      return;
    }
    closeEditorToOrigin(true);
  }

  function draftToNumericProduct(draft) {
    return {
      id: draft.id,
      nombre: String(draft.nombre || '').trim(),
      cantidadLote: Math.max(1, Calc.parseNum(draft.cantidadLote, 'qty') || 1),
      precioVenta: Calc.parseNum(draft.precioVenta, 'money'),
      paquetesEnteros: Boolean(draft.paquetesEnteros),
      insumos: draft.insumos.map(function (ins) {
        return {
          id: ins.id,
          nombre: String(ins.nombre || '').trim(),
          modo: ins.modo,
          precioCompra: Calc.parseNum(ins.precioCompra, 'money'),
          traeCantidad: ins.modo === 'paquete' ? Calc.parseNum(ins.traeCantidad, 'qty') : 1,
          unidadMedida: ins.modo === 'paquete' ? (ins.unidadMedida || 'g') : 'u',
          usaCantidad: ins.modo === 'lote' ? (Calc.parseNum(ins.usaCantidad, 'qty') || 1) : Calc.parseNum(ins.usaCantidad, 'qty')
        };
      })
    };
  }

  function renderInsumosList() {
    var list = document.getElementById('insumosList');
    list.textContent = '';

    state.draft.insumos.forEach(function (ins, idx) {
      var card = document.createElement('div');
      card.className = 'insumo-card';

      // Top row: Name with autocomplete + delete
      var top = document.createElement('div');
      top.className = 'insumo-top';

      var acWrap = document.createElement('div');
      acWrap.className = 'autocomplete-wrap';

      var nameInput = document.createElement('input');
      nameInput.type = 'text';
      nameInput.id = 'ins_name_' + idx;
      nameInput.className = 'input';
      nameInput.placeholder = 'Nombre del insumo (ej: Algodón, Hoja...)';
      nameInput.setAttribute('aria-label', 'Nombre del insumo');
      nameInput.value = ins.nombre;
      nameInput.autocomplete = 'off';
      nameInput.autocapitalize = 'sentences';
      nameInput.setAttribute('enterkeyhint', 'next');

      var dropdown = document.createElement('div');
      dropdown.className = 'autocomplete-dropdown hidden';
      dropdown.id = 'ac_drop_' + idx;

      nameInput.addEventListener('input', function () {
        ins.nombre = nameInput.value;
        state.activeAcIndex = idx;
        renderAutocompleteDropdown(idx, nameInput.value, dropdown);
        updateInsumoFooter(idx);
        updateEditorCalculations();
      });

      nameInput.addEventListener('focus', function () {
        state.activeAcIndex = idx;
        renderAutocompleteDropdown(idx, nameInput.value, dropdown);
      });

      nameInput.addEventListener('blur', function () {
        setTimeout(function () {
          dropdown.classList.add('hidden');
        }, 180);
      });

      acWrap.appendChild(nameInput);
      acWrap.appendChild(dropdown);

      var delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn-icon-danger';
      delBtn.title = 'Quitar insumo';
      delBtn.setAttribute('aria-label', 'Quitar insumo');
      delBtn.appendChild(createCloseIconSvg());
      delBtn.addEventListener('click', function () {
        removeInsumoAt(idx);
      });

      top.appendChild(acWrap);
      top.appendChild(delBtn);
      card.appendChild(top);

      // 3-mode selector
      var modeSwitch = document.createElement('div');
      modeSwitch.className = 'mode-switch';
      modeSwitch.setAttribute('role', 'group');
      modeSwitch.setAttribute('aria-label', 'Modo de cálculo del insumo');
      [
        { key: 'lote', label: 'Para el lote' },
        { key: 'unidad', label: 'Por producto' },
        { key: 'paquete', label: 'Paquete / peso' }
      ].forEach(function (opt) {
        var b = document.createElement('button');
        var isModeActive = ins.modo === opt.key;
        b.type = 'button';
        b.className = 'mode-btn' + (isModeActive ? ' active' : '');
        b.setAttribute('aria-pressed', isModeActive ? 'true' : 'false');
        b.textContent = opt.label;
        b.addEventListener('click', function () {
          if (ins.modo === opt.key) return;
          ins.modo = opt.key;
          if ((opt.key === 'unidad' || opt.key === 'lote') && !ins.usaCantidad) ins.usaCantidad = '1';
          if (opt.key === 'paquete' && !ins.usaCantidad) ins.usaCantidad = '';
          renderInsumosList();
          updateEditorCalculations();
        });
        modeSwitch.appendChild(b);
      });
      card.appendChild(modeSwitch);

      // Mode-specific fields
      if (ins.modo === 'lote') {
        var gridL = document.createElement('div');
        gridL.className = 'insumo-fields-grid';
        gridL.appendChild(buildNumField('Precio ($)', 'Ej: 1.500', ins.precioCompra, true, function (val) {
          ins.precioCompra = val;
          updateInsumoFooter(idx);
          updateEditorCalculations();
        }, 'ins_precio_' + idx));
        gridL.appendChild(buildNumField('Cantidad comprada', '1', ins.usaCantidad, false, function (val) {
          ins.usaCantidad = val;
          updateInsumoFooter(idx);
          updateEditorCalculations();
        }, 'ins_cant_' + idx));
        card.appendChild(gridL);
      } else if (ins.modo === 'unidad') {
        var gridU = document.createElement('div');
        gridU.className = 'insumo-fields-grid';
        gridU.appendChild(buildNumField('Precio c/u ($)', 'Ej: 1.000', ins.precioCompra, true, function (val) {
          ins.precioCompra = val;
          updateInsumoFooter(idx);
          updateEditorCalculations();
        }, 'ins_precio_' + idx));
        gridU.appendChild(buildNumField('Usa cada producto', '1', ins.usaCantidad, false, function (val) {
          ins.usaCantidad = val;
          updateInsumoFooter(idx);
          updateEditorCalculations();
        }, 'ins_usa_u_' + idx));
        card.appendChild(gridU);
      } else {
        var gridP = document.createElement('div');
        gridP.className = 'insumo-fields-pack';
        gridP.appendChild(buildNumField('Precio paquete ($)', 'Ej: 8.000', ins.precioCompra, true, function (val) {
          ins.precioCompra = val;
          updateInsumoFooter(idx);
          updateEditorCalculations();
        }, 'ins_precio_' + idx));

        // Trae + Unidad
        var packWrap = document.createElement('div');
        var traeId = 'ins_trae_' + idx;
        var packLbl = document.createElement('label');
        packLbl.className = 'insumo-field-label';
        packLbl.htmlFor = traeId;
        packLbl.textContent = 'El paquete trae';
        var packRow = document.createElement('div');
        packRow.className = 'pack-size-row';

        var traeInput = document.createElement('input');
        traeInput.type = 'text';
        traeInput.id = traeId;
        traeInput.inputMode = 'decimal';
        traeInput.className = 'input';
        traeInput.placeholder = '500';
        traeInput.value = ins.traeCantidad;
        traeInput.spellcheck = false;
        traeInput.setAttribute('enterkeyhint', 'next');
        attachSmartFocusSelect(traeInput);
        traeInput.addEventListener('input', function () {
          ins.traeCantidad = traeInput.value;
          updateInsumoFooter(idx);
          updateEditorCalculations();
        });

        var unitSelect = document.createElement('select');
        unitSelect.className = 'select-unit';
        unitSelect.setAttribute('aria-label', 'Unidad de medida');
        UNITS.forEach(function (u) {
          var opt = document.createElement('option');
          opt.value = u;
          opt.textContent = u;
          if (ins.unidadMedida === u) opt.selected = true;
          unitSelect.appendChild(opt);
        });
        unitSelect.addEventListener('change', function () {
          ins.unidadMedida = unitSelect.value;
          updateInsumoFooter(idx);
          updateEditorCalculations();
        });

        packRow.appendChild(traeInput);
        packRow.appendChild(unitSelect);
        packWrap.appendChild(packLbl);
        packWrap.appendChild(packRow);
        gridP.appendChild(packWrap);
        card.appendChild(gridP);

        var usaWrap = document.createElement('div');
        usaWrap.style.marginTop = '8px';
        usaWrap.appendChild(buildNumField(
          'Cuánto usa cada producto (' + (ins.unidadMedida || 'g') + ')',
          'Ej: 30',
          ins.usaCantidad,
          false,
          function (val) {
            ins.usaCantidad = val;
            updateInsumoFooter(idx);
            updateEditorCalculations();
          },
          'ins_usa_' + idx
        ));
        card.appendChild(usaWrap);
      }

      // Footer
      var foot = document.createElement('div');
      foot.className = 'insumo-foot';
      var extra = document.createElement('span');
      extra.id = 'ins_extra_' + idx;
      var costBadge = document.createElement('span');
      costBadge.className = 'insumo-unit-badge';
      costBadge.id = 'ins_cost_' + idx;
      foot.appendChild(extra);
      foot.appendChild(costBadge);
      card.appendChild(foot);

      list.appendChild(card);
      updateInsumoFooter(idx);
    });
  }

  function attachSmartFocusSelect(inp) {
    inp.addEventListener('focus', function () {
      setTimeout(function () {
        try {
          if (inp.value) inp.select();
        } catch (e) {}
      }, 0);
    });
  }

  function applyMoneyFormattingToInput(inp) {
    var formatted = Calc.formatMoneyInput(inp.value, inp.selectionStart);
    if (inp.value !== formatted.value) {
      inp.value = formatted.value;
      try {
        inp.setSelectionRange(formatted.cursor, formatted.cursor);
      } catch (e) {}
    }
    return formatted.value;
  }

  function focusNextEditorInput(currentInput) {
    var editor = document.getElementById('viewEditor');
    var all = Array.prototype.slice.call(editor.querySelectorAll('input:not([type="hidden"]):not([disabled])')).filter(function (el) {
      return el.offsetParent !== null;
    });
    var idx = all.indexOf(currentInput);
    if (idx >= 0 && idx < all.length - 1) {
      var nextEl = all[idx + 1];
      nextEl.focus();
      setTimeout(function () {
        try { nextEl.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (e) {}
      }, 60);
    } else {
      currentInput.blur();
      var resEl = document.getElementById('resultsContainer');
      if (resEl) {
        setTimeout(function () {
          try { resEl.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (e) {}
        }, 80);
      }
    }
  }

  function buildNumField(labelText, placeholder, value, isMoney, onChange, inputId) {
    var resolvedId = inputId || newUid();
    var wrap = document.createElement('div');
    var lbl = document.createElement('label');
    lbl.className = 'insumo-field-label';
    lbl.htmlFor = resolvedId;
    lbl.textContent = labelText;

    var inputWrap = document.createElement('div');
    inputWrap.className = 'input-wrap';

    if (isMoney) {
      var prefix = document.createElement('span');
      prefix.className = 'input-prefix';
      prefix.textContent = '$';
      inputWrap.appendChild(prefix);
    }

    var inp = document.createElement('input');
    inp.type = 'text';
    inp.id = resolvedId;
    inp.inputMode = 'decimal';
    inp.className = 'input' + (isMoney ? ' has-prefix' : '');
    inp.placeholder = placeholder;
    inp.value = value;
    inp.spellcheck = false;
    inp.setAttribute('enterkeyhint', 'next');

    attachSmartFocusSelect(inp);

    var dotHint = document.createElement('span');
    dotHint.className = 'field-hint hidden';
    dotHint.textContent = 'Usá coma para decimales (ej: 1,5)';

    inp.addEventListener('input', function () {
      var val = inp.value;
      if (isMoney) {
        val = applyMoneyFormattingToInput(inp);
      } else {
        dotHint.classList.toggle('hidden', !Calc.hasAmbiguousQtyDot(val));
      }
      onChange(val);
    });

    inputWrap.appendChild(inp);
    wrap.appendChild(lbl);
    wrap.appendChild(inputWrap);
    if (!isMoney) wrap.appendChild(dotHint);
    return wrap;
  }

  function renderAutocompleteDropdown(idx, rawQuery, dropdown) {
    var catalog = Calc.deriveInsumoCatalog(state.products);
    var q = Calc.normalizeSearchText(rawQuery);
    if (!q || catalog.length === 0) {
      dropdown.classList.add('hidden');
      dropdown.textContent = '';
      return;
    }

    var matches = catalog.filter(function (entry) {
      return entry.searchKey.indexOf(q) !== -1;
    }).sort(function (a, b) {
      var aStarts = a.searchKey.indexOf(q) === 0 ? 0 : 1;
      var bStarts = b.searchKey.indexOf(q) === 0 ? 0 : 1;
      return aStarts - bStarts;
    }).slice(0, 6);

    // Si ya escribio exactamente el unico resultado sin diferencias, ocultar si coincide todo
    if (matches.length === 0 || (matches.length === 1 && Calc.normalizeInsumoKey(rawQuery) === matches[0].key)) {
      dropdown.classList.add('hidden');
      dropdown.textContent = '';
      return;
    }

    dropdown.textContent = '';
    matches.forEach(function (entry) {
      var itemBtn = document.createElement('button');
      itemBtn.type = 'button';
      itemBtn.className = 'ac-item';

      var nameSpan = document.createElement('span');
      nameSpan.className = 'ac-name';
      nameSpan.textContent = entry.nombre;

      var metaSpan = document.createElement('span');
      metaSpan.className = 'ac-meta';
      if (entry.modo === 'paquete') {
        metaSpan.textContent = Calc.formatMoney(entry.precioCompra) + ' / ' + Calc.formatNumber(entry.traeCantidad) + ' ' + entry.unidadMedida;
      } else if (entry.modo === 'lote') {
        metaSpan.textContent = 'Lote ' + Calc.formatMoney(entry.precioCompra);
      } else {
        metaSpan.textContent = Calc.formatMoney(entry.precioCompra) + ' c/u';
      }

      itemBtn.appendChild(nameSpan);
      itemBtn.appendChild(metaSpan);

      itemBtn.addEventListener('mousedown', function (ev) {
        ev.preventDefault();
        applyCatalogSelection(idx, entry);
      });
      itemBtn.addEventListener('click', function () {
        applyCatalogSelection(idx, entry);
      });

      dropdown.appendChild(itemBtn);
    });

    dropdown.classList.remove('hidden');
  }

  function applyCatalogSelection(idx, entry) {
    var ins = state.draft.insumos[idx];
    if (!ins) return;
    ins.nombre = entry.nombre;
    ins.modo = entry.modo;
    ins.precioCompra = formatMoneyForInput(entry.precioCompra);
    ins.traeCantidad = entry.modo === 'paquete' ? Calc.formatEditableNum(entry.traeCantidad) : '';
    ins.unidadMedida = entry.unidadMedida || 'g';
    ins.usaCantidad = entry.modo === 'paquete' ? '' : (Calc.formatEditableNum(entry.usaCantidad) || '1');

    renderInsumosList();
    updateEditorCalculations();

    if (entry.modo === 'paquete') {
      var usaEl = document.getElementById('ins_usa_' + idx);
      if (usaEl) usaEl.focus();
    }
  }

  function removeInsumoAt(idx) {
    if (state.draft.insumos.length <= 1) {
      state.draft.insumos[0] = createEmptyInsumo();
    } else {
      state.draft.insumos.splice(idx, 1);
    }
    renderInsumosList();
    updateEditorCalculations();
  }

  function updateInsumoFooter(idx) {
    var ins = state.draft.insumos[idx];
    if (!ins) return;
    var lote = Math.max(1, Calc.parseNum(state.draft.cantidadLote, 'qty') || 1);
    var unitCost = Calc.calcInsumoUnitCost(ins, lote);

    var costEl = document.getElementById('ins_cost_' + idx);
    var extraEl = document.getElementById('ins_extra_' + idx);
    if (costEl) {
      costEl.textContent = 'Aporta c/u: ' + Calc.formatMoney(unitCost, true);
    }
    if (extraEl) {
      if (ins.modo === 'paquete') {
        var rinde = Calc.calcInsumoYield(ins);
        var pp = Calc.parseNum(ins.precioCompra, 'money');
        var trae = Calc.parseNum(ins.traeCantidad, 'qty');
        var usa = Calc.parseNum(ins.usaCantidad, 'qty');
        if (rinde && rinde > 0 && trae > 0 && usa > 0) {
          var paqs = Calc.ceilSafe((usa * lote) / trae);
          extraEl.textContent = paqs + (paqs === 1 ? ' paq. (' : ' paqs. (') + Calc.formatMoney(paqs * pp) + ') · Rinde ' + rinde + ' u.';
        } else {
          extraEl.textContent = 'Completá cuánto trae y cuánto usás';
        }
      } else if (ins.modo === 'lote') {
        var cantC = Calc.parseNum(ins.usaCantidad, 'qty') || 1;
        var totalLoteGasto = Calc.parseNum(ins.precioCompra, 'money') * cantC;
        extraEl.textContent = 'Suma al lote: ' + Calc.formatMoney(totalLoteGasto);
      } else {
        var totalU = unitCost * lote;
        extraEl.textContent = 'En ' + Calc.formatNumber(lote) + ' u.: ' + Calc.formatMoney(totalU);
      }
    }
  }

  function updateEditorCalculations() {
    var numericProd = draftToNumericProduct(state.draft);
    var m = Calc.computeProductMetrics(numericProd);

    // Actualizar footers de insumos por si cambio cantidadLote
    for (var i = 0; i < state.draft.insumos.length; i++) {
      updateInsumoFooter(i);
    }

    document.getElementById('editorUnitCostBadge').textContent = 'Total: ' + Calc.formatMoney(m.inversionTotal);

    // Sugerencia de rendimiento limitante
    var yieldBox = document.getElementById('yieldSuggestionBox');
    if (m.limitingYield && m.limitingYield >= 1) {
      yieldBox.classList.remove('hidden');
      document.getElementById('yieldSuggestionText').textContent =
        'Un paquete de "' + m.limitingName + '" rinde para ' + m.limitingYield + ' productos.';
      document.getElementById('btnApplyYield').textContent = 'Usar ' + m.limitingYield + ' u.';
      document.getElementById('btnApplyYield').dataset.yield = String(m.limitingYield);
    } else {
      yieldBox.classList.add('hidden');
    }

    // Tira resumen movil
    document.getElementById('stripTotal').textContent = Calc.formatMoney(m.inversionTotal);
    document.getElementById('stripCost').textContent = Calc.formatMoney(m.costoUnitario, true);
    document.getElementById('stripPrice').textContent = m.precioVenta > 0 ? Calc.formatMoney(m.precioVenta) : '—';
    document.getElementById('stripBreakeven').textContent = m.valid
      ? (m.beUnidades > m.cantidad ? 'No cubre' : '#' + m.desdeProducto)
      : '—';

    // Chips de precios sugeridos
    var sugWrap = document.getElementById('suggestedPricesWrap');
    var sugRow = document.getElementById('suggestedPricesRow');
    sugRow.textContent = '';
    var suggestions = Calc.buildSuggestedPrices(m.costoUnitario);
    if (suggestions.length > 0) {
      sugWrap.classList.remove('hidden');
      suggestions.forEach(function (sug) {
        var chip = document.createElement('button');
        var isSugActive = Math.abs(m.precioVenta - sug.price) < 0.01;
        chip.type = 'button';
        chip.className = 'chip-price' + (isSugActive ? ' active' : '');
        chip.setAttribute('aria-pressed', isSugActive ? 'true' : 'false');
        chip.textContent = sug.label + ' · ' + Calc.formatMoney(sug.price);
        chip.addEventListener('click', function () {
          state.draft.precioVenta = formatMoneyForInput(sug.price);
          document.getElementById('prodSellPrice').value = state.draft.precioVenta;
          updateEditorCalculations();
        });
        sugRow.appendChild(chip);
      });
    } else {
      sugWrap.classList.add('hidden');
    }

    renderResultsPanel(m);
  }

  function renderResultsPanel(m) {
    renderResultsInto(document.getElementById('resultsContainer'), m, { interactive: true });
  }

  function renderResultsInto(container, m, opts) {
    var interactive = !opts || opts.interactive !== false;
    container.textContent = '';

    if (!m.valid) {
      var empty = document.createElement('div');
      empty.className = 'empty-results';
      empty.textContent = m.hasCosts
        ? 'Elegí un precio sugerido o escribí tu precio de venta para ver desde qué unidad empezás a ganar.'
        : 'Cargá al menos un insumo con su costo y elegí un precio de venta.';
      container.appendChild(empty);
      return;
    }

    // Tarjeta Punto de Equilibrio (integra en un solo bloque claro incluso si el precio queda bajo el costo)
    var beCard = document.createElement('div');
    var costPct = 0;
    var profitPct = 0;
    var headlineText = '';
    var legendLeft = '';
    var legendRight = '';

    if (m.precioVenta <= m.costoUnitario) {
      beCard.className = 'breakeven-card is-danger';
      costPct = 100;
      var diff = m.costoUnitario - m.precioVenta;
      headlineText = diff === 0
        ? 'Estás vendiendo justo al costo (' + Calc.formatMoney(m.costoUnitario, true) + '). No deja ganancia ni recupera otros gastos.'
        : 'El precio (' + Calc.formatMoney(m.precioVenta) + ') es menor al costo por unidad (' + Calc.formatMoney(m.costoUnitario, true) + '): perdés ' + Calc.formatMoney(diff, true) + ' en cada venta.';
      legendLeft = 'Subí el precio por encima de ' + Calc.formatMoney(m.costoUnitario, true);
    } else if (m.beUnidades > m.cantidad) {
      beCard.className = 'breakeven-card is-danger';
      costPct = 100;
      var faltante = m.inversionTotal - m.recaudacionTotal;
      var pctRec = Math.min(100, Math.round((m.recaudacionTotal / m.inversionTotal) * 100));
      headlineText = 'Con este lote de ' + Calc.formatNumber(m.cantidad) + ' u. no alcanzás a recuperar toda la inversión de ' + Calc.formatMoney(m.inversionTotal) + '. Necesitarías vender ' + m.beUnidades + ' u. (faltan ' + Calc.formatMoney(faltante) + ').';
      legendLeft = 'Recuperás el ' + pctRec + '% con este lote';
    } else if (m.beUnidades === Math.floor(m.cantidad)) {
      beCard.className = 'breakeven-card is-warning';
      costPct = 100;
      headlineText = 'Vendiendo los ' + m.beUnidades + ' productos del lote recuperás toda la inversión' +
        (m.gananciaNetaLote > 0 ? ' y te quedan ' + Calc.formatMoney(m.gananciaNetaLote) + ' de ganancia.' : '.');
      legendLeft = 'Recuperación: ' + m.beUnidades + ' u. (100% del lote)';
    } else {
      beCard.className = 'breakeven-card';
      var uGan = Math.max(0, m.cantidad - m.beUnidades);
      costPct = Math.min(100, Math.max(4, (m.beUnidades / m.cantidad) * 100));
      profitPct = Math.max(0, 100 - costPct);
      headlineText = 'Vendiendo ' + m.beUnidades + (m.beUnidades === 1 ? ' producto' : ' productos') +
        ' recuperás toda la inversión. ¡Desde el producto #' + m.desdeProducto + ' ya es ganancia pura!';
      legendLeft = 'Costos: ' + m.beUnidades + ' u.';
      legendRight = 'Ganancia pura: ' + Calc.formatNumber(uGan) + ' u.';
    }

    var eye = document.createElement('div');
    eye.className = 'be-eyebrow';
    var eyeL = document.createElement('span');
    eyeL.textContent = 'Punto de equilibrio';
    var eyeR = document.createElement('span');
    eyeR.textContent = 'Exacto: ' + Calc.formatNumber(m.beExacto, 1) + ' u.';
    eye.appendChild(eyeL);
    eye.appendChild(eyeR);

    var headP = document.createElement('p');
    headP.className = 'be-headline';
    headP.textContent = headlineText;

    var track = document.createElement('div');
    track.className = 'progress-track';
    var barCost = document.createElement('div');
    barCost.className = 'progress-cost' + (beCard.classList.contains('is-danger') ? ' is-danger' : '');
    barCost.style.width = costPct.toFixed(1) + '%';
    var barProfit = document.createElement('div');
    barProfit.className = 'progress-profit';
    barProfit.style.width = profitPct.toFixed(1) + '%';
    track.appendChild(barCost);
    track.appendChild(barProfit);

    var legend = document.createElement('div');
    legend.className = 'progress-legend';
    var leg1 = document.createElement('span');
    leg1.textContent = legendLeft;
    legend.appendChild(leg1);
    if (legendRight) {
      var leg2 = document.createElement('span');
      leg2.textContent = legendRight;
      legend.appendChild(leg2);
    }

    beCard.appendChild(eye);
    beCard.appendChild(headP);
    beCard.appendChild(track);
    beCard.appendChild(legend);
    container.appendChild(beCard);

    if (interactive && m.limitingYield && m.limitingYield > m.cantidad) {
      var resYieldBox = document.createElement('div');
      resYieldBox.className = 'yield-suggestion';
      resYieldBox.style.marginTop = '0';
      resYieldBox.style.marginBottom = '14px';

      var resYieldTxt = document.createElement('span');
      resYieldTxt.textContent = 'Tu paquete de "' + m.limitingName + '" alcanza para armar ' + m.limitingYield + ' productos.';

      var resYieldBtn = document.createElement('button');
      resYieldBtn.type = 'button';
      resYieldBtn.className = 'btn btn-primary btn-sm';
      resYieldBtn.textContent = 'Pasar lote a ' + m.limitingYield + ' u.';
      resYieldBtn.addEventListener('click', function () {
        var val = String(m.limitingYield);
        state.draft.cantidadLote = val;
        document.getElementById('prodBatchQty').value = val;
        updateEditorCalculations();
        showToast('Lote actualizado a ' + val + ' unidades', { type: 'success' });
      });

      resYieldBox.appendChild(resYieldTxt);
      resYieldBox.appendChild(resYieldBtn);
      container.appendChild(resYieldBox);
    }

    // Grilla de 4 metricas
    var metricsGrid = document.createElement('div');
    metricsGrid.className = 'metrics-grid';

    metricsGrid.appendChild(buildMetricBox(
      'Costo por unidad',
      Calc.formatMoney(m.costoUnitario, true),
      m.sobranteMaterialValor > 1 ? 'Sobra material por ' + Calc.formatMoney(m.sobranteMaterialValor) : 'Sobre ' + Calc.formatNumber(m.cantidad) + ' u.',
      ''
    ));

    metricsGrid.appendChild(buildMetricBox(
      'Ganancia por unidad',
      (m.gananciaUnitaria > 0 ? '+' : '') + Calc.formatMoney(m.gananciaUnitaria, true),
      Calc.formatNumber(m.pctSobreCosto, 0) + '% sobre costo',
      m.gananciaUnitaria > 0 ? 'is-profit' : (m.gananciaUnitaria < 0 ? 'is-loss' : '')
    ));

    metricsGrid.appendChild(buildMetricBox(
      'Inversión total del lote',
      Calc.formatMoney(m.inversionTotal),
      m.paquetesInfo.length > 0 && m.paquetesEnteros ? 'Incluye ' + m.paquetesInfo.join(' + ') : 'Costo total del lote',
      ''
    ));

    metricsGrid.appendChild(buildMetricBox(
      'Ganancia neta del lote',
      (m.gananciaNetaLote > 0 ? '+' : '') + Calc.formatMoney(m.gananciaNetaLote),
      'Recaudación: ' + Calc.formatMoney(m.recaudacionTotal),
      m.gananciaNetaLote > 0 ? 'is-profit' : (m.gananciaNetaLote < 0 ? 'is-loss' : '')
    ));

    container.appendChild(metricsGrid);

    // Tabla "Proba otros precios"
    var comparisons = Calc.buildPriceComparisons(m);
    var tableTitle = document.createElement('h4');
    tableTitle.className = 'field-label';
    tableTitle.textContent = interactive ? 'Probá otros precios (tocá una fila)' : 'Comparativa de precios';
    container.appendChild(tableTitle);

    var tableWrap = document.createElement('div');
    tableWrap.className = 'table-wrap';
    var table = document.createElement('table');
    table.className = 'compare-table';

    var thead = document.createElement('thead');
    var hr = document.createElement('tr');
    ['Precio', 'Ganás c/u', 'Recuperás', 'En el lote'].forEach(function (col) {
      var th = document.createElement('th');
      th.textContent = col;
      hr.appendChild(th);
    });
    thead.appendChild(hr);
    table.appendChild(thead);

    var tbody = document.createElement('tbody');
    comparisons.forEach(function (row) {
      var tr = document.createElement('tr');
      if (row.isCurrent) tr.className = 'row-current';
      if (interactive) {
        tr.addEventListener('click', function () {
          state.draft.precioVenta = formatMoneyForInput(row.price);
          document.getElementById('prodSellPrice').value = state.draft.precioVenta;
          updateEditorCalculations();
          showToast('Probando precio: ' + Calc.formatMoney(row.price));
        });
      } else {
        tr.style.cursor = 'default';
      }

      var tdPrice = document.createElement('td');
      if (row.isCurrent) {
        tr.setAttribute('aria-current', 'true');
        var dot = document.createElement('span');
        dot.className = 'current-dot';
        dot.setAttribute('aria-hidden', 'true');
        tdPrice.appendChild(dot);
      }
      tdPrice.appendChild(document.createTextNode(Calc.formatMoney(row.price)));

      var tdGain = document.createElement('td');
      tdGain.className = row.gainUnit > 0 ? 'text-green' : (row.gainUnit < 0 ? 'text-red' : '');
      tdGain.textContent = (row.gainUnit > 0 ? '+' : '') + Calc.formatMoney(row.gainUnit);

      var tdBe = document.createElement('td');
      tdBe.textContent = row.beUnits > m.cantidad ? row.beUnits + ' u. (!)' : row.beUnits + ' u.';

      var tdBatch = document.createElement('td');
      tdBatch.className = row.batchProfit > 0 ? 'text-green' : (row.batchProfit < 0 ? 'text-red' : '');
      tdBatch.textContent = (row.batchProfit > 0 ? '+' : '') + Calc.formatMoney(row.batchProfit);

      tr.appendChild(tdPrice);
      tr.appendChild(tdGain);
      tr.appendChild(tdBe);
      tr.appendChild(tdBatch);
      tbody.appendChild(tr);
    });

    table.appendChild(tbody);
    tableWrap.appendChild(table);
    container.appendChild(tableWrap);
  }

  function buildMetricBox(label, val, sub, extraClass) {
    var box = document.createElement('div');
    box.className = 'metric-card' + (extraClass ? ' ' + extraClass : '');
    var l = document.createElement('span');
    l.className = 'metric-label';
    l.textContent = label;
    var v = document.createElement('span');
    v.className = 'metric-value';
    v.textContent = val;
    var s = document.createElement('span');
    s.className = 'metric-sub';
    s.textContent = sub;
    box.appendChild(l);
    box.appendChild(v);
    box.appendChild(s);
    return box;
  }

  /* ========================================================================
     Guardar, Propagar Insumos, Duplicar y Eliminar con Deshacer
     ======================================================================== */
  function saveCurrentProduct(returnHomeAfter) {
    var numericProd = draftToNumericProduct(state.draft);
    if (!numericProd.nombre) {
      showToast('Ponele un nombre al producto antes de guardar.');
      document.getElementById('prodName').focus();
      return false;
    }

    var metrics = Calc.computeProductMetrics(numericProd);
    if (!metrics.hasCosts) {
      showToast('Cargá al menos un insumo con su precio.');
      return false;
    }

    var cascade = Calc.findCascadeAffectedProducts(state.products, numericProd);
    if (cascade.changes.length > 0) {
      state.pendingCascade = {
        numericProd: numericProd,
        cascade: cascade,
        returnHomeAfter: Boolean(returnHomeAfter)
      };
      openCascadeModal(cascade);
      return false;
    }

    commitProductSave(numericProd, [], returnHomeAfter);
    return true;
  }

  function commitProductSave(numericProd, cascadeChanges, returnHomeAfter) {
    var nowIso = new Date().toISOString();
    var existingIdx = state.products.findIndex(function (p) { return p.id === numericProd.id; });
    var baseRev = existingIdx >= 0 ? (state.products[existingIdx].rev || 0) : 0;

    var record = {
      id: numericProd.id,
      rev: baseRev,
      baseRev: baseRev,
      dirty: true,
      deleted: false,
      clientMutationId: newUid(),
      updatedAt: nowIso,
      nombre: numericProd.nombre,
      cantidadLote: numericProd.cantidadLote,
      precioVenta: numericProd.precioVenta,
      paquetesEnteros: numericProd.paquetesEnteros,
      insumos: numericProd.insumos
    };

    if (existingIdx >= 0) {
      state.products[existingIdx] = record;
    } else {
      state.products.unshift(record);
    }

    // Si el usuario eligio propagar el nuevo costo del insumo a otros productos
    if (Array.isArray(cascadeChanges) && cascadeChanges.length > 0) {
      state.products.forEach(function (p) {
        if (!p || p.deleted || p.id === record.id) return;
        var changedThisProd = false;
        (p.insumos || []).forEach(function (oIns) {
          cascadeChanges.forEach(function (ch) {
            if (
              Calc.normalizeInsumoKey(oIns.nombre) === ch.key &&
              oIns.modo === ch.modo &&
              (ch.modo !== 'paquete' || String(oIns.unidadMedida || 'g') === ch.unidadMedida)
            ) {
              oIns.precioCompra = ch.precioCompra;
              if (ch.modo === 'paquete') oIns.traeCantidad = ch.traeCantidad;
              changedThisProd = true;
            }
          });
        });
        if (changedThisProd) {
          p.baseRev = p.rev || 0;
          p.dirty = true;
          p.clientMutationId = newUid();
          p.updatedAt = nowIso;
        }
      });
    }

    saveLocalProducts();
    state.editorMode = 'edit';
    state.editingId = record.id;
    state.detailProductId = record.id;
    state.initialDraftJson = serializeDraftSnapshot(state.draft);
    scheduleSync(true);

    showToast('"' + record.nombre + '" guardado', { type: 'success' });
    if (returnHomeAfter) {
      closeEditorToOrigin(false);
    } else {
      document.getElementById('editorTitle').textContent = 'Editar producto';
      document.getElementById('btnSaveProduct').textContent = 'Guardar cambios';
      document.getElementById('btnDuplicateNew').classList.remove('hidden');
      document.getElementById('btnResetOrDelete').textContent = 'Eliminar';
    }
  }

  function duplicateAsNewFromEditor() {
    var cloned = JSON.parse(JSON.stringify(state.draft));
    cloned.id = newUid();
    cloned.nombre = (cloned.nombre ? cloned.nombre + ' (copia)' : '');
    cloned.insumos = cloned.insumos.map(function (ins) {
      ins.id = newUid();
      return ins;
    });
    state.editorMode = 'new';
    state.editingId = null;
    state.draft = cloned;
    state.initialDraftJson = '';
    document.getElementById('editorTitle').textContent = 'Nuevo producto';
    document.getElementById('btnSaveProduct').textContent = 'Guardar producto';
    document.getElementById('btnDuplicateNew').classList.add('hidden');
    document.getElementById('btnResetOrDelete').textContent = 'Limpiar';
    document.getElementById('prodName').value = cloned.nombre;
    renderInsumosList();
    updateEditorCalculations();
    showToast('Copia lista para editar y guardar como producto nuevo');
  }

  function handleResetOrDelete() {
    if (state.editorMode === 'new') {
      state.draft = createEmptyDraft();
      document.getElementById('prodName').value = '';
      document.getElementById('prodBatchQty').value = '1';
      document.getElementById('prodSellPrice').value = '';
      renderInsumosList();
      updateEditorCalculations();
      showToast('Formulario limpio');
      return;
    }

    deleteProductById(state.editingId);
  }

  function deleteProductById(productId) {
    var idx = state.products.findIndex(function (p) { return p.id === productId && !p.deleted; });
    if (idx === -1) return;
    var snapshot = JSON.parse(JSON.stringify(state.products[idx]));

    state.products[idx].deleted = true;
    state.products[idx].dirty = true;
    state.products[idx].baseRev = state.products[idx].rev || 0;
    state.products[idx].clientMutationId = newUid();
    state.products[idx].updatedAt = new Date().toISOString();
    saveLocalProducts();
    scheduleSync(true);

    showHomeScreen(false);
    showToast('Eliminaste "' + snapshot.nombre + '"', {
      onUndo: function () {
        var restoreIdx = state.products.findIndex(function (p) { return p.id === snapshot.id; });
        if (restoreIdx >= 0) {
          state.products[restoreIdx].deleted = false;
          state.products[restoreIdx].baseRev = state.products[restoreIdx].rev || 0;
          state.products[restoreIdx].dirty = true;
          state.products[restoreIdx].clientMutationId = newUid();
          state.products[restoreIdx].updatedAt = new Date().toISOString();
          saveLocalProducts();
          scheduleSync(true);
          renderHome();
          showToast('Producto restaurado', { type: 'success' });
        }
      }
    });
  }

  function copyWhatsAppSummary() {
    copyWhatsAppSummaryForProduct(draftToNumericProduct(state.draft));
  }

  function copyWhatsAppSummaryForProduct(numericProd) {
    var m = Calc.computeProductMetrics(numericProd);
    if (!m.valid) {
      showToast('Completá los costos y el precio de venta para copiar.');
      return;
    }

    var eqLine = m.precioVenta <= m.costoUnitario
      ? '⚠️ El precio no cubre el costo por unidad.'
      : (m.beUnidades > m.cantidad
        ? '⚠️ Con ' + Calc.formatNumber(m.cantidad) + ' u. no se cubre la inversión.'
        : '🎯 Recuperás inversión vendiendo ' + m.beUnidades + ' u. ¡Desde la #' + m.desdeProducto + ' es ganancia pura!');

    var text = [
      '📋 *' + (numericProd.nombre || 'Presupuesto') + '*',
      '📦 Lote: ' + Calc.formatNumber(m.cantidad) + ' productos',
      '💸 Inversión total: ' + Calc.formatMoney(m.inversionTotal),
      '🏷️ Costo c/u: ' + Calc.formatMoney(m.costoUnitario, true),
      '💰 Precio de venta: ' + Calc.formatMoney(m.precioVenta),
      '📈 Ganancia c/u: ' + Calc.formatMoney(m.gananciaUnitaria, true) + ' (' + Calc.formatNumber(m.pctSobreCosto, 0) + '% sobre costo)',
      eqLine,
      '✅ Ganancia neta del lote: ' + Calc.formatMoney(m.gananciaNetaLote)
    ].join('\n');

    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () {
        showToast('Resumen copiado para WhatsApp', { type: 'success' });
      }).catch(function () {
        fallbackCopy(text);
      });
    } else {
      fallbackCopy(text);
    }
  }

  function fallbackCopy(text) {
    try {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      document.body.appendChild(ta);
      ta.select();
      var ok = document.execCommand('copy');
      document.body.removeChild(ta);
      showToast(ok ? 'Resumen copiado para WhatsApp' : 'No se pudo copiar.', ok ? { type: 'success' } : {});
    } catch (e) {
      showToast('No se pudo copiar al portapapeles.');
    }
  }

  /* ========================================================================
     Modales (PIN, Propagacion, Salir sin Guardar)
     ======================================================================== */
  function openPinModal(optionalMessage) {
    var modal = document.getElementById('modalPin');
    var errEl = document.getElementById('modalPinError');
    var srvEl = document.getElementById('modalPinServerAlert');
    errEl.classList.add('hidden');
    srvEl.classList.add('hidden');

    if (optionalMessage && optionalMessage.indexOf('APP_PIN') !== -1) {
      srvEl.textContent = 'Paso único en Google Apps Script: abrí Configuración del proyecto → Propiedades de script y creá la propiedad APP_PIN (mínimo 4 caracteres). Luego volvé a intentar.';
      srvEl.classList.remove('hidden');
    } else if (optionalMessage) {
      errEl.textContent = optionalMessage;
      errEl.classList.remove('hidden');
    }

    document.getElementById('inputPin').value = '';
    modal.classList.remove('hidden');
    nav.push('modalPin', function () { modal.classList.add('hidden'); });
    setTimeout(function () { document.getElementById('inputPin').focus(); }, 60);
  }

  async function submitPin() {
    var pin = document.getElementById('inputPin').value.trim();
    var errEl = document.getElementById('modalPinError');
    var srvEl = document.getElementById('modalPinServerAlert');
    if (pin.length < 4 || pin.length > MAX_AUTH_FIELD_CHARS) {
      errEl.textContent = pin.length < 4 ? 'Ingresá al menos 4 caracteres.' : 'La clave supera el máximo permitido.';
      errEl.classList.remove('hidden');
      return;
    }

    var btn = document.getElementById('btnPinSubmit');
    btn.disabled = true;
    btn.textContent = 'Conectando...';
    errEl.classList.add('hidden');
    srvEl.classList.add('hidden');

    var resp = await postGas({ action: 'auth', pin: pin });
    btn.disabled = false;
    btn.textContent = 'Conectar';

    if (resp && resp.ok && resp.deviceToken) {
      state.deviceToken = resp.deviceToken;
      state.localOnly = false;
      writeStorage(KEY_TOKEN, resp.deviceToken);
      writeStorage(KEY_LOCAL_ONLY, '0');
      state.serverRev = resp.serverRev || 0;

      var hasDirty = state.products.some(function (p) { return p && p.dirty; });
      if (hasDirty) {
        // Primero bajar sin pisar los borradores locales sucios y luego sincronizarlos
        var dirtyMap = Object.create(null);
        state.products.forEach(function (p) { if (p && p.dirty) dirtyMap[p.id] = true; });
        mergeServerProducts(Array.isArray(resp.products) ? resp.products : [], dirtyMap);
        document.getElementById('modalPin').classList.add('hidden');
        nav.popTopViaUi();
        renderHome();
        scheduleSync(true);
      } else {
        mergeServerProducts(Array.isArray(resp.products) ? resp.products : [], {});
        document.getElementById('modalPin').classList.add('hidden');
        nav.popTopViaUi();
        setSyncPill('ok', 'Sincronizado');
        renderHome();
      }
      showToast('Planilla conectada', { type: 'success' });
      return;
    }

    if (resp && resp.code === 'SERVER_PIN_NOT_CONFIGURED') {
      srvEl.textContent = 'Falta configurar APP_PIN en Google Apps Script (Configuración del proyecto → Propiedades de script → APP_PIN).';
      srvEl.classList.remove('hidden');
      return;
    }

    errEl.textContent = (resp && resp.message) || 'No se pudo conectar.';
    errEl.classList.remove('hidden');
  }

  function openSessionModal() {
    var modal = document.getElementById('modalSession');
    var desc = document.getElementById('modalSessionDesc');
    var activeCount = getActiveProducts().length;
    desc.textContent = 'Este celu está conectado con tu planilla (' + activeCount + (activeCount === 1 ? ' producto).' : ' productos).');
    modal.classList.remove('hidden');
    nav.push('modalSession', function () { modal.classList.add('hidden'); });
    setTimeout(function () { document.getElementById('btnSessionSync').focus(); }, 40);
  }

  async function disconnectSession(wipeLocal) {
    var token = state.deviceToken;
    state.syncQueued = false;
    if (state.syncTimer) clearTimeout(state.syncTimer);

    state.deviceToken = '';
    state.localOnly = true;
    writeStorage(KEY_TOKEN, '');
    writeStorage(KEY_LOCAL_ONLY, '1');

    if (wipeLocal) {
      state.products = [];
      state.serverRev = 0;
      writeStorage(KEY_PRODUCTS, '[]');
      writeStorage(KEY_SERVER_REV, '0');
    }

    document.getElementById('modalSession').classList.add('hidden');
    nav.popTopViaUi();
    setSyncPill('offline', 'Modo local en este celu');
    renderHome();
    showToast(wipeLocal ? 'Sesión cerrada y datos locales borrados' : 'Celu desconectado de la nube');

    if (token) {
      postGas({ action: 'logout', deviceToken: token }).catch(function () {});
    }
  }

  function openCascadeModal(cascade) {
    var modal = document.getElementById('modalCascade');
    var desc = document.getElementById('modalCascadeDesc');
    var list = document.getElementById('modalCascadeList');
    desc.textContent = 'También usás este insumo en ' + cascade.affectedProductNames.join(', ') + '. ¿Qué querés hacer?';
    list.textContent = '';

    cascade.changes.forEach(function (ch) {
      var row = document.createElement('div');
      var detail = ch.modo === 'paquete'
        ? Calc.formatMoney(ch.precioCompra) + ' / ' + Calc.formatNumber(ch.traeCantidad) + ' ' + ch.unidadMedida
        : Calc.formatMoney(ch.precioCompra) + ' c/u';
      row.textContent = ch.nombre + ' → ' + detail + ' (en ' + ch.affectedCount + (ch.affectedCount === 1 ? ' producto más)' : ' productos más)');
      list.appendChild(row);
    });

    modal.classList.remove('hidden');
    nav.push('modalCascade', function () {
      state.pendingCascade = null;
      modal.classList.add('hidden');
    });
    setTimeout(function () { document.getElementById('btnCascadeAll').focus(); }, 40);
  }

  function openUnsavedModal() {
    var modal = document.getElementById('modalUnsaved');
    modal.classList.remove('hidden');
    nav.push('modalUnsaved', function () {
      modal.classList.add('hidden');
    });
    setTimeout(function () { document.getElementById('btnUnsavedSave').focus(); }, 40);
  }

  /* ========================================================================
     Inicializacion y Listeners
     ======================================================================== */
  function bindEvents() {
    document.getElementById('btnNewTop').addEventListener('click', function () {
      openNewEditor();
    });

    document.getElementById('homeSearchInput').addEventListener('input', function (e) {
      state.searchQuery = e.target.value;
      renderHome();
    });

    document.getElementById('btnSyncPill').addEventListener('click', function () {
      if (!state.deviceToken) {
        openPinModal();
      } else {
        openSessionModal();
      }
    });

    document.getElementById('btnDetailBack').addEventListener('click', function () {
      showHomeScreen(false);
    });

    function openDetailEdit() {
      if (!state.detailProductId) return;
      openEditEditor(state.detailProductId, 'detail');
    }

    document.getElementById('btnDetailEditTop').addEventListener('click', openDetailEdit);
    document.getElementById('btnDetailEdit').addEventListener('click', openDetailEdit);

    document.getElementById('btnDetailDuplicate').addEventListener('click', function () {
      var prod = state.products.find(function (p) { return p.id === state.detailProductId && !p.deleted; });
      if (!prod) return;
      var cloned = draftFromProduct(prod);
      cloned.id = newUid();
      cloned.nombre = cloned.nombre ? cloned.nombre + ' (copia)' : '';
      cloned.insumos = cloned.insumos.map(function (ins) {
        ins.id = newUid();
        return ins;
      });
      openNewEditor(cloned, 'detail');
      showToast('Copia lista para editar y guardar como producto nuevo');
    });

    document.getElementById('btnDetailCopy').addEventListener('click', function () {
      var prod = state.products.find(function (p) { return p.id === state.detailProductId && !p.deleted; });
      if (prod) copyWhatsAppSummaryForProduct(prod);
    });

    document.getElementById('btnDetailDelete').addEventListener('click', function () {
      if (state.detailProductId) deleteProductById(state.detailProductId);
    });

    document.getElementById('btnEditorBack').addEventListener('click', function () {
      if (isDraftDirty()) {
        openUnsavedModal();
      } else {
        closeEditorToOrigin(false);
      }
    });

    document.getElementById('btnEditorSaveTop').addEventListener('click', function () {
      saveCurrentProduct(false);
    });

    document.getElementById('btnSaveProduct').addEventListener('click', function () {
      saveCurrentProduct(false);
    });

    document.getElementById('btnDuplicateNew').addEventListener('click', function () {
      duplicateAsNewFromEditor();
    });

    document.getElementById('btnCopyWhatsApp').addEventListener('click', function () {
      copyWhatsAppSummary();
    });

    document.getElementById('btnResetOrDelete').addEventListener('click', function () {
      handleResetOrDelete();
    });

    document.getElementById('btnAddInsumo').addEventListener('click', function () {
      if (state.draft.insumos.length >= MAX_INSUMOS_PER_PRODUCT) {
        showToast('Máximo ' + MAX_INSUMOS_PER_PRODUCT + ' insumos por producto.');
        return;
      }
      state.draft.insumos.push(createEmptyInsumo());
      renderInsumosList();
      updateEditorCalculations();
    });

    document.getElementById('prodName').addEventListener('input', function (e) {
      state.draft.nombre = e.target.value;
    });

    var prodBatchEl = document.getElementById('prodBatchQty');
    attachSmartFocusSelect(prodBatchEl);
    prodBatchEl.addEventListener('input', function (e) {
      state.draft.cantidadLote = e.target.value;
      document.getElementById('prodBatchDotHint').classList.toggle('hidden', !Calc.hasAmbiguousQtyDot(e.target.value));
      updateEditorCalculations();
    });

    document.getElementById('btnApplyYield').addEventListener('click', function (e) {
      var val = e.currentTarget.dataset.yield;
      if (!val) return;
      state.draft.cantidadLote = val;
      prodBatchEl.value = val;
      updateEditorCalculations();
      showToast('Lote ajustado a ' + val + ' unidades');
    });

    var prodSellEl = document.getElementById('prodSellPrice');
    attachSmartFocusSelect(prodSellEl);
    prodSellEl.addEventListener('input', function () {
      state.draft.precioVenta = applyMoneyFormattingToInput(prodSellEl);
      updateEditorCalculations();
    });

    document.getElementById('viewEditor').addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && e.target && e.target.tagName === 'INPUT') {
        e.preventDefault();
        focusNextEditorInput(e.target);
      }
    });

    // Modal PIN
    document.getElementById('btnPinSubmit').addEventListener('click', submitPin);
    document.getElementById('inputPin').addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !document.getElementById('btnPinSubmit').disabled) submitPin();
    });
    document.getElementById('btnPinCancel').addEventListener('click', function () {
      state.localOnly = true;
      writeStorage(KEY_LOCAL_ONLY, '1');
      document.getElementById('modalPin').classList.add('hidden');
      nav.popTopViaUi();
      setSyncPill('offline', 'Modo local en este celu');
    });

    // Modal Propagacion
    document.getElementById('btnCascadeAll').addEventListener('click', function () {
      var pending = state.pendingCascade;
      state.pendingCascade = null;
      document.getElementById('modalCascade').classList.add('hidden');
      nav.popTopViaUi();
      if (pending) {
        commitProductSave(pending.numericProd, pending.cascade.changes, pending.returnHomeAfter);
      }
    });

    document.getElementById('btnCascadeOnlyThis').addEventListener('click', function () {
      var pending = state.pendingCascade;
      state.pendingCascade = null;
      document.getElementById('modalCascade').classList.add('hidden');
      nav.popTopViaUi();
      if (pending) {
        commitProductSave(pending.numericProd, [], pending.returnHomeAfter);
      }
    });

    // Modal Unsaved
    document.getElementById('btnUnsavedSave').addEventListener('click', function () {
      document.getElementById('modalUnsaved').classList.add('hidden');
      nav.popTopViaUi();
      saveCurrentProduct(true);
    });
    document.getElementById('btnUnsavedDiscard').addEventListener('click', function () {
      document.getElementById('modalUnsaved').classList.add('hidden');
      nav.popTopViaUi();
      state.initialDraftJson = serializeDraftSnapshot(state.draft);
      closeEditorToOrigin(false);
    });
    document.getElementById('btnUnsavedStay').addEventListener('click', function () {
      document.getElementById('modalUnsaved').classList.add('hidden');
      nav.popTopViaUi();
    });

    // Modal Sesion nube
    document.getElementById('btnSessionSync').addEventListener('click', function () {
      document.getElementById('modalSession').classList.add('hidden');
      nav.popTopViaUi();
      runSync();
    });
    document.getElementById('btnSessionDisconnect').addEventListener('click', function () {
      disconnectSession(false);
    });
    document.getElementById('btnSessionDisconnectWipe').addEventListener('click', function () {
      disconnectSession(true);
    });
    document.getElementById('btnSessionClose').addEventListener('click', function () {
      document.getElementById('modalSession').classList.add('hidden');
      nav.popTopViaUi();
    });

    window.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape') return;
      if (!document.getElementById('modalUnsaved').classList.contains('hidden')) {
        document.getElementById('btnUnsavedStay').click();
      } else if (!document.getElementById('modalCascade').classList.contains('hidden')) {
        state.pendingCascade = null;
        document.getElementById('modalCascade').classList.add('hidden');
        nav.popTopViaUi();
      } else if (!document.getElementById('modalSession').classList.contains('hidden')) {
        document.getElementById('btnSessionClose').click();
      } else if (!document.getElementById('modalPin').classList.contains('hidden')) {
        document.getElementById('btnPinCancel').click();
      }
    });
  }

  function registerServiceWorker() {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('./sw.js', { scope: './' }).then(function (reg) {
        setTimeout(function () {
          if (navigator.onLine === false) return;
          if (reg.active) {
            reg.update().catch(function () {});
          }
          if (navigator.serviceWorker.controller) {
            navigator.serviceWorker.controller.postMessage({ type: 'REFRESH_SHELL' });
          }
        }, 4500);
      }).catch(function () {});
    }
    if (navigator.storage && navigator.storage.persist) {
      navigator.storage.persist().catch(function () {});
    }
  }

  function setupPullToRefresh() {
    var indicator = document.getElementById('ptrIndicator');
    var label = document.getElementById('ptrText');
    var startY = 0;
    var pullDist = 0;
    var tracking = false;
    var refreshing = false;
    var THRESHOLD = 68;

    function isAnyModalOpen() {
      return !document.getElementById('modalPin').classList.contains('hidden') ||
        !document.getElementById('modalSession').classList.contains('hidden') ||
        !document.getElementById('modalCascade').classList.contains('hidden') ||
        !document.getElementById('modalUnsaved').classList.contains('hidden');
    }

    window.addEventListener('touchstart', function (e) {
      if (refreshing || state.view !== 'home' || isAnyModalOpen()) return;
      if (window.scrollY > 2 || !e.touches || e.touches.length !== 1) return;
      startY = e.touches[0].clientY;
      pullDist = 0;
      tracking = true;
    }, { passive: true });

    window.addEventListener('touchmove', function (e) {
      if (!tracking || refreshing || !e.touches || e.touches.length !== 1) return;
      var dy = e.touches[0].clientY - startY;
      if (dy <= 0) {
        if (pullDist > 0) {
          pullDist = 0;
          indicator.classList.remove('is-pulling');
          indicator.style.height = '0px';
        }
        return;
      }
      if (window.scrollY > 2) {
        tracking = false;
        return;
      }
      pullDist = Math.min(96, dy * 0.55);
      indicator.classList.add('is-pulling');
      indicator.style.height = Math.round(pullDist) + 'px';
      label.textContent = pullDist >= THRESHOLD ? 'Soltá para sincronizar' : 'Deslizá para actualizar';
    }, { passive: true });

    function finishPull() {
      if (!tracking) return;
      tracking = false;
      indicator.classList.remove('is-pulling');

      if (pullDist >= THRESHOLD && !refreshing) {
        refreshing = true;
        indicator.style.height = '';
        indicator.classList.add('is-loading');
        label.textContent = 'Actualizando...';

        var done = function () {
          refreshing = false;
          indicator.classList.remove('is-loading');
          indicator.style.height = '0px';
        };

        if (state.deviceToken) {
          runSync().then(function () {
            if (state.syncStatus === 'ok') {
              showToast('Productos actualizados', { type: 'success' });
            }
          }).finally(done);
        } else {
          renderHome();
          setTimeout(function () {
            showToast('Lista actualizada');
            done();
          }, 350);
        }
      } else {
        indicator.style.height = '0px';
      }
      pullDist = 0;
    }

    window.addEventListener('touchend', finishPull, { passive: true });
    window.addEventListener('touchcancel', finishPull, { passive: true });
  }

  function init() {
    loadLocalState();
    bindEvents();
    nav.init();
    setupPullToRefresh();
    registerServiceWorker();
    renderHome();

    if (state.deviceToken) {
      runSync();
    } else if (!state.localOnly) {
      setSyncPill('auth', 'Conectar planilla');
      openPinModal();
    } else {
      setSyncPill('offline', 'Modo local en este celu');
    }
  }

  window.addEventListener('DOMContentLoaded', init);
}());
