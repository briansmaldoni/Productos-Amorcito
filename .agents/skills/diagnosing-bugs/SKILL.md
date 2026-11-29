---
name: diagnosing-bugs
description: Ciclo disciplinado de depuracion para encontrar la causa raiz de bugs, fallos de ordenamiento, problemas de estado o errores dificiles. Usalo cuando algo no funcione como se espera o falle silenciosamente.
---

# Diagnosing Bugs: Depuracion de Causa Raiz

Nunca apliques parches a ciegas ("probar a ver si funciona"). Sigue el metodo cientifico de depuracion:

## 1. Reproducir y Aislar
- Rastrea exactamente en que linea o funcion entra el dato correcto y en que punto sale corrupto o no ejecuta la accion.
- Revisa el flujo de eventos: ¿Se esta llamando a la funcion antes de que termine un proceso asincrono? ¿Se esta mutando un array/objeto original por referencia sin querer?

## 2. Hipotesis de Causa Raiz
- Formula claramente por que ocurre el fallo (ej. *"La tabla no se reordena porque el renderizado usa el array en cache antes de actualizar el indice"* o *"La condicion auxiliar se limpia antes de hacer el intercambio de valores"*).

## 3. Correccion Quirurgica
- Aplica el arreglo directamente sobre la causa raiz sin desarmar el resto del flujo.
- Verifica que el arreglo no introduzca regresiones en funciones conectadas.
