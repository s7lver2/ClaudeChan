---
name: subagentes-externos
description: Cómo delegar trabajo en subagentes externos con los CLI de Hermes y OpenCode (MiniMax, Nemotron, Solar, Kimi, GLM) y cómo revisar mockups frame a frame. Úsala SIEMPRE antes de lanzar cualquier subagente, también cuando otra skill lo pida (superpowers subagent-driven-development, dispatching-parallel-agents, executing-plans), cuando se hable de delegar o paralelizar trabajo, o cuando se mencionen hermes, opencode o implementar un mockup con agentes.
---

# Subagentes externos

Esta skill cambia **quién ejecuta** a los subagentes, no el flujo de trabajo. Si estás siguiendo otra skill (por ejemplo `subagent-driven-development`), mantén sus fases (implementar, revisar, corregir) y sustituye solo el despacho.

## 1. Preguntar siempre antes de empezar

Antes del primer subagente de un desarrollo, pregunta (con la herramienta de preguntas si la hay):

> ¿Seguimos con subagentes de Claude o con subagentes externos (Hermes / OpenCode)?

No lo decidas por tu cuenta ni reutilices la respuesta de un desarrollo anterior: cuesta dinero y tiempo distintos según la opción. La respuesta vale para todas las tareas y rondas de corrección de ese mismo plan.

- **Claude:** usa el flujo normal de la skill que estés siguiendo.
- **Externos:** haz la segunda pregunta y sigue el resto de este documento.

### Segunda pregunta: con qué modelo

Si elige externos, pregunta también con cuál o cuáles quiere ejecutar, con selección múltiple y las opciones de la tabla de la sección 3: MiniMax M4, Nemotron 3.5 Super VL, Solar Mini 4.5 y, como reserva lenta, Kimi / GLM. Pon primero el que recomiendes para esta tarea y di en una línea por qué (por ejemplo, que el trabajo es visual y Nemotron o MiniMax ven imágenes).

- El modelo lo elige el usuario, no tú. Si marca varios, repártelos entre las tareas y dile cómo has hecho el reparto antes de lanzar.
- El CLI: si el modelo solo va por uno, ese. Si lo soportan los dos, **pregunta cuál** (selección única) y recomienda según la tarea:
  - **Hermes**: su salida JSON está comprobada, así que el panel en vivo muestra herramientas con su resultado y tokens reales; adjunta una sola imagen. Es la opción por defecto si no hay imágenes o si el usuario quiere ver bien qué hace cada agente.
  - **OpenCode**: adjunta varias imágenes, pero su formato JSON no está probado en esta máquina, así que el panel puede mostrar menos detalle.
  Solar solo va por Hermes. Ofrece siempre Hermes como alternativa a OpenCode, y no cambies de CLI a mitad de plan sin preguntar.
- No cambies de modelo a mitad de plan por tu cuenta, ni siquiera para reintentar una tarea fallida. Si crees que otro modelo lo haría mejor, propónlo y espera.
- Esta pregunta se repite en cada desarrollo nuevo, igual que la primera.

## 2. Límites de concurrencia

- Máximo **2 subagentes de Claude** a la vez.
- Máximo **4 subagentes externos** a la vez.

`lanzar.py` limita a 4 dentro de un lote; no lances un segundo lote mientras otro siga corriendo. Si hay más tareas, van en la misma lista y esperan turno.

## 3. Modelos

| Alias | Modelo | Dónde | Hermes | OpenCode | Úsalo para |
|---|---|---|---|---|---|
| `minimax` | MiniMax M4 | Minimax.io | sí | sí | Opción por defecto: implementar mockups |
| `nemotron` | Nemotron 3.5 Super VL 120B | NVIDIA NIM | sí | sí | Análisis visual, revisión, segundo implementador |
| `solar` | Solar Mini 4.5 (`:free`) | Nous | sí | no | Tareas sin imágenes, salvo que pase la prueba de visión |
| `kimi` | Kimi K3.1 Pro | NVIDIA NIM | sí | sí | Reserva, extremadamente lento |
| `glm` | GLM 5.3 Flash | NVIDIA NIM | sí | sí | Reserva, extremadamente lento |

`kimi` y `glm` solo si el usuario los elige o si los rápidos han fallado dos veces la misma tarea; en ese segundo caso pregunta antes de pasar a ellos y avisa de que pueden tardar muchísimo.

Los IDs están en `scripts/modelos.json`. Si un CLI rechaza uno, compruébalo con `hermes model` u `opencode models` y corrige el JSON. El de Solar es el que más cambia: el portal de Nous retira modelos gratuitos con frecuencia, y el ID puede escribirse `solar-mini-4-5` o `solar-mini-4.5`.

**Prueba de visión.** La primera vez que uses un modelo con imágenes en una máquina, ejecuta:

```bash
python <skill>/scripts/lanzar.py vision --cli opencode --modelo nemotron
```

Un modelo mal configurado puede ignorar la imagen en silencio y describir un mockup inventado. Si dice `NO VE`, no le des trabajo visual.

## 4. Flujo de trabajo

1. **Capturar el mockup** (detalles en la sección 5) y mirar las hojas tú mismo. Los modelos de `tareas.json` son los que el usuario eligió en la sección 1.
2. **Aislar:** un `git worktree` por tarea que vaya en paralelo. Sin git o con archivos compartidos, ejecuta en serie.
3. **Redactar un prompt por tarea.** Lee `references/prompts.md` antes de escribir el primero: tiene el método y las plantillas.
4. **Escribir `tareas.json` y lanzar:**

```json
{"tareas": [
  {"id": "hero", "cli": "opencode", "modelo": "minimax", "cwd": "../wt-hero",
   "prompt": "prompts/hero.md", "material": ["capturas/hero"],
   "adjuntar": ["hero/hojas/hoja_001.png"]}
]}
```

```bash
python <skill>/scripts/lanzar.py lote tareas.json --simular   # comprobar
python <skill>/scripts/lanzar.py lote tareas.json             # lanzar
```

Ejecútalo en segundo plano: un lote tarda más que el límite de una orden de terminal. `adjuntar` es relativo a `material/`; Hermes solo recibe la primera imagen y el agente abre el resto con sus herramientas.

5. **Tratar el resultado** de cada tarea:

| Estado | Qué hacer |
|---|---|
| `DONE` | Verificar (paso 6) |
| `DONE_WITH_CONCERNS` | Leer las dudas y resolverlas antes de integrar |
| `NEEDS_CONTEXT` | Añadir lo que falta al prompt y relanzar |
| `BLOCKED` | Cambiar algo: más contexto, tarea más pequeña u otro modelo |
| `TIMEOUT`, `ERROR_n`, `SIN_INFORME` | Leer `salida.log`. Suele ser ID de modelo, clave, permiso denegado o límite de peticiones (429: reparte entre NIM y MiniMax) |

Relanzar borra la carpeta de la tarea; copia antes lo que quieras conservar.

6. **Verificar tú.** Un `DONE` es una afirmación, no una prueba. Mira el diff de código, ejecuta `capturar.py` y `comparar.py` y abre las imágenes. Después manda la revisión a otro modelo si la tarea lo merece.
7. **Integrar:** junta los worktrees y haz un solo commit por característica terminada.

### Permisos

En modo no interactivo los CLI deniegan lo que requeriría confirmación. `"auto_aprobar": true` activa `--yolo` (Hermes) o `--auto` (OpenCode), que ejecutan órdenes sin preguntar. Un worktree no es un sandbox, así que pide permiso al usuario antes de activarlo.

### Mesa de control y alertas (mod `subagentes-en-vivo`)

- **Detener:** el botón escribe `.subagentes/ordenes.json` y `lanzar.py` mata esa tarea (estado `DETENIDO`).
- **Reintentar:** relanza solo esa tarea (`lanzar.py lote tareas.json --solo <id>`); el índice guarda cómo.
- **Cuota de MiniMax:** `lanzar.py` busca la clave del plan fuera del repo, en este orden: variable `MINIMAX_API_KEY`, el fichero `~/.claudechan/minimax_key` o el `.env` de Hermes. Nunca se escribe en el proyecto.

### Ver el progreso en vivo

Lo que escribe cada subagente va a `<cwd de la tarea>/.subagentes/<id>/salida.log` mientras trabaja, y `lanzar.py` mantiene un índice en `.subagentes/vivo.json` del directorio desde el que lo ejecutas. Lánzalo siempre desde la raíz del proyecto de la sesión, porque ahí es donde el panel busca el índice.

- **Con el mod `subagentes-en-vivo`** (Claude Desktop): el panel "Subagentes" se abre solo al lanzar un lote. Muestra el estado, el modelo, el tiempo y las últimas líneas de cada agente, con botones para ver uno entero. `/subagentes` lo reabre. Avisa con un toast cuando termina cada tarea.
- **Sin el mod:** `tail -f .subagentes/<id>/salida.log` (o `Get-Content -Wait` en PowerShell).

Hermes se lanza con `--format stream-json` y OpenCode con `--format json`: `salida.log` es entonces JSONL (texto, herramientas con su resultado, tokens reales) y el panel lo convierte en conversación. `tail -f` seguirá funcionando, pero verás JSON crudo.

## 4b. Desplegar bien: rápido sin perder calidad

Medido en tres tareas reales de MiniMax con Hermes (31, 46 y 76 min; 96 a 178 turnos del modelo cada una): la mitad del tiempo son herramientas y esperas, no razonamiento. Antes de lanzar un lote:

1. **LSP de Hermes (efecto no confirmado).** Tras cada `patch` o `write_file` Hermes puede comprobar diagnósticos. Se apagó con `lsp: enabled: false` en el `config.yaml` de Hermes (`%LOCALAPPDATA%\hermes\` en Windows, `~/.hermes/` en el resto) porque en tareas reales `patch` pasó de 14 s a 6 s, **pero el benchmark controlado (`tools/benchmark`) no lo reprodujo**: con el LSP encendido salió igual de rápido. Es inocuo, pero no cuentes con él; es config del usuario, no del repo: propónlo, no lo cambies sin avisar.
2. **No recompiles desde cero en cada worktree (automático).** Cada worktree trae su `target/` vacío y el primer `cargo check --workspace` tardaba 2 a 2,5 min por tarea. Si algún `cwd` tiene `Cargo.toml`, `lanzar.py` define un `CARGO_TARGET_DIR` común (`.subagentes/target`, o el que ya tengas en el entorno) y hace un `cargo test --workspace --no-run` previo, una vez, antes de lanzar. `--sin-precompilar` lo omite. Otros lenguajes: caché compartida de dependencias, a mano.
3. **En el prompt, ni baseline ni exploración infinita (la guía genérica ya se antepone sola).** `lanzar.py` antepone `scripts/guia.md` a cada prompt (`"guia": false` en la tarea lo omite): cubre los puntos 3, 5 y 6 en general. Tú añade lo específico: Prohíbe «comprueba que compila antes de empezar» (cuesta ese mismo 2 min) y da la lista de ficheros a tocar y las decisiones ya tomadas: los agentes gastaron 8 a 14 min leyendo antes del primer cambio. Que verifique al final, no al principio.
4. **Todo comando con tope.** Pide `timeout 60 …` o `curl -m 3` y dile qué servicios ya están corriendo (p. ej. «Ollama ya escucha en :11434, no lo arranques»): vimos un `ollama list` colgado 3 min y un `kill` de 7.
5. **Edita por lotes.** Un `patch` con varios cambios del mismo fichero, o una escritura completa, en vez de muchos parches pequeños: cada llamada cuesta de 5 a 15 s más lo que tarde el modelo en el turno.
6. **Pruebas de integración solo en el hito.** Arrancar el servicio y repetir curls tras cada edición multiplica los turnos; pide un único script que haga la comprobación entera y se ejecute una vez al terminar.
7. **Esfuerzo de razonamiento.** `--reasoning low` no redujo ni el tiempo ni los turnos en el benchmark (226 s frente a 209 s con `medium`, mismos turnos): no lo uses como ajuste de velocidad sin probarlo en tu tarea.

Resultado del benchmark controlado (`python tools/benchmark/bench.py`: misma tarea de Rust, MiniMax M4, 2 repeticiones por variante, calidad medida con tests ocultos; todas pasaron 4/4): el **prompt guiado** (puntos 3, 5 y 6) fue lo único que movió algo, de 18 a 11 turnos medianos (−39 %), de 276 s a 209 s (−24 %) y de 12,0k a 10,4k tokens de salida (−14 %). LSP apagado y `--reasoning low` no mostraron efecto. Con Haiku (subagente de Claude) el mismo prompt guiado bajó de unos 56 s a unos 45 s y de 8,5 a 5 llamadas a herramientas. En tareas reales, que los tiempos mejoraran con el LSP apagado puede deberse al tamaño de las tareas; la guía del prompt es el cambio que sí está respaldado.

Mide con el panel o el benchmark: el gráfico de tokens y `.subagentes/fichas.json` guardan duración, tokens y coste por ejecución; compara antes y después de cambiar algo.

## 5. Revisar mockups frame a frame

`scripts/capturar.py` acepta HTML, URL o vídeo. Congela el tiempo y avanza frame a frame, así que dos capturas del mismo origen son comparables.

```bash
# Carga y animaciones de entrada
python <skill>/scripts/capturar.py mockup.html --salida capturas/hero --fps 30

# Detalle de un componente con hover y click, a doble resolución
python <skill>/scripts/capturar.py mockup.html --salida capturas/card --selector ".card" --escala 2 --fps 60 --acciones acciones.json

# Vídeo de referencia, todos sus frames
python <skill>/scripts/capturar.py ref.mp4 --salida capturas/ref --fps 0

# Mockup frente a implementación
python <skill>/scripts/comparar.py capturas/hero capturas/impl --salida capturas/diff
```

Para no perderse detalles:

- Repite por cada viewport que importe (`--viewport 390x844` para móvil).
- Los estados de interacción solo aparecen si los provocas con `--acciones` (formato en la cabecera del script).
- El contenido bajo el pliegue necesita acciones `scroll`; `pagina.png` sirve de mapa.
- Animaciones en bucle o por JavaScript: fija `--duracion`, la deducción automática puede quedarse corta.
- Captura mockup e implementación con idénticos parámetros.

Límites: el control del tiempo cubre CSS, Web Animations, `requestAnimationFrame` y timers. Un `<video>`, un GIF incrustado o un iframe de otro origen siguen su propio reloj; captura esos aparte.

Requisitos: Python 3, `pip install playwright pillow`, `playwright install chromium`, y `ffmpeg` para vídeo. Los subagentes necesitan lo mismo porque ejecutan estos scripts.
