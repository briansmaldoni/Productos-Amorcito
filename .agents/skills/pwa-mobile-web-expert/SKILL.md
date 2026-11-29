---
name: pwa-mobile-web-expert
description: Especialista en Progressive Web Apps (PWA), empaquetado Android (TWA / APK / Capacitor), History API (boton atras en celulares), Service Workers y assetlinks.json. Usalo al crear o depurar apps web moviles e interfaces HTML/CSS/JS.
---

# PWA, Mobile Web & Android Wrapper Expert

Reglas de ingenieria para que las aplicaciones web en HTML/CSS/JS se comporten como aplicaciones nativas fluidas en Android e iOS:

## 1. Manejo del Boton Atras Fisico (History API & LIFO Stack)
- En una SPA o PWA, abrir un modal, vista o pestaña NO debe cerrar la app al presionar el boton "Atras" del celular.
- **Pila LIFO estricta**: Al abrir una vista o modal, empuja un estado al historial (`history.pushState({ view: 'nombreVista' }, '')`).
- Escucha el evento `window.addEventListener('popstate', (e) => ...)` para cerrar el modal o volver a la vista anterior en orden inverso (Last-In, First-Out) sin recargar la pagina.

## 2. Pantalla Completa y `assetlinks.json` (TWA / APK)
- Para eliminar la barra de direcciones del navegador en Android (Trusted Web Activity), verifica que `manifest.json` tenga `"display": "standalone"` o `"fullscreen"`.
- Asegura que el archivo `/.well-known/assetlinks.json` tenga el `package_name` exacto y la huella `sha256_cert_fingerprints` del certificado con el que se firmo el APK.

## 3. Experiencia Tactil y Rendimiento Movil
- Usa áreas tactiles de al menos `44x44px` para botones y controles interactivos.
- Evita el zoom accidental en inputs en iOS/Android usando `font-size: 16px` como minimo en campos de formulario.
- Implementa `localStorage` o `IndexedDB` para guardar el estado local y permitir carga instantanea (Offline-first) mientras sincroniza en segundo plano.
