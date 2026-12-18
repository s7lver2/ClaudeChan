# Cómo redactar prompts para subagentes externos

Un subagente externo arranca en blanco: no ve la conversación, ni el plan, ni tus skills. Lo que no esté en el prompt o en su carpeta no existe. Además son modelos distintos a ti y rellenan los huecos con suposiciones genéricas, sobre todo en lo visual.

## Método

1. **Captura antes de escribir.** Ejecuta `capturar.py` sobre el mockup y mira tú las hojas. No puedes pedir fidelidad a algo que no has mirado.
2. **Una tarea por prompt.** Un componente o una pantalla, con sus archivos permitidos. Si necesitas una "y" para describirla, probablemente son dos.
3. **Pega el contexto, no lo resumas.** El texto completo de la tarea del plan, las rutas exactas, las versiones, los nombres. Nada de "como antes" o "sigue el estilo del proyecto" sin decir qué archivo lo demuestra.
4. **Valores medidos, no adjetivos.** "Fondo #0b0d12, radio 14px, entrada 420 ms cubic-bezier(.2,.8,.2,1)" en vez de "tarjeta oscura con animación suave". Sácalos de `estilos.json` y `animaciones.json`.
5. **Inventario antes que código.** Obliga a escribir lo que ve antes de implementar. Es donde se detecta que ha mirado por encima.
6. **Criterio de terminado verificable.** Que compare su resultado con `comparar.py`, no que "quede parecido".
7. **Di por qué** en las restricciones importantes; así las aplica a casos que no habías previsto.
8. **Releer como un desconocido:** ¿podría hacerlo alguien que solo tiene este archivo y el repositorio?

## Plantilla

`lanzar.py` sustituye `{CARPETA}` y `{HERRAMIENTAS}`. Rellena todo lo que va entre `<...>`.

```markdown
# Tarea: <título>

## Contexto
<Qué es el proyecto, stack y versiones, dónde encaja esta pieza, cómo se levanta el dev server y en qué puerto.>

## Objetivo
<Resultado concreto y observable.>

## Referencia
- Mockup: `{CARPETA}/material/<captura>/`
  - `hojas/hoja_*.png`: frames que cambian, etiquetados en ms
  - `frames/`: todos los frames a tamaño completo
  - `estilos.json` / `estilos_final.json`: estilos calculados y cajas
  - `animaciones.json`: keyframes, duraciones, easings y retardos
  - `manifest.json`: viewport, fps y tiempos

## Procedimiento (en este orden)
1. Abre TODAS las hojas con tu herramienta de análisis de imágenes. Abre además a tamaño completo el primer frame, el último y cada frame donde algo cambie de forma que no se aprecie en la hoja.
2. Si no puedes ver las imágenes, para y responde BLOCKED. No implementes a partir de los JSON suponiendo el aspecto.
3. Escribe en `{CARPETA}/inventario.md`: disposición, colores, tipografías, espaciados, bordes y sombras, textos literales, estados (hover, activo, vacío) y una línea de tiempo de cada animación (qué, cuándo empieza, cuánto dura, easing).
4. Implementa.
5. Captura tu resultado con los mismos parámetros y compara:
   `python {HERRAMIENTAS}/capturar.py <tu URL o archivo> --salida {CARPETA}/impl --fps <fps> --duracion <ms> --viewport <WxH> --escala <n> [--selector "..."] [--acciones ...]`
   `python {HERRAMIENTAS}/comparar.py {CARPETA}/material/<captura> {CARPETA}/impl --salida {CARPETA}/diff`
6. Mira las imágenes `dif_*.png`, corrige y repite. Máximo 4 rondas.

## Archivos
- Puedes crear o modificar: <lista>
- Solo lectura: <lista>
- No toques nada más: otros agentes trabajan en paralelo.

## Restricciones
- No hagas commit ni push: la integración la hace quien coordina, con un commit por característica terminada.
- No escribas tests salvo que esta tarea los pida.
- No añadas dependencias sin indicarlo en el informe.
- <restricciones del proyecto>

## Terminado cuando
- [ ] <criterio funcional>
- [ ] `comparar.py` da OK, o cada diferencia restante está explicada
- [ ] <build o lint del proyecto pasa>

## Informe (`{CARPETA}/informe.md`)
- Archivos cambiados
- Última salida de `comparar.py` y número de rondas
- Diferencias que quedan y por qué
- Dudas o supuestos
- Última línea, exactamente una de: `ESTADO: DONE`, `ESTADO: DONE_WITH_CONCERNS`, `ESTADO: NEEDS_CONTEXT`, `ESTADO: BLOCKED`
```

Si el mockup es un vídeo o una imagen, no hay `estilos.json`: quita esas líneas y el paso de `comparar.py` (salvo que puedas capturar ambos a la misma resolución y fps), y pide comparar mirando.

## Prompt de revisión

El revisor es otro subagente, con un modelo distinto al que implementó. No le des el informe del implementador como verdad.

```markdown
# Revisión: <título>
No modifiques código. Comprueba por tu cuenta, sin fiarte del informe del autor.
1. Mira las hojas del mockup en `{CARPETA}/material/<captura>/`.
2. Captura la implementación con <comando exacto> y ejecuta <comando comparar>.
3. Revisa: (a) cumple el encargo, sin faltar ni sobrar; (b) fidelidad visual y de movimiento; (c) calidad del código.
En `{CARPETA}/informe.md`: lista de problemas con gravedad (crítico / importante / menor), archivo y línea, y frame en ms si es visual.
Última línea: `ESTADO: DONE` si se aprueba, `ESTADO: DONE_WITH_CONCERNS` si hay algo que corregir.
```
