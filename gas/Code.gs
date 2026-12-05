/**
 * Presupuesto Amorcito - Backend Google Apps Script
 * Almacenamiento en una unica pestana ("Productos") de Google Sheets.
 * Autenticacion fail-closed mediante APP_PIN en PropertiesService -> deviceToken (HMAC + TTL).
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
var MAX_INSUMOS_PER_PRODUCT = 120;
var MAX_CHANGES_PER_SYNC = 100;
var MAX_TOTAL_PRODUCTS = 1000;
var MAX_DEVICE_TOKENS = 10;
var MAX_AUTH_FIELD_CHARS = 128;
var MAX_SAFE_NUM = 1e12;
var TOKEN_TTL_MS = 90 * 24 * 60 * 60 * 1000;
var TOMBSTONE_TTL_MS = 90 * 24 * 60 * 60 * 1000;
var AUTH_BACKOFF_SECS = [0, 0, 0, 5, 15, 60, 300, 900];
var PRODUCT_ID_REGEX = /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/;

/**
 * Ejecutar manualmente una sola vez desde el editor de Apps Script
 * para autorizar permisos de Google Sheets y crear la planilla inicial.
 */
function autorizarPermisosYVerificar() {
  var ss = getSpreadsheet_();
  ensureProductosSheet_(ss);
  var props = PropertiesService.getScriptProperties();
  var appPin = String(props.getProperty('APP_PIN') || '').trim();
  return {
    spreadsheetId: ss.getId(),
    spreadsheetUrl: ss.getUrl(),
    appPinConfigured: appPin.length >= 4,
    appPinStrongRecommended: appPin.length >= 8
  };
}

function doGet() {
  return jsonResponse_({
    ok: true,
    service: 'Presupuesto Amorcito API',
    status: 'ready'
  });
}

function utf8ByteLength_(str) {
  var s = String(str || '');
  if (typeof Utilities !== 'undefined' && typeof Utilities.newBlob === 'function') {
    try {
      return Utilities.newBlob(s).getBytes().length;
    } catch (e) {}
  }
  return s.length;
}

function doPost(e) {
  try {
    if (!e || !e.postData || typeof e.postData.contents !== 'string') {
      return jsonResponse_({ ok: false, code: 'BAD_REQUEST', message: 'Falta el cuerpo de la solicitud.' });
    }
    var rawContents = e.postData.contents;
    if (rawContents.length > MAX_PAYLOAD_BYTES || utf8ByteLength_(rawContents) > MAX_PAYLOAD_BYTES) {
      return jsonResponse_({ ok: false, code: 'PAYLOAD_TOO_LARGE', message: 'El envio supera el tamano maximo permitido.' });
    }

    var payload;
    try {
      payload = JSON.parse(rawContents);
    } catch (parseErr) {
      return jsonResponse_({ ok: false, code: 'INVALID_JSON', message: 'JSON invalido.' });
    }

    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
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
    if (action === 'logout') {
      return handleLogout_(payload, props);
    }

    return jsonResponse_({ ok: false, code: 'UNKNOWN_ACTION', message: 'Accion no soportada.' });
  } catch (err) {
    if (typeof console !== 'undefined' && typeof console.error === 'function') {
      console.error(err);
    }
    return jsonResponse_({
      ok: false,
      code: 'INTERNAL_ERROR',
      message: 'Error interno del servidor.'
    });
  }
}

function handleAuth_(payload, appPin, props) {
  var candidatePin = typeof payload.pin === 'string' ? payload.pin.trim() : '';
  if (!candidatePin || candidatePin.length > MAX_AUTH_FIELD_CHARS) {
    return jsonResponse_({
      ok: false,
      code: 'UNAUTHORIZED',
      message: 'Clave incorrecta.'
    });
  }

  var nowMs = Date.now();
  var lockUntil = toSafeInt_(props.getProperty('AUTH_LOCK_UNTIL'), 0);
  if (nowMs < lockUntil) {
    var waitSec = Math.max(1, Math.ceil((lockUntil - nowMs) / 1000));
    return jsonResponse_({
      ok: false,
      code: 'RATE_LIMITED',
      message: 'Demasiados intentos. Espera ' + waitSec + ' s antes de reintentar.',
      retryAfterSec: waitSec
    });
  }

  var pepper = getOrCreatePepper_(props);

  // Si APP_PIN fue rotado por el propietario, limpiar estado previo de tokens y bloqueos
  var expectedPinHash = hmacHex_(appPin, pepper);
  var prevPinHash = String(props.getProperty('LAST_PIN_HASH') || '');
  if (!constantTimeStringsEqual_(prevPinHash, expectedPinHash)) {
    var epochLock = LockService.getScriptLock();
    epochLock.waitLock(10000);
    try {
      syncPinEpoch_(appPin, pepper, props);
    } finally {
      epochLock.releaseLock();
    }
  }

  // Verificar HMAC del PIN fuera de ScriptLock para evitar inanicion de handleSync_
  var sigCandidate = Utilities.computeHmacSha256Signature(candidatePin, pepper, Utilities.Charset.UTF_8);
  var sigExpected = Utilities.computeHmacSha256Signature(appPin, pepper, Utilities.Charset.UTF_8);

  if (!constantTimeBytesEqual_(sigCandidate, sigExpected)) {
    var cooldownSec = 0;
    var failLock = LockService.getScriptLock();
    failLock.waitLock(5000);
    try {
      var failCount = toSafeInt_(props.getProperty('AUTH_FAIL_COUNT'), 0) + 1;
      props.setProperty('AUTH_FAIL_COUNT', String(failCount));
      var idx = Math.min(failCount - 1, AUTH_BACKOFF_SECS.length - 1);
      cooldownSec = AUTH_BACKOFF_SECS[idx];
      if (cooldownSec > 0) {
        props.setProperty('AUTH_LOCK_UNTIL', String(Date.now() + cooldownSec * 1000));
      }
    } finally {
      failLock.releaseLock();
    }

    if (cooldownSec === 0) {
      Utilities.sleep(1500);
      return jsonResponse_({
        ok: false,
        code: 'UNAUTHORIZED',
        message: 'Clave incorrecta.'
      });
    }
    return jsonResponse_({
      ok: false,
      code: 'RATE_LIMITED',
      message: 'Clave incorrecta. Espera ' + cooldownSec + ' s antes de reintentar.',
      retryAfterSec: cooldownSec
    });
  }

  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    var nowInside = Date.now();
    var lockUntilInside = toSafeInt_(props.getProperty('AUTH_LOCK_UNTIL'), 0);
    if (nowInside < lockUntilInside) {
      var remainSec = Math.max(1, Math.ceil((lockUntilInside - nowInside) / 1000));
      return jsonResponse_({
        ok: false,
        code: 'RATE_LIMITED',
        message: 'Demasiados intentos. Espera ' + remainSec + ' s antes de reintentar.',
        retryAfterSec: remainSec
      });
    }

    syncPinEpoch_(appPin, pepper, props);
    props.setProperty('AUTH_FAIL_COUNT', '0');
    props.setProperty('AUTH_LOCK_UNTIL', '0');

    var deviceToken = Utilities.getUuid() + '-' + Utilities.getUuid();
    var tokenHash = hmacHex_(deviceToken, pepper);
    var records = readTokenRecords_(props, nowInside);
    records.push({ h: tokenHash, exp: nowInside + TOKEN_TTL_MS });
    if (records.length > MAX_DEVICE_TOKENS) {
      records = records.slice(records.length - MAX_DEVICE_TOKENS);
    }
    props.setProperty('DEVICE_TOKEN_HASHES', JSON.stringify(records));

    var state = loadAllFromSheet_(props);
    return jsonResponse_({
      ok: true,
      deviceToken: deviceToken,
      serverRev: state.serverRev,
      products: state.products
    });
  } finally {
    lock.releaseLock();
  }
}

function handleLogout_(payload, props) {
  var deviceToken = typeof payload.deviceToken === 'string' ? payload.deviceToken.trim() : '';
  if (!deviceToken || deviceToken.length > MAX_AUTH_FIELD_CHARS) {
    return jsonResponse_({ ok: true });
  }

  var pepper = getPepperReadOnly_(props);
  if (!pepper) {
    return jsonResponse_({ ok: true });
  }

  var tokenHash = hmacHex_(deviceToken, pepper);
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var records = readTokenRecords_(props, Date.now());
    var remaining = [];
    for (var i = 0; i < records.length; i++) {
      if (!constantTimeStringsEqual_(tokenHash, records[i].h)) {
        remaining.push(records[i]);
      }
    }
    props.setProperty('DEVICE_TOKEN_HASHES', JSON.stringify(remaining));
    return jsonResponse_({ ok: true });
  } finally {
    lock.releaseLock();
  }
}

function handleSync_(payload, appPin, props) {
  // 1. Pre-validacion de token y epoca FUERA de ScriptLock
  var deviceToken = typeof payload.deviceToken === 'string' ? payload.deviceToken.trim() : '';
  if (!deviceToken || deviceToken.length > MAX_AUTH_FIELD_CHARS) {
    return jsonResponse_({
      ok: false,
      code: 'UNAUTHORIZED',
      message: 'Sesion vencida o clave cambiada. Volve a ingresar la clave.'
    });
  }

  var pepper = getPepperReadOnly_(props);
  if (!pepper) {
    return jsonResponse_({
      ok: false,
      code: 'UNAUTHORIZED',
      message: 'Sesion vencida o clave cambiada. Volve a ingresar la clave.'
    });
  }

  var expectedPinHash = hmacHex_(appPin, pepper);
  var prevPinHash = String(props.getProperty('LAST_PIN_HASH') || '');
  if (!constantTimeStringsEqual_(prevPinHash, expectedPinHash)) {
    var epochLock = LockService.getScriptLock();
    epochLock.waitLock(10000);
    try {
      syncPinEpoch_(appPin, pepper, props);
    } finally {
      epochLock.releaseLock();
    }
    return jsonResponse_({
      ok: false,
      code: 'UNAUTHORIZED',
      message: 'Sesion vencida o clave cambiada. Volve a ingresar la clave.'
    });
  }

  if (!isValidDeviceToken_(deviceToken, pepper, props, Date.now())) {
    return jsonResponse_({
      ok: false,
      code: 'UNAUTHORIZED',
      message: 'Sesion vencida o clave cambiada. Volve a ingresar la clave.'
    });
  }

  // 2. Validar tamano y forma de payload.changes FUERA de ScriptLock
  if (payload.changes !== undefined && !Array.isArray(payload.changes)) {
    return jsonResponse_({ ok: false, code: 'BAD_REQUEST', message: 'Formato de cambios invalido.' });
  }
  var rawChanges = Array.isArray(payload.changes) ? payload.changes : [];
  if (rawChanges.length > MAX_CHANGES_PER_SYNC) {
    return jsonResponse_({
      ok: false,
      code: 'TOO_MANY_CHANGES',
      message: 'Demasiados cambios en una sola sincronizacion (maximo ' + MAX_CHANGES_PER_SYNC + ').'
    });
  }

  var nowIsoPre = new Date().toISOString();
  var sanitizedChanges = [];
  for (var c = 0; c < rawChanges.length; c++) {
    var rawItem = rawChanges[c];
    if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) continue;

    var rawId = String(rawItem.id || '').trim();
    if (!rawId) continue;
    if (!PRODUCT_ID_REGEX.test(rawId)) {
      return jsonResponse_({
        ok: false,
        code: 'INVALID_PRODUCT_ID',
        message: 'Identificador de producto invalido.',
        invalidId: rawId.slice(0, 80)
      });
    }

    var sanitized = sanitizeIncomingProduct_(rawItem);
    if (!sanitized) continue;

    var probeJson = JSON.stringify(buildStoredRecord_(sanitized, 999999999, nowIsoPre, sanitized.clientMutationId));
    if (probeJson.length > MAX_PRODUCT_JSON_CHARS) {
      return jsonResponse_({
        ok: false,
        code: 'PRODUCT_TOO_LARGE',
        message: 'Un producto supera el limite de tamano permitido en planilla.',
        invalidId: sanitized.id
      });
    }

    sanitized.baseRev = toSafeInt_(rawItem.baseRev, 0);
    sanitizedChanges.push(sanitized);
  }

  // 3. Seccion critica bajo ScriptLock
  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    syncPinEpoch_(appPin, pepper, props);
    if (!isValidDeviceToken_(deviceToken, pepper, props, Date.now())) {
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
    var seenMutations = current.seenMutations;

    var nowIso = new Date().toISOString();
    var mutated = false;
    var activeCount = Object.keys(byId).length;

    for (var i = 0; i < sanitizedChanges.length; i++) {
      var incoming = sanitizedChanges[i];
      if (incoming.clientMutationId && seenMutations[incoming.clientMutationId]) {
        continue;
      }

      var existing = Object.prototype.hasOwnProperty.call(byId, incoming.id) ? byId[incoming.id] : null;
      if (!existing) {
        if (activeCount >= MAX_TOTAL_PRODUCTS) {
          return jsonResponse_({
            ok: false,
            code: 'STORAGE_LIMIT_REACHED',
            message: 'Se alcanzo el limite maximo de productos en la planilla.'
          });
        }
        serverRev += 1;
        byId[incoming.id] = buildStoredRecord_(incoming, serverRev, nowIso, incoming.clientMutationId);
        if (incoming.clientMutationId) seenMutations[incoming.clientMutationId] = true;
        activeCount += 1;
        mutated = true;
        continue;
      }

      if (incoming.baseRev >= existing.rev) {
        serverRev += 1;
        byId[incoming.id] = buildStoredRecord_(incoming, serverRev, nowIso, incoming.clientMutationId);
        if (incoming.clientMutationId) seenMutations[incoming.clientMutationId] = true;
        mutated = true;
      } else if (!incoming.deleted) {
        // Conflicto real sin perdida de datos ni resurreccion silenciosa de bajas
        if (activeCount >= MAX_TOTAL_PRODUCTS) {
          return jsonResponse_({
            ok: false,
            code: 'STORAGE_LIMIT_REACHED',
            message: 'Se alcanzo el limite maximo de productos en la planilla.'
          });
        }
        serverRev += 1;
        var conflictCopy = JSON.parse(JSON.stringify(incoming));
        conflictCopy.id = Utilities.getUuid();
        conflictCopy.nombre = String(conflictCopy.nombre || 'Producto').slice(0, 90) + ' (Copia conflicto)';
        byId[conflictCopy.id] = buildStoredRecord_(conflictCopy, serverRev, nowIso, incoming.clientMutationId);
        if (incoming.clientMutationId) seenMutations[incoming.clientMutationId] = true;
        activeCount += 1;
        mutated = true;
      }
    }

    if (mutated) {
      writeSheetState_(sheet, byId, serverRev, props);
    }

    var resultList = mapToSortedProducts_(byId);
    return jsonResponse_({
      ok: true,
      serverRev: serverRev,
      products: resultList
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
    // Fallar cerrado ante errores transitorios de Drive/Sheets sin crear ni pisar SPREADSHEET_ID
    return SpreadsheetApp.openById(savedId);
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
    products: mapToSortedProducts_(state.byId)
  };
}

function readSheetState_(sheet, props) {
  var lastRow = sheet.getLastRow();
  var byId = Object.create(null);
  var seenMutations = Object.create(null);
  var maxRev = toSafeInt_(props.getProperty('SERVER_REV'), 0);

  if (lastRow >= 2) {
    var values = sheet.getRange(2, 1, lastRow - 1, HEADERS.length).getValues();
    for (var i = 0; i < values.length; i++) {
      var row = values[i];
      var id = String(row[0] || '').trim();
      var rawJson = String(row[11] || '').trim();
      if (!id || !rawJson || !PRODUCT_ID_REGEX.test(id)) continue;

      try {
        var parsed = JSON.parse(rawJson);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
        parsed.id = id;
        parsed.rev = toSafeInt_(row[1], toSafeInt_(parsed.rev, 1));
        if (row[2] !== '' && row[2] !== null && row[2] !== undefined) {
          parsed.deleted = Boolean(row[2] === true || row[2] === 'true' || row[2] === 'TRUE');
        } else {
          parsed.deleted = Boolean(parsed.deleted);
        }
        parsed.updatedAt = row[3] instanceof Date ? row[3].toISOString() : String(row[3] || parsed.updatedAt || '');
        if (parsed.lastMutationId) {
          seenMutations[String(parsed.lastMutationId)] = true;
        }
        if (parsed.rev > maxRev) maxRev = parsed.rev;
        byId[id] = parsed;
      } catch (err) {
        // Ignorar fila corrupta sin romper toda la sincronizacion
      }
    }
  }

  return { serverRev: maxRev, byId: byId, seenMutations: seenMutations };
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
      throw new Error('PRODUCT_TOO_LARGE');
    }

    rows.push([
      sanitizeSheetText_(rec.id),
      toSafeInt_(rec.rev, 1),
      Boolean(rec.deleted),
      sanitizeSheetText_(rec.updatedAt || new Date().toISOString()),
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
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  var id = String(raw.id || '').trim();
  if (!PRODUCT_ID_REGEX.test(id)) return null;

  var insumosRaw = Array.isArray(raw.insumos) ? raw.insumos.slice(0, MAX_INSUMOS_PER_PRODUCT) : [];
  var insumos = [];
  for (var i = 0; i < insumosRaw.length; i++) {
    var item = insumosRaw[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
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
  var gruposPaquete = Object.create(null);
  var inversionFija = 0;

  var insumos = Array.isArray(prod.insumos) ? prod.insumos : [];
  for (var i = 0; i < insumos.length; i++) {
    var m = insumos[i];
    if (!m) continue;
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
      if (pp > 0 && trae > 0 && usa > 0) {
        costoUnitario += (pp / trae) * usa;
        var key = String(m.nombre || '').trim().replace(/\s+/g, ' ').toLowerCase() + '|' + String(m.unidadMedida || '') + '|' + trae + '|' + pp;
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
    var ratio = (grp.usaTotal * cantidad) / grp.trae;
    var paqNecesarios = isFinite(ratio) && ratio > 0 ? Math.max(0, Math.ceil(ratio - 1e-9)) : 0;
    inversionPaquetes += paqNecesarios * grp.pp;
  }

  var inversionTotal = prod.paquetesEnteros !== false ? inversionPaquetes : inversionProporcional;
  var gananciaUnitaria = precioVenta - costoUnitario;
  var rawBe = precioVenta > 0 && isFinite(inversionTotal) ? inversionTotal / precioVenta : 0;
  var beUnidades = precioVenta > 0 && isFinite(rawBe) ? Math.max(0, Math.ceil(rawBe - 1e-9)) : 0;

  return {
    costoUnitario: isFinite(costoUnitario) ? Math.round(costoUnitario * 100) / 100 : 0,
    gananciaUnitaria: isFinite(gananciaUnitaria) ? Math.round(gananciaUnitaria * 100) / 100 : 0,
    inversionTotal: isFinite(inversionTotal) ? Math.round(inversionTotal * 100) / 100 : 0,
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
  return typeof n === 'number' && isFinite(n) && n >= 0 && n <= MAX_SAFE_NUM ? n : fallback;
}

function toSafeInt_(val, fallback) {
  var n = parseInt(val, 10);
  return isFinite(n) && n >= 0 ? n : fallback;
}

function getPepperReadOnly_(props) {
  return String(props.getProperty('SERVER_PEPPER') || '');
}

function getOrCreatePepper_(props) {
  var pepper = getPepperReadOnly_(props);
  if (pepper) return pepper;

  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    pepper = getPepperReadOnly_(props);
    if (!pepper) {
      pepper = Utilities.getUuid() + '-' + Utilities.getUuid();
      props.setProperty('SERVER_PEPPER', pepper);
    }
    return pepper;
  } finally {
    lock.releaseLock();
  }
}

function syncPinEpoch_(appPin, pepper, props) {
  var pinHash = hmacHex_(appPin, pepper);
  var prevHash = String(props.getProperty('LAST_PIN_HASH') || '');
  if (!constantTimeStringsEqual_(prevHash, pinHash)) {
    props.setProperty('LAST_PIN_HASH', pinHash);
    props.setProperty('DEVICE_TOKEN_HASHES', '[]');
    props.setProperty('AUTH_FAIL_COUNT', '0');
    props.setProperty('AUTH_LOCK_UNTIL', '0');
    return true;
  }
  return false;
}

function readTokenRecords_(props, nowMs) {
  try {
    var raw = props.getProperty('DEVICE_TOKEN_HASHES');
    var arr = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(arr)) return [];
    var now = typeof nowMs === 'number' ? nowMs : Date.now();
    var out = [];
    for (var i = 0; i < arr.length; i++) {
      var item = arr[i];
      if (
        item &&
        typeof item === 'object' &&
        typeof item.h === 'string' &&
        item.h.length === 64 &&
        typeof item.exp === 'number' &&
        isFinite(item.exp) &&
        item.exp > now
      ) {
        out.push({ h: item.h, exp: item.exp });
      }
    }
    return out;
  } catch (err) {
    return [];
  }
}

function isValidDeviceToken_(token, pepper, props, nowMs) {
  if (typeof token !== 'string' || !token || token.length > MAX_AUTH_FIELD_CHARS || !pepper) {
    return false;
  }
  var tokenHash = hmacHex_(token, pepper);
  var records = readTokenRecords_(props, nowMs);
  var matched = 0;
  for (var i = 0; i < records.length; i++) {
    if (constantTimeStringsEqual_(tokenHash, records[i].h)) {
      matched = 1;
    }
  }
  return matched === 1;
}

function hmacHex_(text, key) {
  var sig = Utilities.computeHmacSha256Signature(String(text || ''), String(key || ''), Utilities.Charset.UTF_8);
  var out = '';
  for (var i = 0; i < sig.length; i++) {
    var b = (sig[i] + 256) % 256;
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
