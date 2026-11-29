---
name: superpowers-workflow
description: Flujo de desarrollo completo: especificacion, planificacion, ejecucion paso a paso, pruebas y revision. Usalo para desarrollar funcionalidades completas de principio a fin sin saltar directo al codigo a ciegas.
---

# Superpowers: Flujo de Ingenieria Completo

Sigue este ciclo obligatorio de 4 fases para cualquier funcionalidad mediana o grande:

## Fase 1: Especificacion y Contexto
- Revisa los archivos actuales del proyecto para entender el estado real.
- Define claramente: **Entrada esperada**, **Transformacion/Logica** y **Salida/UI**.

## Fase 2: Plan de Implementacion Corto
- Lista exactamente que archivos se van a tocar y que funciones se crearan o modificaran.
- Divide el trabajo en pasos pequenos y verificables.

## Fase 3: Implementacion Modular
- Escribe codigo limpio, modular y bien estructurado.
- Asegura que cada funcion tenga una unica responsabilidad clara.

## Fase 4: Verificacion y Casos Borde
- Verifica que no queden variables sin definir, promesas sin capturar (`try/catch`) ni estados colgados en la interfaz.
- Explica brevemente como probar el cambio realizado.
