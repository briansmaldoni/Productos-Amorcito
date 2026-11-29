/**
 * Presupuesto Amorcito - Backend Google Apps Script
 * Almacenamiento en una unica pestana ("Productos") de Google Sheets.
 * Autenticacion fail-closed mediante APP_PIN en PropertiesService -> deviceToken (256-bit).
 */

var SHEET_NAME = 'Productos';
var HEADERS = [
  'id',
  'rev',
  'deleted',
  'updatedAt',
  'nombre',
  'cantidadLote',
  'costoUnitario',
  'precioVenta',
  'gananciaUnitaria',
  'inversionTotal',
  'beUnidades',
  'jsonData'
];

var MAX_PAYLOAD_BYTES = 512000;
var MAX_PRODUCT_JSON_CHARS = 40000;
var MAX_INSUMOS_PER_PRODUCT = 200;
var MAX_DEVICE_TOKENS = 10;
var TOMBSTONE_TTL_MS = 90 * 24 * 60 * 60 * 1000;

/**
 * Ejecutar manualmente una sola vez desde el editor de Apps Script
 * para autorizar permisos de Google Sheets y crear la planilla inicial.
 */
function autorizarPermisosYVerificar() {
  var ss = getSpreadsheet_();
  ensureProductosSheet_(ss);
  var props = PropertiesService.getScriptProperties();
  var hasPin = Boolean((props.getProperty('APP_PIN') || '').trim());
  return {
    spreadsheetId: ss.getId(),
    spreadsheetUrl: ss.getUrl(),
    appPinConfigured: hasPin
  };
}

function doGet() {
  return jsonResponse_({
    ok: true,
    service: 'Presupuesto Amorcito API',
    status: 'ready'
  });
}

function doPost(e) {
  try {
    if (!e || !e.postData || typeof e.postData.contents !== 'string') {
      return jsonResponse_({ ok: false, code: 'BAD_REQUEST', message: 'Falta el cuerpo de la solicitud.' });
    }
    if (e.postData.contents.length > MAX_PAYLOAD_BYTES) {
      return jsonResponse_({ ok: false, code: 'PAYLOAD_TOO_LARGE', message: 'El envio supera el tamano maximo permitido.' });
    }

    var payload;
    try {
      payload = JSON.parse(e.postData.contents);
    } catch (parseErr) {
      return jsonResponse_({ ok: false, code: 'INVALID_JSON', message: 'JSON invalido.' });
    }

    if (!payload || typeof payload !== 'object') {
      return jsonResponse_({ ok: false, code: 'BAD_REQUEST', message: 'Formato invalido.' });
    }

    var props = PropertiesService.getScriptProperties();
    var appPin = String(props.getProperty('APP_PIN') || '').trim();
    if (appPin.length < 4) {
      return jsonResponse_({
        ok: false,
        code: 'SERVER_PIN_NOT_CONFIGURED',
        message: 'Falta configurar APP_PIN en Propiedades de script de Apps Script.'
      });
    }

    var action = String(payload.action || '');
    if (action === 'auth') {
      return handleAuth_(payload, appPin, props);
    }
    if (action === 'sync') {
      return handleSync_(payload, appPin, props);
    }

    return jsonResponse_({ ok: false, code: 'UNKNOWN_ACTION', message: 'Accion no soportada.' });
  } catch (err) {
    return jsonResponse_({
      ok: false,
      code: 'INTERNAL_ERROR',
      message: err && err.message ? String(err.message) : 'Error interno del servidor.'
    });
  }
}

function handleAuth_(payload, appPin, props) {
  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    syncPinEpoch_(appPin, props);
    var pepper = getOrCreatePepper_(props);
    var candidatePin = typeof payload.pin === 'string' ? payload.pin.trim() : '';

    var sigCandidate = Utilities.computeHmacSha256Signature(candidatePin, pepper);
    var sigExpected = Utilities.computeHmacSha256Signature(appPin, pepper);

    if (!constantTimeBytesEqual_(sigCandidate, sigExpected)) {
      Utilities.sleep(1500);
      return jsonResponse_({
        ok: false,
        code: 'UNAUTHORIZED',
        message: 'Clave incorrecta.'
      });
    }

    var deviceToken = Utilities.getUuid() + '-' + Utilities.getUuid();
    var tokenHash = sha256Hex_(deviceToken);
    var hashes = readTokenHashes_(props);
    hashes.push(tokenHash);
    if (hashes.length > MAX_DEVICE_TOKENS) {
      hashes = hashes.slice(hashes.length - MAX_DEVICE_TOKENS);
    }
    props.setProperty('DEVICE_TOKEN_HASHES', JSON.stringify(hashes));

    var state = loadAllFromSheet_(props);
    return jsonResponse_({
      ok: true,
      deviceToken: deviceToken,
      serverRev: state.serverRev,
      products: state.products,
      spreadsheetUrl: state.spreadsheetUrl
    });
  } finally {
    lock.releaseLock();
  }
}

function handleSync_(payload, appPin, props) {
  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    syncPinEpoch_(appPin, props);
    var deviceToken = typeof payload.deviceToken === 'string' ? payload.deviceToken.trim() : '';
    if (!deviceToken || !isValidDeviceToken_(deviceToken, props)) {
      return jsonResponse_({
        ok: false,
        code: 'UNAUTHORIZED',
        message: 'Sesion vencida o clave cambiada. Volve a ingresar la clave.'
      });
    }

    var ss = getSpreadsheet_();
    var sheet = ensureProductosSheet_(ss);
    var current = readSheetState_(sheet, props);
    var serverRev = current.serverRev;
    var byId = current.byId;

    var changes = Array.isArray(payload.changes) ? payload.changes : [];
    var nowIso = new Date().toISOString();
    var mutated = false;

    for (var i = 0; i < changes.length; i++) {
      var incoming = sanitizeIncomingProduct_(changes[i]);
      if (!incoming) continue;

      var existing = byId[incoming.id] || null;
      if (existing && incoming.clientMutationId && existing.lastMutationId === incoming.clientMutationId) {
        continue;
      }

      if (!existing) {
        serverRev += 1;
        byId[incoming.id] = buildStoredRecord_(incoming, serverRev, nowIso, incoming.clientMutationId);
        mutated = true;
        continue;
      }

      var baseRev = toSafeInt_(changes[i].baseRev, 0);
      if (baseRev >= existing.rev || existing.deleted) {
        serverRev += 1;
        byId[incoming.id] = buildStoredRecord_(incoming, serverRev, nowIso, incoming.clientMutationId);
        mutated = true;
      } else {
        // Conflicto real entre dispositivos sin perdida de datos: conservar version del servidor y guardar copia
        if (!incoming.deleted) {
          serverRev += 1;
          var conflictCopy = JSON.parse(JSON.stringify(incoming));
          conflictCopy.id = Utilities.getUuid();
          conflictCopy.nombre = String(conflictCopy.nombre || 'Producto').slice(0, 90) + ' (Copia conflicto)';
          byId[conflictCopy.id] = buildStoredRecord_(conflictCopy, serverRev, nowIso, incoming.clientMutationId);
          mutated = true;
        }
      }
    }

    if (mutated) {
      writeSheetState_(sheet, byId, serverRev, props);
    }

    var resultList = mapToSortedProducts_(byId);
    return jsonResponse_({
      ok: true,
      serverRev: serverRev,
      products: resultList,
      spreadsheetUrl: ss.getUrl()
    });
  } finally {
    lock.releaseLock();
  }
}

function getSpreadsheet_() {
  var active = SpreadsheetApp.getActiveSpreadsheet();
  if (active) return active;

  var props = PropertiesService.getScriptProperties();
  var savedId = String(props.getProperty('SPREADSHEET_ID') || '').trim();
  if (savedId) {
    try {
      return SpreadsheetApp.openById(savedId);
    } catch (err) {
      // Si la planilla fue eliminada, se creara una nueva abajo
    }
  }

  var created = SpreadsheetApp.create('Presupuesto Amorcito - Datos');
  props.setProperty('SPREADSHEET_ID', created.getId());
  return created;
}

function ensureProductosSheet_(ss) {
  var sheet = ss.getSheetByName(SHEET_NAME);
  if (!sheet) {
    var sheets = ss.getSheets();
    if (sheets.length === 1 && sheets[0].getLastRow() === 0) {
      sheet = sheets[0];
      sheet.setName(SHEET_NAME);
    } else {
      sheet = ss.insertSheet(SHEET_NAME);
    }
  }

  if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, HEADERS.length).setValues([HEADERS]);
    sheet.setFrozenRows(1);
    sheet.getRange(1, 1, 1, HEADERS.length).setFontWeight('bold');
  } else {
    var currentHeaders = sheet.getRange(1, 1, 1, HEADERS.length).getValues()[0];
    var mismatch = false;
    for (var i = 0; i < HEADERS.length; i++) {
      if (String(currentHeaders[i] || '') !== HEADERS[i]) {
        mismatch = true;
        break;
      }
    }
    if (mismatch) {
      sheet.getRange(1, 1, 1, HEADERS.length).setValues([HEADERS]);
      sheet.setFrozenRows(1);
      sheet.getRange(1, 1, 1, HEADERS.length).setFontWeight('bold');
    }
  }

  return sheet;
}

function loadAllFromSheet_(props) {
  var ss = getSpreadsheet_();
  var sheet = ensureProductosSheet_(ss);
  var state = readSheetState_(sheet, props);
  return {
    serverRev: state.serverRev,
    products: mapToSortedProducts_(state.byId),
    spreadsheetUrl: ss.getUrl()
  };
}

function readSheetState_(sheet, props) {
  var lastRow = sheet.getLastRow();
  var byId = {};
  var maxRev = toSafeInt_(props.getProperty('SERVER_REV'), 0);

  if (lastRow >= 2) {
    var values = sheet.getRange(2, 1, lastRow - 1, HEADERS.length).getValues();
    for (var i = 0; i < values.length; i++) {
      var row = values[i];
      var id = String(row[0] || '').trim();
      var rawJson = String(row[11] || '').trim();
      if (!id || !rawJson) continue;

      try {
        var parsed = JSON.parse(rawJson);
        if (!parsed || typeof parsed !== 'object') continue;
        parsed.id = id;
        parsed.rev = toSafeInt_(row[1], toSafeInt_(parsed.rev, 1));
        parsed.deleted = Boolean(row[2] === true || row[2] === 'true' || row[2] === 'TRUE' || parsed.deleted);
        parsed.updatedAt = row[3] instanceof Date ? row[3].toISOString() : String(row[3] || parsed.updatedAt || '');
        if (parsed.rev > maxRev) maxRev = parsed.rev;
        byId[id] = parsed;
      } catch (err) {
        // Ignorar fila corrupta sin romper toda la sincronizacion
      }
    }
  }

  return { serverRev: maxRev, byId: byId };
}

function writeSheetState_(sheet, byId, serverRev, props) {
  var nowMs = Date.now();
  var keys = Object.keys(byId);
  var rows = [];

  for (var i = 0; i < keys.length; i++) {
    var rec = byId[keys[i]];
    if (!rec) continue;

    if (rec.deleted && rec.updatedAt) {
      var updatedMs = Date.parse(rec.updatedAt);
      if (isFinite(updatedMs) && (nowMs - updatedMs) > TOMBSTONE_TTL_MS) {
        continue;
      }
    }

    var metrics = computeSummaryMetrics_(rec);
    var canonicalJson = JSON.stringify(rec);
    if (canonicalJson.length > MAX_PRODUCT_JSON_CHARS) {
      throw new Error('Un producto supera el limite de tamano permitido en planilla.');
    }

    rows.push([
      String(rec.id),
      toSafeInt_(rec.rev, 1),
      Boolean(rec.deleted),
      String(rec.updatedAt || new Date().toISOString()),
      sanitizeSheetText_(rec.nombre || ''),
      toSafeNum_(rec.cantidadLote, 1),
      metrics.costoUnitario,
      toSafeNum_(rec.precioVenta, 0),
      metrics.gananciaUnitaria,
      metrics.inversionTotal,
      metrics.beUnidades,
      canonicalJson
    ]);
  }

  var existingLastRow = sheet.getLastRow();
  if (rows.length > 0) {
    // Formato texto plano '@' en columnas id, updatedAt, nombre y jsonData para evitar formulas y coercion
    sheet.getRange(2, 1, rows.length, 1).setNumberFormat('@');
    sheet.getRange(2, 4, rows.length, 2).setNumberFormat('@');
    sheet.getRange(2, 12, rows.length, 1).setNumberFormat('@');
    sheet.getRange(2, 1, rows.length, HEADERS.length).setValues(rows);
  }

  var targetLastRow = rows.length + 1;
  if (existingLastRow > targetLastRow) {
    sheet.getRange(targetLastRow + 1, 1, existingLastRow - targetLastRow, HEADERS.length).clearContent();
  }

  props.setProperty('SERVER_REV', String(serverRev));
}

function sanitizeIncomingProduct_(raw) {
  if (!raw || typeof raw !== 'object') return null;
  var id = String(raw.id || '').trim().slice(0, 80);
  if (!id) return null;

  var insumosRaw = Array.isArray(raw.insumos) ? raw.insumos.slice(0, MAX_INSUMOS_PER_PRODUCT) : [];
  var insumos = [];
  for (var i = 0; i < insumosRaw.length; i++) {
    var item = insumosRaw[i];
    if (!item || typeof item !== 'object') continue;
    var modo = item.modo === 'paquete' || item.modo === 'lote' ? item.modo : 'unidad';
    insumos.push({
      id: String(item.id || ('ins_' + i)).slice(0, 60),
      nombre: String(item.nombre || '').trim().slice(0, 120),
      modo: modo,
      precioCompra: toSafeNum_(item.precioCompra, 0),
      traeCantidad: toSafeNum_(item.traeCantidad, 1),
      unidadMedida: String(item.unidadMedida || 'g').slice(0, 12),
      usaCantidad: toSafeNum_(item.usaCantidad, 1)
    });
  }

  return {
    id: id,
    deleted: Boolean(raw.deleted),
    nombre: String(raw.nombre || '').trim().slice(0, 120),
    cantidadLote: Math.max(1, toSafeNum_(raw.cantidadLote, 1)),
    precioVenta: toSafeNum_(raw.precioVenta, 0),
    paquetesEnteros: raw.paquetesEnteros !== false,
    insumos: insumos,
    clientMutationId: String(raw.clientMutationId || '').slice(0, 80)
  };
}

function buildStoredRecord_(incoming, rev, nowIso, mutationId) {
  return {
    id: incoming.id,
    rev: rev,
    deleted: Boolean(incoming.deleted),
    updatedAt: nowIso,
    lastMutationId: mutationId || '',
    nombre: incoming.nombre,
    cantidadLote: incoming.cantidadLote,
    precioVenta: incoming.precioVenta,
    paquetesEnteros: incoming.paquetesEnteros,
    insumos: incoming.insumos
  };
}

function mapToSortedProducts_(byId) {
  var list = [];
  var keys = Object.keys(byId);
  for (var i = 0; i < keys.length; i++) {
    list.push(byId[keys[i]]);
  }
  list.sort(function (a, b) {
    return (b.rev || 0) - (a.rev || 0);
  });
  return list;
}

function computeSummaryMetrics_(prod) {
  var cantidad = Math.max(1, toSafeNum_(prod.cantidadLote, 1));
  var precioVenta = toSafeNum_(prod.precioVenta, 0);
  var costoUnitario = 0;
  var inversionProporcional = 0;
  var gruposPaquete = {};
  var inversionFija = 0;

  var insumos = Array.isArray(prod.insumos) ? prod.insumos : [];
  for (var i = 0; i < insumos.length; i++) {
    var m = insumos[i];
    if (m.modo === 'unidad') {
      var cu = toSafeNum_(m.precioCompra, 0) * toSafeNum_(m.usaCantidad, 1);
      costoUnitario += cu;
      inversionFija += cu * cantidad;
    } else if (m.modo === 'lote') {
      var cantL = toSafeNum_(m.usaCantidad, 1);
      var cl = toSafeNum_(m.precioCompra, 0) * (cantL > 0 ? cantL : 1);
      costoUnitario += cl / cantidad;
      inversionFija += cl;
    } else if (m.modo === 'paquete') {
      var pp = toSafeNum_(m.precioCompra, 0);
      var trae = toSafeNum_(m.traeCantidad, 0);
      var usa = toSafeNum_(m.usaCantidad, 0);
      if (trae > 0 && usa > 0) {
        costoUnitario += (pp / trae) * usa;
        var key = String(m.nombre || '').trim().toLowerCase() + '|' + String(m.unidadMedida || '') + '|' + trae + '|' + pp;
        if (!gruposPaquete[key]) {
          gruposPaquete[key] = { pp: pp, trae: trae, usaTotal: 0 };
        }
        gruposPaquete[key].usaTotal += usa;
      }
    }
  }

  inversionProporcional = costoUnitario * cantidad;
  var inversionPaquetes = inversionFija;
  var gKeys = Object.keys(gruposPaquete);
  for (var g = 0; g < gKeys.length; g++) {
    var grp = gruposPaquete[gKeys[g]];
    var paqNecesarios = Math.max(0, Math.ceil(((grp.usaTotal * cantidad) / grp.trae) - 1e-9));
    inversionPaquetes += paqNecesarios * grp.pp;
  }

  var inversionTotal = prod.paquetesEnteros !== false ? inversionPaquetes : inversionProporcional;
  var gananciaUnitaria = precioVenta - costoUnitario;
  var beUnidades = precioVenta > 0 ? Math.max(0, Math.ceil((inversionTotal / precioVenta) - 1e-9)) : 0;

  return {
    costoUnitario: Math.round(costoUnitario * 100) / 100,
    gananciaUnitaria: Math.round(gananciaUnitaria * 100) / 100,
    inversionTotal: Math.round(inversionTotal * 100) / 100,
    beUnidades: beUnidades
  };
}

function sanitizeSheetText_(val) {
  var str = String(val || '');
  if (/^[\s\u0000-\u001F]*[=+\-@]/.test(str)) {
    return "'" + str;
  }
  return str;
}

function toSafeNum_(val, fallback) {
  var n = Number(val);
  return typeof n === 'number' && isFinite(n) && n >= 0 ? n : fallback;
}

function toSafeInt_(val, fallback) {
  var n = parseInt(val, 10);
  return isFinite(n) && n >= 0 ? n : fallback;
}

function getOrCreatePepper_(props) {
  var pepper = String(props.getProperty('SERVER_PEPPER') || '');
  if (!pepper) {
    pepper = Utilities.getUuid() + '-' + Utilities.getUuid();
    props.setProperty('SERVER_PEPPER', pepper);
  }
  return pepper;
}

function syncPinEpoch_(appPin, props) {
  var pinHash = sha256Hex_(appPin);
  var prevHash = String(props.getProperty('LAST_PIN_HASH') || '');
  if (prevHash !== pinHash) {
    props.setProperty('LAST_PIN_HASH', pinHash);
    props.setProperty('DEVICE_TOKEN_HASHES', '[]');
  }
}

function readTokenHashes_(props) {
  try {
    var raw = props.getProperty('DEVICE_TOKEN_HASHES');
    var arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr : [];
  } catch (err) {
    return [];
  }
}

function isValidDeviceToken_(token, props) {
  var tokenHash = sha256Hex_(token);
  var hashes = readTokenHashes_(props);
  var matched = 0;
  for (var i = 0; i < hashes.length; i++) {
    if (constantTimeStringsEqual_(tokenHash, String(hashes[i] || ''))) {
      matched = 1;
    }
  }
  return matched === 1;
}

function sha256Hex_(text) {
  var digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(text || ''), Utilities.Charset.UTF_8);
  var out = '';
  for (var i = 0; i < digest.length; i++) {
    var b = (digest[i] + 256) % 256;
    out += (b < 16 ? '0' : '') + b.toString(16);
  }
  return out;
}

function constantTimeBytesEqual_(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  var diff = 0;
  for (var i = 0; i < a.length; i++) {
    diff |= (a[i] ^ b[i]);
  }
  return diff === 0;
}

function constantTimeStringsEqual_(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  var diff = 0;
  for (var i = 0; i < a.length; i++) {
    diff |= (a.charCodeAt(i) ^ b.charCodeAt(i));
  }
  return diff === 0;
}

function jsonResponse_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
