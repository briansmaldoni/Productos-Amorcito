# Presupuesto Amorcito — Configuración del Proyecto

## Identificadores y Despliegue

- **Repositorio GitHub**: `https://github.com/briansmaldoni/Productos-Amorcito.git`
- **URL GitHub Pages (Frontend PWA / Android TWA)**: `https://briansmaldoni.github.io/Productos-Amorcito/`
- **Apps Script `Script ID`**: `1ozWTLqghNK-S9tr-jcf02uAy4zEz-H9T5ctUZ0Dooi7HGRlicBBUJLqg`
- **Apps Script `DEPLOYMENT_ID` activo**: `AKfycbzexQ7u6MwJIszqigIE1Se_xcvLxNvdLPg-Wqxfgc00sixrZxZ8vT4VjuBnsUrTnWU8`
- **URL Web App (`/exec`)**: `https://script.google.com/macros/s/AKfycbzexQ7u6MwJIszqigIE1Se_xcvLxNvdLPg-Wqxfgc00sixrZxZ8vT4VjuBnsUrTnWU8/exec`

### Regla de Despliegue de Apps Script (`clasp`)
Cada vez que se edite `gas/Code.gs` o `gas/appsscript.json`:
```bash
clasp push -f
clasp deploy -i AKfycbzexQ7u6MwJIszqigIE1Se_xcvLxNvdLPg-Wqxfgc00sixrZxZ8vT4VjuBnsUrTnWU8 -d "<breve resumen del cambio>"
```
Nunca ejecutar `clasp deploy` sin `-i AKfycbzexQ7u6MwJIszqigIE1Se_xcvLxNvdLPg-Wqxfgc00sixrZxZ8vT4VjuBnsUrTnWU8` para no cambiar la URL `/exec`.

---

## Configuración Inicial por Única Vez en Apps Script

1. **Configurar la clave familiar (`APP_PIN`)**:
   - Abrir el proyecto en Google Apps Script → **Configuración del proyecto** (icono de engranaje ⚙️) → **Propiedades de script**.
   - Agregar propiedad:
     - **Propiedad**: `APP_PIN`
     - **Valor**: elegir una frase o clave robusta (recomendado **8 a 12+ caracteres** combinando letras y números; mínimo técnico del backend: 4 caracteres).
   - Ejecutar la función `autorizarPermisosYVerificar()` una vez desde el editor de Apps Script para autorizar los permisos de Google Sheets.
   - Nota de aislamiento web: `localStorage` y `CacheStorage` se comparten entre todos los repositorios publicados bajo `https://briansmaldoni.github.io/*`; mantener ese origen libre de sitios con scripts externos no confiables.

2. **Nota para Android TWA (`assetlinks.json` en GitHub Pages)**:
   - Esta app se sirve desde la subruta `https://briansmaldoni.github.io/Productos-Amorcito/`.
   - Al generar el APK firmado (por ejemplo con PWABuilder o Bubblewrap), Android verifica los Digital Asset Links siempre en la **raíz del dominio**: `https://briansmaldoni.github.io/.well-known/assetlinks.json`.
   - Además de actualizar `.well-known/assetlinks.json` en este repositorio, agregar la entrada con el `package_name` y `sha256_cert_fingerprints` del nuevo APK dentro del archivo `/.well-known/assetlinks.json` del repositorio raíz `briansmaldoni/briansmaldoni.github.io` para ocultar la barra superior de Chrome en Android.
