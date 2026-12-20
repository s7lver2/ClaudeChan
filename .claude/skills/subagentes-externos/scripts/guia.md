## Reglas para ir rápido (medido: -39 % turnos, -24 % tiempo, -14 % tokens de salida)
- Lee solo lo que la tarea nombra. No explores el repo ni «compruebes la línea base».
- Lee varios ficheros en una sola llamada. Para ficheros pequeños, escríbelos enteros en una escritura en vez de encadenar parches.
- No compiles ni pruebes antes de escribir. Compila/prueba una vez al terminar con `timeout 180`; si falla, un único parche y una segunda ejecución.
- No lances tests de integración ni de todo el workspace salvo que la tarea lo pida.
- Si te falta información, no la adivines: termina con `ESTADO: NEEDS_CONTEXT` y di qué falta.

