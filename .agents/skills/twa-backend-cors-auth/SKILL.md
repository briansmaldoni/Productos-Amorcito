---
name: twa-backend-cors-auth
description: Resuelve errores de red, CORS, cookies de terceros bloqueadas y redirecciones OAuth en Android TWA cuando el frontend se comunica con Google Apps Script o APIs externas. Usalo cuando la app funcione en PC pero falle al guardar o leer datos en Android.
---

# TWA Backend, CORS & Google Apps Script Bridge

Cuando una PWA pasa a TWA en Android, las politicas de seguridad de Chrome Custom Tabs bloquean cookies de terceros y ciertas redirecciones entre dominios distintos (por ejemplo, de GitHub Pages hacia `script.google.com`).

## 1. Comunicacion Sin Errores CORS con Google Apps Script
- **Evita `Content-Type: application/json` en `fetch` hacia Apps Script**: Esto dispara una peticion `OPTIONS` (preflight) que Apps Script rechaza.
- **Usa `text/plain;charset=utf-8` o `URLSearchParams`**:
  ```javascript
  const res = await fetch(GAS_WEB_APP_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ action: 'save', payload: data })
  });
  const json = await res.json();
  ```
- Asegurate de que el despliegue de Apps Script este configurado como **"Ejecutar como: Yo (propietario)"** y **"Quien tiene acceso: Cualquier persona"**, para evitar que Android intente abrir una pantalla de login de Google (lo cual haria aparecer la barra de URL de Chrome dentro de la TWA).

## 2. Cola Offline y Reintento en Datos Moviles
En telefonos Android, las conexiones 4G/5G tienen micro-cortes frecuentes:
- Guarda primero en `localStorage` (UI optimista inmediata) y sincroniza en segundo plano con un `AbortController` (timeout de 10-15 segundos) para que la app nunca se quede congelada esperando respuesta.
