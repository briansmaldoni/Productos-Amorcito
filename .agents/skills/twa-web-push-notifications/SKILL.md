---
name: twa-web-push-notifications
description: Implementa notificaciones push reales en Android TWA cuando la aplicacion esta completamente cerrada, usando Service Workers (push y notificationclick), Push API (VAPID) y delegacion nativa de notificaciones de Chrome/TWA. Usalo cuando el usuario quiera enviar alertas o recordatorios con la app cerrada.
---

# TWA Background Push Notifications (App Cerrada)

Para que una TWA en Android reciba notificaciones estando **cerrada o en segundo plano**, las notificaciones locales (`new Notification()` desde `index.html`) NO sirven. Es obligatorio usar **Web Push + Service Worker**.

## 1. Arquitectura Obligatoria
1. **Permiso en el Frontend (`app.js`)**:
   - Solicita permiso solo tras una interaccion del usuario (boton "Activar notificaciones"), nunca al cargar la pagina (Android Chrome lo bloquea automaticamente si no hay gesto).
   - Registra el Service Worker y suscribe al usuario con `registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey })`.
   - Guarda el objeto `PushSubscription` (`endpoint`, `keys.p256dh`, `keys.auth`) en tu base de datos o Google Sheet.
2. **Receptor en Segundo Plano (`sw.js`)**:
   - El Service Worker despierta aunque la TWA este cerrada gracias a Google Play Services:
   ```javascript
   self.addEventListener('push', (event) => {
     const data = event.data ? event.data.json() : { title: 'Nueva alerta', body: 'Tienes una actualizacion' };
     event.waitUntil(
       self.registration.showNotification(data.title, {
         body: data.body,
         icon: '/icon-192.png',
         badge: '/badge-72.png',
         vibrate: [200, 100, 200],
         data: { url: data.url || '/' }
       })
     );
   });

   self.addEventListener('notificationclick', (event) => {
     event.notification.close();
     const targetUrl = event.notification.data?.url || '/';
     event.waitUntil(
       clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windowClients) => {
         for (const client of windowClients) {
           if (client.url.includes(targetUrl) && 'focus' in client) return client.focus();
         }
         if (clients.openWindow) return clients.openWindow(targetUrl);
       })
     );
   });
   ```

## 2. Reglas Especificas para Android TWA
- **Delegacion de Notificaciones**: En un APK TWA bien configurado con `assetlinks.json`, Chrome delega automaticamente la notificacion a la app nativa de Android (aparece con el icono y nombre de tu APK, no de Chrome).
- **Verificacion**: Prueba cerrando la app desde el selector de tareas recientes de Android y disparando un push de prueba desde DevTools (Application -> Service Workers -> Push) o desde tu backend.
