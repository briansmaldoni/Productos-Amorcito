---
name: gas-push-bridge
description: Conecta un backend en Google Apps Script (.gs) o frontend estatico con servicios de envio Push (OneSignal o Firebase Cloud Messaging) para disparar notificaciones a Android TWA sin lidiar con criptografia VAPID nativa en Apps Script.
---

# Backend Push Bridge (Google Apps Script -> Android TWA)

Google Apps Script (`.gs`) no soporta de forma nativa la firma criptografica eliptica (`ES256 / P-256`) requerida por el protocolo Web Push crudo. Para enviar notificaciones desde `.gs` (por ejemplo, al registrar un gasto, un cambio de turno o un disparador por hora), usa un **puente REST API**:

## Opcion 1: OneSignal (Recomendada por simplicidad con GAS)
1. Crea una app gratuita en **OneSignal** (plataforma *Web Push*) apuntando al dominio de tu TWA.
2. En el frontend, vincula el usuario con `OneSignal.login(userId)` (ej. `"Brian"` o `"Virginia"`).
3. Desde Google Apps Script (`.gs`), dispara la notificacion con `UrlFetchApp.fetch`:
   ```javascript
   function enviarNotificacionPush(usuarioDestino, titulo, mensaje) {
     const url = 'https://api.onesignal.com/notifications';
     const payload = {
       app_id: 'TU_ONESIGNAL_APP_ID',
       include_aliases: { external_id: [usuarioDestino] },
       target_channel: 'push',
       headings: { es: titulo, en: titulo },
       contents: { es: mensaje, en: mensaje }
     };
     const options = {
       method: 'post',
       contentType: 'application/json',
       headers: { Authorization: 'Key TU_REST_API_KEY' },
       payload: JSON.stringify(payload),
       muteHttpExceptions: true
     };
     return UrlFetchApp.fetch(url, options).getContentText();
   }
   ```

## Opcion 2: Firebase Cloud Messaging (FCM HTTP v1)
- Ideal si prefieres ecosistema 100% Google. Requiere importar el SDK web de Firebase (`firebase-messaging-sw.js`) en el frontend y obtener un token OAuth2 en Apps Script mediante una cuenta de servicio para llamar a `https://fcm.googleapis.com/v1/projects/<PROJECT_ID>/messages:send`.
