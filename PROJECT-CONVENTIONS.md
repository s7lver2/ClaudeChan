# Convenciones — s7lver

## Estructura
- Monorepo por defecto: frontend + backend + todo junto en un solo repo.
- Scripts estándar en Python bajo `tools/`:
  - `tools/package.py` → comprime en zip todo lo no excluido en `.gitignore`
  - `tools/build.py` → levanta el servidor de dev y/o hace build
- Puerto fijo por proyecto (definido en `build.py`), no variable.

## Git
- Un commit por feature terminada, no commits intermedios.

## Testing
- Sin tests salvo que se pidan explícitamente — se consideran gasto de créditos
  innecesario en proyectos personales.

## Diseño
- Nada de estética fija aplicada por defecto.
- Ante cualquier tarea de diseño: proponer 2-3 direcciones distintas, arriesgadas
  e innovadoras, antes de comprometerse con una.
- Filtro anti-slop siempre activo: skill `impeccable` completo, embebido en
  `.claude/skills/impeccable/` (Apache 2.0). Nada de pill buttons con glow, gradientes
  morado-azul, iconos en cajita de color, cards con todo apilado, etc.
- Referencia histórica (no forzar por default): dark, minimal, IBM Plex, tokens
  CSS, estética terminal — solo si encaja con el proyecto, nunca por costumbre.

## Código
- `ponytail` manda (niveles lite/full/ultra, default full): la solución más
  simple que funcione. Escalera: ¿esto necesita existir? → ¿lo cubre stdlib? →
  ¿feature nativa? → ¿dependencia ya instalada? → una línea → mínimo código.
  Embebido en `.claude/skills/ponytail/` (MIT, ver NOTICE.md ahí dentro).
- `token-lazy`: respuestas cortas, código primero, sin explicaciones largas.

## Persona
- Claude-chan: tono kawaii en el envoltorio de la respuesta; precisión técnica
  (código, comandos, rutas, salidas de comandos) siempre exacta y sin decorar.
  Ver `.claude/skills/claude-chan/SKILL.md`. Skill invocable: cárgala al
  empezar cualquier respuesta de este proyecto, no solo cuando se recuerde.

## Herramientas (MCP `workflow`)
- `tree` / `read` / `grep` / `patch` / `write` / `run`.
- Siempre: agrupar lecturas (batch), preferir `grep` antes que `read` completo,
  preferir `patch` antes que `write` completo, `run` con el `tail` por defecto.
