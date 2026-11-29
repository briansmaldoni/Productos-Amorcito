---
name: gas-sheets-architect
description: Experto en Google Apps Script (GAS), integracion con Google Sheets, google.script.run, Web Apps y optimizacion de cuotas. Usalo siempre que trabajes con archivos .gs, hojas de calculo, turnos, finanzas o backends en Apps Script.
---

# Google Apps Script & Sheets Architect

Directrices obligatorias para desarrollar aplicaciones rapidas, seguras y sin errores de cuota en Google Apps Script:

## 1. Optimizacion de Google Sheets (Batch Operations)
- **PROHIBIDO usar `.getValue()` o `.setValue()` dentro de bucles (`for` / `forEach`)**: Esto destruye el rendimiento y agota el tiempo de ejecucion.
- **Lectura en bloque**: Lee todo el rango de una sola vez con `sheet.getDataRange().getValues()` y procesa los datos en memoria con JavaScript nativo (`map`, `filter`, `find`).
- **Escritura en bloque**: Usa `sheet.getRange(fila, col, numFilas, numCols).setValues(matriz)` o `LockService.getScriptLock()` cuando multiples usuarios o asesores puedan editar al mismo tiempo para evitar pisar datos.

## 2. Comunicacion Frontend <-> Backend (`google.script.run`)
- Envuelve siempre las llamadas de `google.script.run` en una funcion Promesa (`new Promise((resolve, reject) => ...)`) en el frontend para poder usar `async/await` limpio con bloques `try/catch`.
- **Serializacion segura**: Recuerda que `google.script.run` falla si devuelves objetos `Date` nativos directamente desde `.gs`. Convierte siempre las fechas a string ISO (`.toISOString()`) o milisegundos antes de retornarlas al HTML, o usa `JSON.stringify()`.

## 3. Sincronizacion en Segundo Plano y UI Optimista
- Muestra estados de carga claros (spinners o bloqueo temporal de botones) durante operaciones de escritura o intercambios de datos.
- Valida los datos tanto en el cliente (JS) como en el servidor (`.gs`) antes de impactar la hoja de calculo.
