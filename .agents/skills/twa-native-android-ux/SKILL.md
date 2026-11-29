---
name: twa-native-android-ux
description: Adapta interfaces HTML/CSS/JS para que se sientan 100% nativas dentro de un contenedor TWA de Android: barras de estado (status bar), teclado virtual, pull-to-refresh accidental, seleccion de texto y almacenamiento persistente. Usalo al pulir la experiencia movil en Android.
---

# TWA Native Android Polish & Hardware Adaptation

Corrige los fallos visuales y tactiles mas comunes cuando una PWA pasa a ejecutarse como TWA en telefonos Android (Xiaomi/MIUI/HyperOS, Samsung, Motorola):

## 1. Evitar Recargas Accidentales (`Pull-to-Refresh` de Chrome)
Por defecto, Chrome en TWA recarga toda la pagina si el usuario desliza hacia abajo desde el tope, lo cual rompe modales o hace perder datos sin guardar.
- **Solucion CSS obligatoria**:
  ```css
  html, body {
    overscroll-behavior-y: contain;
  }
  ```

## 2. Barra de Estado (Status Bar) y Teclado Virtual
- **Color de barra superior**: Sincroniza `<meta name="theme-color" content="#HEX">` dinamicamente por JS cada vez que cambie el tema o paleta de colores de la app, para que la barra de notificaciones de Android cambie de color junto con la interfaz.
- **Teclado Android tapando inputs**: Agrega `interactive-widget=resizes-content` en el `<meta name="viewport">`:
  ```html
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no, interactive-widget=resizes-content">
  ```
- **Sensacion de App Nativa (No pagina web)**:
  - Desactiva el menu contextual largo y resaltado azul de toque en botones: `-webkit-tap-highlight-color: transparent; user-select: none;` (manteniendo `user-select: text` en `<input>` y `<textarea>`).
  - Usa `touch-action: manipulation;` en botones para eliminar el retraso de 300ms al tocar.

## 3. Persistencia de Datos en Android (Evitar borrado de LocalStorage)
Android puede limpiar `localStorage` si el telefono se queda sin espacio. Solicita almacenamiento persistente al iniciar la app:
```javascript
if (navigator.storage && navigator.storage.persist) {
  navigator.storage.persist();
}
```
