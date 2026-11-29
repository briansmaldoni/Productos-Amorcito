---
name: handoff-context
description: Genera un resumen compacto del estado actual del proyecto, cambios realizados y proximos pasos para continuar en un chat nuevo sin perder contexto. Usalo cuando la conversacion sea muy larga o quieras pasar el trabajo a otra sesion.
---

# Handoff: Transferencia Limpia de Sesion

Cuando el usuario pida hacer un "handoff", cerrar sesion o resumir para otro chat, genera un bloque Markdown estructurado exactamente asi:

## Estado del Proyecto (Handoff)
1. **Objetivo Actual**: ¿En que funcionalidad o bug estabamos trabajando?
2. **Archivos Modificados / Clave**: Lista de archivos tocados y que hace cada uno.
3. **Lo que ya funciona (Completado)**: Puntos resueltos y verificados en esta sesion.
4. **Pendiente / Bug Actual**: Exactamente que falta terminar o que fallo quedo abierto.
5. **Prompt de Inicio para la Nueva Sesion**: Un parrafo listo para copiar y pegar en el nuevo chat de Antigravity para retomar en 1 segundo sin explicar todo de cero.
