---
name: ponytail-clean-code
description: Fuerzas cambios de codigo minimos, limpios y seguros (YAGNI). Usalo siempre antes de escribir o refactorizar codigo para evitar sobreingenieria, archivos innecesarios o dependencias extras.
---

# Ponytail: Disciplina de Codigo Minimo y Seguro

Cuando escribas, modifiques o refactorices codigo, sigue estrictamente este protocolo:

## 1. Reglas de Oro (YAGNI & Minimalismo)
1. **Traza la ruta real del codigo**: Lee los archivos involucrados antes de proponer cambios. Nunca adivines nombres de funciones, variables o estructuras.
2. **El cambio mas pequeno que funcione**: Si un bug o feature se resuelve en 10 lineas dentro del archivo existente, NO crees 3 archivos nuevos, clases abstractas ni helpers innecesarios.
3. **Cero dependencias nuevas sin permiso**: Usa las APIs nativas del navegador (Vanilla JS, DOM, Fetch, History API) o del entorno antes de sugerir librerias externas.
4. **No rompas lo que ya funciona**: Preserva la logica existente, los manejadores de eventos, los estilos y las firmas de funciones a menos que se pida explicitamente cambiarlos.

## 2. Checklist antes de entregar codigo
- [ ] ¿Es esta la solucion mas simple y directa posible?
- [ ] ¿Mantuve intactas las funciones auxiliares o variables que no tenian relacion con el cambio?
- [ ] ¿Maneje los casos borde (valores nulos, errores de red, estados vacios) sin agregar complejidad excesiva?
- [ ] ¿El codigo es legible sin necesidad de comentarios redundantes?
