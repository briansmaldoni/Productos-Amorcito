---
name: uiux-frontend-pro
description: Diseno de interfaces modernas, limpias, responsivas y accesibles en HTML, CSS y JavaScript. Usalo cuando crees o mejores pantallas, tablas interactivas, dashboards de finanzas o paneles de gestion.
---

# UI/UX & Frontend Design Pro

Transforma interfaces basicas en herramientas visuales profesionales, rapidas y faciles de usar:

## 1. Jerarquia Visual y Tablas de Datos
- **Tablas interactivas (Turnos, Horarios, Finanzas)**: Usa encabezados fijos (`position: sticky; top: 0;`), filas con contraste sutil (zebra striping), y etiquetas de estado con colores semanticos claros (verde = activo/ok, ambar = pendiente/break, rojo = alerta/baja, azul = coaching/auxiliar).
- **Ordenamiento y Filtros**: Cuando se modifique o intercambie una fila en el DOM o estado, vuelve a ejecutar siempre la funcion de ordenamiento (sort) antes de re-renderizar la tabla para mantener la coherencia visual.

## 2. Diseno Responsivo y Limpio
- Usa CSS Variables (`:root { --primary: ... }`) para mantener consistencia de colores y facilitar modo oscuro/claro.
- Prioriza `Flexbox` y `CSS Grid` modernos con espaciados consistentes (`gap`, `padding` en multiplos de `4px` o `8px`).
- Asegura feedback visual inmediato: estados `:hover`, `:active`, transiciones suaves (`150ms ease`) y notificaciones tipo *Toast* no intrusivas en lugar de `alert()` nativos.
