# Diseño Técnico: Presupuesto Amorcito

* **Autor:** BrianS
* **Estado:** Approved
* **Fecha:** 2026-11-28

---

## Resumen y Problema
Aplicación web progresiva (PWA) preparada para empaquetarse como Android Trusted Web Activity (TWA) en GitHub Pages (`https://briansmaldoni.github.io/Productos-Amorcito/`), respaldada en Google Sheets mediante Google Apps Script (`doPost` JSON sobre `text/plain;charset=utf-8`). Permite crear, recuperar, editar y duplicar presupuestos de productos con carga unificada de insumos, autocompletado inteligente y cálculo en tiempo real de costos, precios sugeridos, punto de equilibrio y ganancia neta.

## Decisiones Clave de Arquitectura (Revisión EGM + AppSec)

1. **Modelo de Datos en una Sola Hoja (`Productos`) y Catálogo Virtual**:
   - Cada producto persiste sus propios insumos en `jsonData` (formato texto plano `@` en Sheets) junto con columnas legibles de resumen (`nombre`, `cantidadLote`, `costoUnitario`, `precioVenta`, `gananciaUnitaria`, `inversionTotal`, `beUnidades`).
   - El catálogo de autocompletado (`deriveInsumoCatalog`) se construye en memoria a partir de los productos activos ordenados por `rev DESC`. Clave de identidad exacta: `nombre.trim().replace(/\s+/g, ' ').toLowerCase()`, manteniendo separados insumos distintos como `"Algodón"` y `"Algodón verde"`.
2. **Fila Unificada de Insumos (`unidad` | `paquete` | `lote`)**:
   - Elimina la división rígida en dos pestañas. Un mismo producto puede combinar materiales por unidad (`$1.000 × 1`), materiales fraccionados por paquete/peso (`$8.000 / 500 g × 30 g`) y gastos fijos del lote (`$70.300 ÷ 24 u.`).
   - El costo unitario usa siempre la proporción exacta para sugerir precios coherentes (`+50%`, `x2`, `x2.5`, `x3`), mientras que la inversión inicial agrupa paquetes idénticos antes de aplicar `ceilSafe` (`Math.ceil(n - 1e-9)`) para calcular en cuántas unidades vendidas se recupera el desembolso real.
3. **Propagación Controlada de Precios**:
   - Al guardar un producto donde cambió el precio o tamaño de paquete de un insumo que también usan otros productos guardados, un cuadro de confirmación ofrece actualizar el costo en todos esos productos (sin alterar sus precios de venta publicados) o aplicarlo solo al producto actual.
4. **Seguridad y Sincronización**:
   - **Cero secretos en el repositorio**: `APP_PIN` vive únicamente en `PropertiesService.getScriptProperties()`.
   - **Intercambio Clave → Token de Dispositivo**: `action: 'auth'` valida el PIN mediante HMAC-SHA256 en tiempo constante bajo `LockService` con retardo anti-fuerza bruta (`Utilities.sleep(1500)`), devolviendo un `deviceToken` aleatorio de 256 bits. Las llamadas posteriores de `action: 'sync'` usan solo `deviceToken`, evitando bloqueos por intentos externos sobre `auth`.
   - **Sincronización incremental con revisión monótona (`rev`)**: el servidor asigna `rev` enteros crecientes y soporta bajas lógicas (`deleted: true`), evitando pérdida de datos por desfasaje de reloj entre dispositivos.
   - **CSP estricto**: `script-src 'self'` (sin handlers inline) y `connect-src 'self' https://script.google.com https://script.googleusercontent.com` para permitir la redirección `302` propia de Google Apps Script.
