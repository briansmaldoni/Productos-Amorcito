(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.CalcEngine = factory();
  }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var MAX_SAFE_NUM = 1e12;

  function ceilSafe(n) {
    if (typeof n !== 'number' || !isFinite(n) || n <= 0) return 0;
    return Math.max(0, Math.ceil(n - 1e-9));
  }

  function floorSafe(n) {
    if (typeof n !== 'number' || !isFinite(n) || n <= 0) return 0;
    return Math.max(0, Math.floor(n + 1e-9));
  }

  /**
   * Parsea numeros en formato argentino (es-AR) evitando errores 1.000x en decimales.
   * kind: 'money' | 'qty'
   */
  function parseNum(value, kind) {
    if (typeof value === 'number') {
      return isFinite(value) && value >= 0 && value <= MAX_SAFE_NUM ? value : 0;
    }
    if (value === null || value === undefined) return 0;

    var str = String(value).trim().replace(/\$/g, '').replace(/\s+/g, '');
    if (!str) return 0;

    var hasDot = str.indexOf('.') !== -1;
    var hasComma = str.indexOf(',') !== -1;

    if (hasDot && hasComma) {
      if (str.lastIndexOf(',') > str.lastIndexOf('.')) {
        str = str.replace(/\./g, '').replace(',', '.');
      } else {
        str = str.replace(/,/g, '');
      }
    } else if (hasComma) {
      var commaCount = (str.match(/,/g) || []).length;
      if (commaCount === 1) {
        str = str.replace(',', '.');
      } else {
        str = str.replace(/,/g, '');
      }
    } else if (hasDot) {
      var dotCount = (str.match(/\./g) || []).length;
      if (dotCount > 1) {
        str = str.replace(/\./g, '');
      } else if (/^0\./.test(str)) {
        // "0.500", "0.25" siempre decimal
      } else if (/^[1-9]\d{0,2}\.\d{3}$/.test(str)) {
        // Exactamente 3 digitos tras punto y entero != 0 (ej. "70.300" o "1.500") -> miles
        str = str.replace(/\./g, '');
      }
      // Otros casos ("1.5", "12.50") quedan como decimal
    }

    if (!/^\d+(\.\d+)?$/.test(str)) return 0;
    var num = parseFloat(str);
    return isFinite(num) && num >= 0 && num <= MAX_SAFE_NUM ? num : 0;
  }

  function hasAmbiguousQtyDot(raw) {
    var str = String(raw || '').trim().replace(/\s+/g, '');
    return /^[1-9]\d{0,2}\.\d{3}$/.test(str);
  }

  function formatEditableNum(num) {
    if (typeof num !== 'number' || !isFinite(num) || num === 0) return '';
    var rounded = Math.round(num * 1000) / 1000;
    return String(rounded).replace('.', ',');
  }

  /**
   * Formatea un input de dinero en vivo (es-AR: puntos de miles y coma decimal)
   * preservando la posicion exacta del cursor segun los caracteres significativos previos.
   */
  function formatMoneyInput(raw, cursorPos) {
    var str = String(raw || '');
    var pos = typeof cursorPos === 'number' && cursorPos >= 0 ? cursorPos : str.length;

    // Contar cuantos digitos o comas habia antes del cursor
    var sigBefore = 0;
    for (var i = 0; i < Math.min(pos, str.length); i++) {
      var ch = str.charAt(i);
      if ((ch >= '0' && ch <= '9') || ch === ',') sigBefore++;
    }

    // Limpiar dejando solo digitos y la primera coma decimal (si la hay)
    var cleaned = '';
    var seenComma = false;
    for (var j = 0; j < str.length; j++) {
      var c = str.charAt(j);
      if (c >= '0' && c <= '9') {
        cleaned += c;
      } else if (c === ',' && !seenComma) {
        cleaned += ',';
        seenComma = true;
      }
    }

    if (!cleaned) return { value: '', cursor: 0 };

    var parts = cleaned.split(',');
    var intPart = parts[0].replace(/^0+(?=\d)/, '');
    if (!intPart && seenComma) intPart = '0';
    var decPart = parts.length > 1 ? parts[1].slice(0, 2) : '';

    var formattedInt = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
    var formatted = seenComma ? (formattedInt + ',' + decPart) : formattedInt;

    // Recalcular cursor exacto
    var newCursor = 0;
    var count = 0;
    while (newCursor < formatted.length && count < sigBefore) {
      var fc = formatted.charAt(newCursor);
      if ((fc >= '0' && fc <= '9') || fc === ',') count++;
      newCursor++;
    }

    return { value: formatted, cursor: newCursor };
  }

  function formatMoney(num, allowDecimals) {
    if (typeof num !== 'number' || !isFinite(num)) return '$0';
    var isNeg = num < 0;
    var abs = Math.abs(num);
    var useDecimals = Boolean(allowDecimals) && abs < 1000 && Math.abs(abs - Math.round(abs)) > 0.005;
    var formatted = new Intl.NumberFormat('es-AR', {
      minimumFractionDigits: useDecimals ? 2 : 0,
      maximumFractionDigits: useDecimals ? 2 : 0
    }).format(useDecimals ? abs : Math.round(abs));
    return (isNeg ? '-$' : '$') + formatted;
  }

  function formatNumber(num, maxDec) {
    if (typeof num !== 'number' || !isFinite(num)) return '0';
    return new Intl.NumberFormat('es-AR', {
      minimumFractionDigits: 0,
      maximumFractionDigits: typeof maxDec === 'number' ? maxDec : 1
    }).format(num);
  }

  /**
   * Identidad exacta del insumo: respeta palabras y marcas distintas
   * ("Algodon" !== "Algodon verde"), normalizando mayusculas y espacios extras.
   */
  function normalizeInsumoKey(name) {
    return String(name || '').trim().replace(/\s+/g, ' ').toLowerCase();
  }

  /**
   * Texto normalizado para busqueda/autocompletado (sin tildes).
   */
  function normalizeSearchText(str) {
    return String(str || '')
      .trim()
      .replace(/\s+/g, ' ')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');
  }

  function calcInsumoUnitCost(insumo, cantidadLote) {
    if (!insumo) return 0;
    var precio = parseNum(insumo.precioCompra, 'money');
    if (precio <= 0) return 0;

    if (insumo.modo === 'unidad') {
      var cantU = parseNum(insumo.usaCantidad, 'qty');
      return precio * (cantU > 0 ? cantU : 0);
    }

    if (insumo.modo === 'lote') {
      var lote = parseNum(cantidadLote, 'qty');
      var cantComprada = parseNum(insumo.usaCantidad, 'qty');
      var totalGasto = precio * (cantComprada > 0 ? cantComprada : 1);
      return lote > 0 ? totalGasto / lote : 0;
    }

    if (insumo.modo === 'paquete') {
      var trae = parseNum(insumo.traeCantidad, 'qty');
      var usa = parseNum(insumo.usaCantidad, 'qty');
      if (trae <= 0 || usa <= 0) return 0;
      return (precio / trae) * usa;
    }

    return 0;
  }

  function calcInsumoYield(insumo) {
    if (!insumo || insumo.modo !== 'paquete') return null;
    var trae = parseNum(insumo.traeCantidad, 'qty');
    var usa = parseNum(insumo.usaCantidad, 'qty');
    if (trae <= 0 || usa <= 0) return null;
    var rinde = floorSafe(trae / usa);
    return rinde >= 1 ? rinde : 0;
  }

  function computeProductMetrics(product) {
    var cantidad = parseNum(product && product.cantidadLote, 'qty');
    var precioVenta = parseNum(product && product.precioVenta, 'money');
    var insumos = Array.isArray(product && product.insumos) ? product.insumos : [];
    var paquetesEnteros = !product || product.paquetesEnteros !== false;

    var costoUnitario = 0;
    var inversionFija = 0;
    var hasPaquete = false;
    var gruposPaquete = Object.create(null);
    var limitingYield = null;
    var limitingName = '';

    for (var i = 0; i < insumos.length; i++) {
      var item = insumos[i];
      if (!item) continue;
      var unitCost = calcInsumoUnitCost(item, cantidad > 0 ? cantidad : 1);
      costoUnitario += unitCost;

      if (item.modo === 'unidad' && cantidad > 0) {
        inversionFija += unitCost * cantidad;
      } else if (item.modo === 'lote') {
        var cantComp = parseNum(item.usaCantidad, 'qty');
        inversionFija += parseNum(item.precioCompra, 'money') * (cantComp > 0 ? cantComp : 1);
      } else if (item.modo === 'paquete') {
        hasPaquete = true;
        var pp = parseNum(item.precioCompra, 'money');
        var trae = parseNum(item.traeCantidad, 'qty');
        var usa = parseNum(item.usaCantidad, 'qty');
        if (trae > 0 && usa > 0) {
          var rinde = floorSafe(trae / usa);
          if (rinde >= 1 && (limitingYield === null || rinde < limitingYield)) {
            limitingYield = rinde;
            limitingName = String(item.nombre || '').trim() || 'el paquete';
          }
          if (pp > 0 && cantidad > 0) {
            var matKey = normalizeInsumoKey(item.nombre) + '|' + String(item.unidadMedida || 'g') + '|' + trae + '|' + pp;
            if (!gruposPaquete[matKey]) {
              gruposPaquete[matKey] = {
                nombre: String(item.nombre || '').trim() || 'Paquete',
                pp: pp,
                trae: trae,
                usaTotal: 0
              };
            }
            gruposPaquete[matKey].usaTotal += usa;
          }
        }
      }
    }

    var inversionProporcional = cantidad > 0 ? costoUnitario * cantidad : 0;
    var inversionPaquetes = inversionFija;
    var paquetesInfo = [];
    var gKeys = Object.keys(gruposPaquete);

    for (var g = 0; g < gKeys.length; g++) {
      var grp = gruposPaquete[gKeys[g]];
      var paqNecesarios = ceilSafe((grp.usaTotal * cantidad) / grp.trae);
      inversionPaquetes += paqNecesarios * grp.pp;
      paquetesInfo.push(paqNecesarios + ' paq. de ' + grp.nombre);
    }

    var inversionTotal = (hasPaquete && paquetesEnteros) ? inversionPaquetes : inversionProporcional;
    var valid = costoUnitario > 0 && cantidad > 0 && precioVenta > 0;

    var gananciaUnitaria = precioVenta - costoUnitario;
    var pctSobreCosto = costoUnitario > 0 ? (gananciaUnitaria / costoUnitario) * 100 : 0;
    var recaudacionTotal = precioVenta * cantidad;
    var gananciaNetaLote = recaudacionTotal - inversionTotal;
    var beExacto = precioVenta > 0 ? inversionTotal / precioVenta : 0;
    var beUnidades = precioVenta > 0 ? ceilSafe(beExacto) : 0;
    var desdeProducto = beUnidades + 1;
    var sobranteMaterialValor = Math.max(0, inversionTotal - inversionProporcional);

    return {
      valid: valid,
      hasCosts: costoUnitario > 0,
      hasPaquete: hasPaquete,
      paquetesEnteros: paquetesEnteros,
      cantidad: cantidad,
      precioVenta: precioVenta,
      costoUnitario: costoUnitario,
      gananciaUnitaria: gananciaUnitaria,
      pctSobreCosto: pctSobreCosto,
      inversionTotal: inversionTotal,
      inversionProporcional: inversionProporcional,
      recaudacionTotal: recaudacionTotal,
      gananciaNetaLote: gananciaNetaLote,
      beExacto: beExacto,
      beUnidades: beUnidades,
      desdeProducto: desdeProducto,
      paquetesInfo: paquetesInfo,
      sobranteMaterialValor: sobranteMaterialValor,
      limitingYield: limitingYield,
      limitingName: limitingName
    };
  }

  function roundPracticalPrice(val) {
    if (!isFinite(val) || val <= 0) return 0;
    var step = val >= 1000 ? 100 : (val >= 200 ? 50 : 10);
    return Math.max(step, Math.round(val / step) * step);
  }

  function buildSuggestedPrices(costoUnitario) {
    if (!isFinite(costoUnitario) || costoUnitario <= 0) return [];
    var presets = [
      { label: '+50%', mult: 1.5 },
      { label: 'x2', mult: 2 },
      { label: 'x2,5', mult: 2.5 },
      { label: 'x3', mult: 3 }
    ];
    var seen = Object.create(null);
    var out = [];
    for (var i = 0; i < presets.length; i++) {
      var price = roundPracticalPrice(costoUnitario * presets[i].mult);
      if (price > costoUnitario && !seen[price]) {
        seen[price] = true;
        out.push({ label: presets[i].label, price: price });
      }
    }
    return out;
  }

  function buildPriceComparisons(metrics) {
    if (!metrics || !metrics.valid) return [];
    var step = metrics.precioVenta >= 500 ? 100 : 10;
    var roundToStep = function (val) {
      return Math.max(step, Math.round(val / step) * step);
    };

    var candidates = [
      { label: '-15%', price: roundToStep(metrics.precioVenta * 0.85), isCurrent: false },
      { label: 'Actual', price: metrics.precioVenta, isCurrent: true },
      { label: '+15%', price: roundToStep(metrics.precioVenta * 1.15), isCurrent: false },
      { label: '+30%', price: roundToStep(metrics.precioVenta * 1.3), isCurrent: false }
    ];

    var seen = Object.create(null);
    seen[metrics.precioVenta] = true;
    var unique = [];

    for (var i = 0; i < candidates.length; i++) {
      var item = candidates[i];
      if (item.isCurrent) {
        unique.push(item);
      } else {
        var p = item.price;
        if (seen[p]) {
          p = item.label.indexOf('-') === 0 ? Math.max(step, p - step) : p + step;
        }
        if (!seen[p] && p > 0) {
          seen[p] = true;
          unique.push({ label: item.label, price: p, isCurrent: false });
        }
      }
    }

    unique.sort(function (a, b) { return a.price - b.price; });

    return unique.map(function (row) {
      var gainUnit = row.price - metrics.costoUnitario;
      var beUnits = ceilSafe(metrics.inversionTotal / row.price);
      var batchProfit = (row.price * metrics.cantidad) - metrics.inversionTotal;
      return {
        label: row.label,
        price: row.price,
        isCurrent: row.isCurrent,
        gainUnit: gainUnit,
        beUnits: beUnits,
        batchProfit: batchProfit
      };
    });
  }

  /**
   * Deriva el catalogo de autocompletado desde los productos activos ordenados por rev DESC.
   * Respeta nombres/marcas distintas ("Algodon" vs "Algodon verde").
   */
  function deriveInsumoCatalog(products) {
    var sorted = (Array.isArray(products) ? products : [])
      .filter(function (p) { return p && !p.deleted; })
      .slice()
      .sort(function (a, b) {
        var revDiff = (b.rev || 0) - (a.rev || 0);
        if (revDiff !== 0) return revDiff;
        return String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''));
      });

    var map = Object.create(null);
    var order = [];

    for (var i = 0; i < sorted.length; i++) {
      var prod = sorted[i];
      var insumos = Array.isArray(prod.insumos) ? prod.insumos : [];
      for (var j = 0; j < insumos.length; j++) {
        var ins = insumos[j];
        var key = normalizeInsumoKey(ins && ins.nombre);
        if (!key) continue;
        if (!map[key]) {
          var precio = parseNum(ins.precioCompra, 'money');
          if (precio <= 0) continue;
          var entry = {
            key: key,
            searchKey: normalizeSearchText(ins.nombre),
            nombre: String(ins.nombre).trim().replace(/\s+/g, ' '),
            modo: ins.modo === 'paquete' || ins.modo === 'lote' ? ins.modo : 'unidad',
            precioCompra: precio,
            traeCantidad: parseNum(ins.traeCantidad, 'qty') || 1,
            unidadMedida: String(ins.unidadMedida || 'g'),
            usaCantidad: parseNum(ins.usaCantidad, 'qty') || 1,
            fromProduct: String(prod.nombre || '').trim()
          };
          map[key] = entry;
          order.push(entry);
        }
      }
    }

    return order;
  }

  /**
   * Detecta insumos del borrador cuyo precio o tamano de paquete cambio respecto a otros
   * productos activos con el mismo nombre exacto y mismo modo/unidad.
   */
  function findCascadeAffectedProducts(savedProducts, draftProduct) {
    var activeOthers = (Array.isArray(savedProducts) ? savedProducts : [])
      .filter(function (p) { return p && !p.deleted && p.id !== draftProduct.id; });

    if (activeOthers.length === 0) return { changes: [], affectedProductIds: [], affectedProductNames: [] };

    var draftInsumos = Array.isArray(draftProduct.insumos) ? draftProduct.insumos : [];
    var changesByKey = Object.create(null);

    for (var i = 0; i < draftInsumos.length; i++) {
      var dIns = draftInsumos[i];
      var key = normalizeInsumoKey(dIns && dIns.nombre);
      if (!key) continue;
      var modo = dIns.modo === 'paquete' || dIns.modo === 'lote' ? dIns.modo : 'unidad';
      if (modo === 'lote') continue; // Gasto fijo de un lote especifico no se propaga

      var dPrecio = parseNum(dIns.precioCompra, 'money');
      var dTrae = modo === 'paquete' ? parseNum(dIns.traeCantidad, 'qty') : 1;
      var dUnidad = modo === 'paquete' ? String(dIns.unidadMedida || 'g') : 'u';
      if (dPrecio <= 0 || (modo === 'paquete' && dTrae <= 0)) continue;

      for (var pIdx = 0; pIdx < activeOthers.length; pIdx++) {
        var other = activeOthers[pIdx];
        var otherIns = Array.isArray(other.insumos) ? other.insumos : [];
        for (var j = 0; j < otherIns.length; j++) {
          var oIns = otherIns[j];
          if (normalizeInsumoKey(oIns && oIns.nombre) !== key) continue;
          if (oIns.modo !== modo) continue;
          if (modo === 'paquete' && String(oIns.unidadMedida || 'g') !== dUnidad) continue;

          var oPrecio = parseNum(oIns.precioCompra, 'money');
          var oTrae = modo === 'paquete' ? parseNum(oIns.traeCantidad, 'qty') : 1;
          var diffPrecio = Math.abs(oPrecio - dPrecio) > 0.005;
          var diffTrae = modo === 'paquete' && Math.abs(oTrae - dTrae) > 0.005;

          if (diffPrecio || diffTrae) {
            var changeKey = key + '|' + modo + '|' + dUnidad;
            if (!changesByKey[changeKey]) {
              changesByKey[changeKey] = {
                key: key,
                nombre: String(dIns.nombre).trim(),
                modo: modo,
                unidadMedida: dUnidad,
                precioCompra: dPrecio,
                traeCantidad: dTrae,
                productIds: Object.create(null),
                productNames: Object.create(null)
              };
            }
            changesByKey[changeKey].productIds[other.id] = true;
            changesByKey[changeKey].productNames[other.nombre || 'Sin nombre'] = true;
          }
        }
      }
    }

    var changes = [];
    var allProdIds = Object.create(null);
    var allProdNames = Object.create(null);
    var cKeys = Object.keys(changesByKey);

    for (var k = 0; k < cKeys.length; k++) {
      var ch = changesByKey[cKeys[k]];
      var pIds = Object.keys(ch.productIds);
      var pNames = Object.keys(ch.productNames);
      for (var x = 0; x < pIds.length; x++) allProdIds[pIds[x]] = true;
      for (var y = 0; y < pNames.length; y++) allProdNames[pNames[y]] = true;
      changes.push({
        key: ch.key,
        nombre: ch.nombre,
        modo: ch.modo,
        unidadMedida: ch.unidadMedida,
        precioCompra: ch.precioCompra,
        traeCantidad: ch.traeCantidad,
        affectedCount: pIds.length
      });
    }

    return {
      changes: changes,
      affectedProductIds: Object.keys(allProdIds),
      affectedProductNames: Object.keys(allProdNames)
    };
  }

  return {
    ceilSafe: ceilSafe,
    floorSafe: floorSafe,
    parseNum: parseNum,
    hasAmbiguousQtyDot: hasAmbiguousQtyDot,
    formatEditableNum: formatEditableNum,
    formatMoneyInput: formatMoneyInput,
    formatMoney: formatMoney,
    formatNumber: formatNumber,
    normalizeInsumoKey: normalizeInsumoKey,
    normalizeSearchText: normalizeSearchText,
    calcInsumoUnitCost: calcInsumoUnitCost,
    calcInsumoYield: calcInsumoYield,
    computeProductMetrics: computeProductMetrics,
    roundPracticalPrice: roundPracticalPrice,
    buildSuggestedPrices: buildSuggestedPrices,
    buildPriceComparisons: buildPriceComparisons,
    deriveInsumoCatalog: deriveInsumoCatalog,
    findCascadeAffectedProducts: findCascadeAffectedProducts
  };
}));
