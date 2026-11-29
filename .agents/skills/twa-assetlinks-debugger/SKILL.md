---
name: twa-assetlinks-debugger
description: Diagnostica y soluciona la barra de direcciones persistente (Chrome Custom Tab bar) en Android TWA, errores de Digital Asset Links (/.well-known/assetlinks.json), firmas SHA-256 y manifiesto web. Usalo siempre que el usuario mencione barras de navegador en el APK, problemas de verificacion de dominio o configuracion de TWA.
---

# TWA Digital Asset Links & Fullscreen Debugger

Protocolo estricto para eliminar la barra superior del navegador en una Trusted Web Activity (TWA) de Android:

## 1. Diagnostico de la Barra de Direcciones
Si la app abre en Android pero muestra la barra de URL de Chrome arriba, **la verificacion de Digital Asset Links fallo**. Revisa en este orden exacto:
1. **Ruta y MIME Type**: `https://<tu-dominio>/.well-known/assetlinks.json` debe responder HTTP `200 OK` (sin redirecciones 301/302) con `Content-Type: application/json`.
2. **Coincidencia de Package Name**: El campo `target.package_name` en `assetlinks.json` debe ser identico al `applicationId` del `build.gradle` / proyecto TWA.
3. **Huella SHA-256 Real del APK**:
   - Si se compilo con **PWABuilder** o **APK Builder** online, la firma suele ser generada por la plataforma (descarga el `assetlinks.json` que entrega la herramienta tras firmar, NO uses un SHA-256 viejo).
   - Si se subio a **Google Play**, debes agregar TAMBIEN la huella SHA-256 de *App Signing* de Play Console dentro del array `sha256_cert_fingerprints`.
   - En local, verifica la huella real con: `keytool -list -v -keystore tu-llave.keystore`.

## 2. Reglas de Scope y Redirecciones (Critico para Google Apps Script / GitHub Pages)
- **Prohibido salir del dominio verificado**: En TWA, cualquier navegacion fuera del dominio declarado en `assetlinks.json` abre inmediatamente la barra de Chrome Custom Tabs.
- **Google Apps Script (`script.google.com`)**: No puede alojar `/.well-known/assetlinks.json` en la raiz del dominio de Google. La solucion obligatoria es alojar el cascaron PWA (`index.html`, `manifest.json`, `sw.js`, `assetlinks.json`) en un dominio propio o GitHub Pages/Vercel/Netlify, y consumir el backend de Apps Script mediante `fetch()` (JSON/POST), nunca navegando a `script.google.com`.
- **Manifest `start_url` y `scope`**: Deben usar rutas relativas o el mismo subdominio exacto (`https://...`) con `"display": "standalone"`.
