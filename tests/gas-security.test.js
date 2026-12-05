const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');

const CODE_GS_PATH = path.join(__dirname, '..', 'gas', 'Code.gs');
const CODE_GS_SRC = fs.readFileSync(CODE_GS_PATH, 'utf8');

function createGasHarness(options = {}) {
  let nowMs = options.initialNowMs || 1764900000000;
  const propsStore = Object.assign({ APP_PIN: options.appPin ?? 'Familia2026!' }, options.initialProps || {});
  const sheetRows = options.initialRows ? options.initialRows.map((r) => r.slice()) : [];
  let lockHeld = false;
  let sleepEvents = [];
  let syncLockChecks = [];
  let openByIdError = options.openByIdError || null;
  let createdSpreadsheets = 0;

  function makeRange(startRow, startCol, numRows, numCols) {
    return {
      setValues(vals) {
        for (let r = 0; r < vals.length; r++) {
          const idx = startRow - 1 + r;
          if (!sheetRows[idx]) sheetRows[idx] = new Array(12).fill('');
          for (let c = 0; c < vals[r].length; c++) {
            sheetRows[idx][startCol - 1 + c] = vals[r][c];
          }
        }
      },
      getValues() {
        const out = [];
        for (let r = 0; r < numRows; r++) {
          const idx = startRow - 1 + r;
          const row = sheetRows[idx] ? sheetRows[idx].slice(startCol - 1, startCol - 1 + numCols) : new Array(numCols).fill('');
          out.push(row);
        }
        return out;
      },
      setNumberFormat() {},
      setFontWeight() {},
      clearContent() {
        for (let r = 0; r < numRows; r++) {
          const idx = startRow - 1 + r;
          if (sheetRows[idx]) {
            for (let c = 0; c < numCols; c++) {
              sheetRows[idx][startCol - 1 + c] = '';
            }
          }
        }
        while (sheetRows.length > 0 && sheetRows[sheetRows.length - 1].every((v) => v === '')) {
          sheetRows.pop();
        }
      }
    };
  }

  const fakeSheet = {
    getName() { return 'Productos'; },
    setName() {},
    getLastRow() { return sheetRows.length; },
    setFrozenRows() {},
    getRange: makeRange
  };

  const fakeSpreadsheet = {
    getId() { return propsStore.SPREADSHEET_ID || 'sheet-default-id'; },
    getUrl() { return 'https://docs.google.com/spreadsheets/d/secret-sheet-id/edit'; },
    getSheetByName(name) { return name === 'Productos' ? fakeSheet : null; },
    getSheets() { return [fakeSheet]; },
    insertSheet() { return fakeSheet; }
  };

  class MockDate extends Date {
    constructor(...args) {
      if (args.length === 0) super(nowMs);
      else super(...args);
    }
    static now() { return nowMs; }
  }

  const context = {
    Date: MockDate,
    console: { error() {}, log() {} },
    PropertiesService: {
      getScriptProperties() {
        return {
          getProperty(k) { return Object.prototype.hasOwnProperty.call(propsStore, k) ? propsStore[k] : null; },
          setProperty(k, v) { propsStore[k] = String(v); }
        };
      }
    },
    LockService: {
      getScriptLock() {
        return {
          waitLock() {
            syncLockChecks.push({ heldBefore: lockHeld });
            lockHeld = true;
          },
          releaseLock() {
            lockHeld = false;
          }
        };
      }
    },
    Utilities: {
      Charset: { UTF_8: 'UTF_8' },
      getUuid() { return crypto.randomUUID(); },
      sleep(ms) {
        sleepEvents.push({ ms, lockHeld });
      },
      newBlob(str) {
        const buf = Buffer.from(String(str), 'utf8');
        return { getBytes() { return Array.from(buf); } };
      },
      computeHmacSha256Signature(text, key) {
        const buf = crypto.createHmac('sha256', Buffer.from(String(key), 'utf8'))
          .update(Buffer.from(String(text), 'utf8'))
          .digest();
        return Array.from(buf, (b) => (b > 127 ? b - 256 : b));
      }
    },
    SpreadsheetApp: {
      getActiveSpreadsheet() { return options.bound ? fakeSpreadsheet : null; },
      openById() {
        if (openByIdError) throw openByIdError;
        return fakeSpreadsheet;
      },
      create() {
        createdSpreadsheets += 1;
        return {
          getId() { return 'created-sheet-' + createdSpreadsheets; },
          getUrl() { return 'https://docs.google.com/spreadsheets/d/created'; },
          getSheetByName() { return fakeSheet; },
          getSheets() { return [fakeSheet]; },
          insertSheet() { return fakeSheet; }
        };
      }
    },
    ContentService: {
      MimeType: { JSON: 'application/json' },
      createTextOutput(txt) {
        return {
          _txt: txt,
          setMimeType() { return this; },
          getContent() { return this._txt; }
        };
      }
    }
  };

  vm.runInNewContext(CODE_GS_SRC, context, { filename: 'Code.gs' });

  function post(bodyObj) {
    const res = context.doPost({ postData: { contents: JSON.stringify(bodyObj) } });
    return JSON.parse(res.getContent());
  }

  return {
    post,
    propsStore,
    sheetRows,
    get sleepEvents() { return sleepEvents; },
    get lockCallsCount() { return syncLockChecks.length; },
    resetCounters() {
      sleepEvents = [];
      syncLockChecks = [];
    },
    advanceMs(ms) { nowMs += ms; },
    setOpenByIdError(err) { openByIdError = err; },
    get createdSpreadsheets() { return createdSpreadsheets; },
    context
  };
}

test('GAS auth ejecuta sleep fuera de ScriptLock y aplica backoff progresivo sin bloquear sync', () => {
  const g = createGasHarness({ appPin: 'MiClaveSegura99' });

  // 3 intentos fallidos -> sleep(1500) siempre fuera del ScriptLock
  for (let i = 0; i < 3; i++) {
    const r = g.post({ action: 'auth', pin: 'incorrecta' });
    assert.equal(r.ok, false);
    assert.equal(r.code, 'UNAUTHORIZED');
  }
  assert.equal(g.sleepEvents.length, 3);
  assert.ok(g.sleepEvents.every((ev) => ev.lockHeld === false), 'sleep nunca debe correr con ScriptLock retenido');

  // 4to intento entra en cooldown (5s) -> devuelve RATE_LIMITED inmediato sin dormir
  const r4 = g.post({ action: 'auth', pin: 'incorrecta' });
  assert.equal(r4.ok, false);
  assert.equal(r4.code, 'RATE_LIMITED');
  assert.equal(r4.retryAfterSec, 5);
  assert.equal(g.sleepEvents.length, 3);

  // Llamada en cooldown retorna RATE_LIMITED sin tomar ningun lock (0 lockCalls)
  g.resetCounters();
  const rBlocked = g.post({ action: 'auth', pin: 'MiClaveSegura99' });
  assert.equal(rBlocked.code, 'RATE_LIMITED');
  assert.equal(g.lockCallsCount, 0);

  // Despues de esperar el cooldown, el PIN correcto funciona y resetea contador
  g.advanceMs(6000);
  const authOk = g.post({ action: 'auth', pin: 'MiClaveSegura99' });
  assert.equal(authOk.ok, true);
  assert.ok(authOk.deviceToken);
  assert.equal('spreadsheetUrl' in authOk, false);
  assert.equal(g.propsStore.AUTH_FAIL_COUNT, '0');
});

test('GAS sync valida deviceToken fuera de ScriptLock, soporta logout y expira TTL de 90 dias', () => {
  const g = createGasHarness();
  const auth1 = g.post({ action: 'auth', pin: 'Familia2026!' });
  const auth2 = g.post({ action: 'auth', pin: 'Familia2026!' });
  assert.equal(auth1.ok, true);
  assert.equal(auth2.ok, true);

  // Token invalido rechaza sin adquirir ScriptLock
  g.resetCounters();
  const badSync = g.post({ action: 'sync', deviceToken: 'token-falso', changes: [] });
  assert.equal(badSync.ok, false);
  assert.equal(badSync.code, 'UNAUTHORIZED');
  assert.equal(g.lockCallsCount, 0);

  // Logout revoca solo auth1 y mantiene vigente auth2
  const out = g.post({ action: 'logout', deviceToken: auth1.deviceToken });
  assert.equal(out.ok, true);
  assert.equal(g.post({ action: 'sync', deviceToken: auth1.deviceToken, changes: [] }).code, 'UNAUTHORIZED');
  const sync2 = g.post({ action: 'sync', deviceToken: auth2.deviceToken, changes: [] });
  assert.equal(sync2.ok, true);
  assert.equal('spreadsheetUrl' in sync2, false);

  // Despues de >90 dias, auth2 expira automaticamente
  g.advanceMs(91 * 24 * 60 * 60 * 1000);
  assert.equal(g.post({ action: 'sync', deviceToken: auth2.deviceToken, changes: [] }).code, 'UNAUTHORIZED');
});

test('GAS sync valida ID seguro, limites de tamano/lote y acota numeros a 1e12', () => {
  const g = createGasHarness();
  const { deviceToken } = g.post({ action: 'auth', pin: 'Familia2026!' });

  // Rechaza IDs con prefijos de formula o __proto__
  for (const badId of ['=1+1', '-cmd', '@SUM(A1)', '__proto__']) {
    const res = g.post({
      action: 'sync',
      deviceToken,
      changes: [{ id: badId, nombre: 'Malo', cantidadLote: 1, precioVenta: 100, insumos: [] }]
    });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'INVALID_PRODUCT_ID');
  }

  // Con MAX_INSUMOS_PER_PRODUCT=120 y escapes JSON (comillas), puede superar 40000 chars: se rechaza antes de mutar la planilla
  const hugeInsumos = Array.from({ length: 120 }, (_, i) => ({
    id: 'i' + i + '_'.repeat(10) + '"'.repeat(48),
    nombre: 'Insumo ' + i + ' ' + '"'.repeat(110),
    modo: 'paquete',
    precioCompra: 1000,
    traeCantidad: 100,
    unidadMedida: 'g',
    usaCantidad: 10
  }));
  const tooLarge = g.post({
    action: 'sync',
    deviceToken,
    changes: [{ id: 'prod-1', nombre: 'Grande', cantidadLote: 1, precioVenta: 100, insumos: hugeInsumos }]
  });
  assert.equal(tooLarge.ok, false);
  assert.equal(tooLarge.code, 'PRODUCT_TOO_LARGE');

  // Rechaza lotes con mas de 100 cambios
  const tooMany = g.post({
    action: 'sync',
    deviceToken,
    changes: Array.from({ length: 101 }, (_, i) => ({ id: 'p' + i, nombre: 'P', insumos: [] }))
  });
  assert.equal(tooMany.ok, false);
  assert.equal(tooMany.code, 'TOO_MANY_CHANGES');

  // Numeros > 1e12 se acotan al fallback sin producir Infinity/NaN en planilla
  const bigNum = g.post({
    action: 'sync',
    deviceToken,
    changes: [{
      id: 'prod-num',
      baseRev: 0,
      nombre: '=FormulaEnNombre',
      cantidadLote: 2,
      precioVenta: 1e308,
      insumos: [{ id: 'i1', nombre: 'Algodon', modo: 'paquete', precioCompra: 0, traeCantidad: 1e-300, usaCantidad: 1e300 }]
    }]
  });
  assert.equal(bigNum.ok, true);
  const dataRow = g.sheetRows[1];
  assert.equal(dataRow[4], "'=FormulaEnNombre");
  assert.ok(Number.isFinite(dataRow[6]) && Number.isFinite(dataRow[8]) && Number.isFinite(dataRow[9]));
});

test('GAS getSpreadsheet_ falla cerrado sin pisar SPREADSHEET_ID y oculta err.message', () => {
  const g = createGasHarness({ initialProps: { SPREADSHEET_ID: 'existing-sheet-123' } });
  const { deviceToken } = g.post({ action: 'auth', pin: 'Familia2026!' });

  g.setOpenByIdError(new Error('Drive transient 503 for /d/secret-internal-path'));
  const syncFail = g.post({ action: 'sync', deviceToken, changes: [] });
  assert.equal(syncFail.ok, false);
  assert.equal(syncFail.code, 'INTERNAL_ERROR');
  assert.equal(syncFail.message, 'Error interno del servidor.');
  assert.equal(g.propsStore.SPREADSHEET_ID, 'existing-sheet-123');
  assert.equal(g.createdSpreadsheets, 0);
});

test('GAS handleSync deduplica reintentos de conflicto y no resucita bajas con baseRev viejo', () => {
  const g = createGasHarness();
  const { deviceToken } = g.post({ action: 'auth', pin: 'Familia2026!' });

  // Dispositivo A crea prod-a (rev=1)
  const s1 = g.post({
    action: 'sync',
    deviceToken,
    changes: [{ id: 'prod-a', baseRev: 0, clientMutationId: 'm1', nombre: 'Original', cantidadLote: 1, precioVenta: 100, insumos: [] }]
  });
  assert.equal(s1.ok, true);
  assert.equal(s1.products[0].rev, 1);

  // Dispositivo A actualiza prod-a (rev=2)
  const s2 = g.post({
    action: 'sync',
    deviceToken,
    changes: [{ id: 'prod-a', baseRev: 1, clientMutationId: 'm2', nombre: 'Actualizado', cantidadLote: 1, precioVenta: 200, insumos: [] }]
  });
  assert.equal(s2.ok, true);
  assert.equal(s2.products[0].rev, 2);

  // Dispositivo B envia conflicto con baseRev=1 y luego reintenta el mismo clientMutationId='m-conflict'
  const c1 = g.post({
    action: 'sync',
    deviceToken,
    changes: [{ id: 'prod-a', baseRev: 1, clientMutationId: 'm-conflict', nombre: 'Edit B', cantidadLote: 1, precioVenta: 150, insumos: [] }]
  });
  assert.equal(c1.products.length, 2);
  const c2 = g.post({
    action: 'sync',
    deviceToken,
    changes: [{ id: 'prod-a', baseRev: 1, clientMutationId: 'm-conflict', nombre: 'Edit B', cantidadLote: 1, precioVenta: 150, insumos: [] }]
  });
  assert.equal(c2.products.length, 2, 'reintento con el mismo clientMutationId no debe duplicar copia conflicto');

  // Dispositivo A borra prod-a (rev=4)
  const del = g.post({
    action: 'sync',
    deviceToken,
    changes: [{ id: 'prod-a', baseRev: 2, deleted: true, clientMutationId: 'm-del', nombre: 'Actualizado', cantidadLote: 1, precioVenta: 200, insumos: [] }]
  });
  const deletedProd = del.products.find((p) => p.id === 'prod-a');
  assert.equal(deletedProd.deleted, true);

  // Dispositivo C con baseRev viejo (1 < 4) edita prod-a -> NO debe resucitar prod-a original, sino crear copia conflicto
  const staleResurrect = g.post({
    action: 'sync',
    deviceToken,
    changes: [{ id: 'prod-a', baseRev: 1, deleted: false, clientMutationId: 'm-stale', nombre: 'Viejo C', cantidadLote: 1, precioVenta: 300, insumos: [] }]
  });
  const stillDeleted = staleResurrect.products.find((p) => p.id === 'prod-a');
  assert.equal(stillDeleted.deleted, true);
  assert.equal(staleResurrect.products.length, 3);
});
