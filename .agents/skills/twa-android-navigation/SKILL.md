---
name: twa-android-navigation
description: Controla el boton fisico/gesto Atras de Android en TWA, evita el cierre accidental de la app, maneja pilas de vistas/modales (LIFO) y corrige conflictos con Service Workers y cache en Android Chrome. Usalo al depurar navegacion, modales, pestanas o recargas en Android.
---

# TWA Android Navigation, Back Gesture & Service Worker Control

En Android (especialmente con gestos predictivos de regreso en Android 14/15/16), una TWA se comporta como una pestana de Chrome aislada: si el historial del navegador queda vacio, el boton Atras **cierra la aplicacion de golpe**.

## 1. Pila LIFO Stricta para Boton Atras (`History API`)
Implementa un gestor centralizado de historial para que el boton Atras de Android cierre primero modales, luego sub-vistas, y recien al final pida confirmacion o salga:
- **Al abrir cualquier modal, drawer o vista secundaria**:
  ```javascript
  history.pushState({ layer: 'modal-id', timestamp: Date.now() }, '');
  ```
- **Al cerrar el modal desde un boton de la UI (X o Cancelar)**:
  Llama a `history.back()` en lugar de ocultarlo solo con CSS, para no dejar estados fantasma en la pila.
- **Listener unico `popstate`**:
  ```javascript
  window.addEventListener('popstate', (event) => {
    // 1. Si hay un modal abierto, cierralo y corta ejecucion
    // 2. Si estas en una pestana/vista secundaria, vuelve a la principal
    // 3. Si ya estabas en el inicio, opcionalmente re-empuja estado o muestra toast "Presiona atras otra vez para salir"
  });
  ```

## 2. Service Worker y Actualizaciones en TWA
- **Nunca cachees `assetlinks.json` ni respuestas de API dinamicas** con estrategia `Cache-First`.
- Para `index.html`, usa `Network-First` con fallback a cache, evitando que el usuario quede atrapado en una version vieja tras actualizar el codigo.
- Asegura que `sw.js` responda correctamente offline; Android TWA exige un Service Worker valido con fetch handler para mantener el estatus de app instalada sin errores de red.
