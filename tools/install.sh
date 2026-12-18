#!/usr/bin/env bash
# ClaudeChan — instalador por proyecto.
# Uso:  curl -fsSL https://raw.githubusercontent.com/s7lver2/ClaudeChan/main/tools/install.sh | bash
# Idempotente: si ya existe, actualiza en vez de duplicar.
set -e

REPO="https://github.com/s7lver2/ClaudeChan.git"
ROOT="$(pwd)"
DEST="$ROOT/workflow"

# Windows/git-bash no tiene python3; Linux/mac a veces no tiene python.
PY=""
for c in python3 python py; do
  if command -v "$c" >/dev/null 2>&1 && "$c" -c 'import sys; sys.exit(0 if sys.version_info[0]==3 else 1)' >/dev/null 2>&1; then
    PY="$c"; break
  fi
done
[ -n "$PY" ] || { echo "error: no encuentro Python 3 (probe python3, python, py)"; exit 1; }

# Rutas con letra de unidad (E:/...) — las entienden git-bash y Windows por igual.
abspath() { command -v cygpath >/dev/null 2>&1 && cygpath -m "$1" || echo "$1"; }

if [ -d "$DEST/.git" ]; then
  git -C "$DEST" pull --quiet
  echo "workflow actualizado en $DEST"
else
  git clone --quiet --depth 1 "$REPO" "$DEST"
  echo "workflow clonado en $DEST"
fi

"$PY" -m pip install --quiet --break-system-packages mcp 2>/dev/null \
  || "$PY" -m pip install --quiet mcp \
  || echo "aviso: no se pudo instalar 'mcp' — el MCP workflow no arrancara"
command -v node >/dev/null || echo "aviso: node no encontrado — los scripts de impeccable no correran"

mkdir -p "$ROOT/.claude/commands" "$ROOT/.claude/skills"
cp "$DEST/.claude/commands/study.md" "$ROOT/.claude/commands/study.md"

# Sin esto los skills (ponytail, impeccable, study-workflow, claude-chan) quedan
# como ficheros sueltos en workflow/ y Claude Code nunca los lista como invocables.
# Copia todo lo que haya en .claude/skills/ del workflow (incluye las skills de video si se vendorearon).
for dir in "$DEST"/.claude/skills/*/; do
  skill="$(basename "$dir")"
  rm -rf "$ROOT/.claude/skills/$skill"
  cp -r "$dir" "$ROOT/.claude/skills/$skill"
done

# El clon es un repo dentro del repo: ignorarlo o git lo trata como submodulo roto.
if git -C "$ROOT" rev-parse --is-inside-work-tree >/dev/null 2>&1 \
   && ! grep -qx "/workflow/" "$ROOT/.gitignore" 2>/dev/null; then
  printf '\n# claudechan (clon propio, se instala con tools/install.sh)\n/workflow/\n' >> "$ROOT/.gitignore"
  echo ".gitignore actualizado: /workflow/"
fi

DEST_W="$(abspath "$DEST")"

"$PY" - "$DEST_W" "$ROOT" <<'PY'
import json, os, sys
dest, root = sys.argv[1], sys.argv[2]
settings_path = os.path.join(root, ".claude", "settings.json")
os.makedirs(os.path.dirname(settings_path), exist_ok=True)
settings = json.load(open(settings_path)) if os.path.exists(settings_path) else {}
hook_cmd = f"bash {dest}/hooks/session-start.sh"
hooks = settings.setdefault("hooks", {}).setdefault("SessionStart", [])
already = any(h.get("command") == hook_cmd for e in hooks for h in e.get("hooks", []))
if not already:
    hooks.append({"hooks": [{"type": "command", "command": hook_cmd}]})
json.dump(settings, open(settings_path, "w"), indent=2, ensure_ascii=False)
print("settings.json actualizado:", settings_path)
PY

claude mcp add workflow -- "$PY" "$DEST_W/server.py" 2>/dev/null \
  || echo "MCP 'workflow' ya registrado (o CLI 'claude' no disponible aqui)"

# Mod de Desktop (panel de subagentes). Solo si no esta ya instalado; es de usuario, no de proyecto.
if command -v claude >/dev/null 2>&1; then
  if claude plugin list 2>/dev/null | grep -q "subagentes-en-vivo@claudechan"; then
    echo "subagentes-en-vivo ya instalado"
  else
    claude plugin marketplace add s7lver2/ClaudeChan >/dev/null 2>&1 || true
    claude plugin install subagentes-en-vivo@claudechan >/dev/null 2>&1 \
      && echo "subagentes-en-vivo instalado (reinicia Claude Desktop para ver el panel)" \
      || echo "aviso: instala el mod a mano: claude plugin marketplace add s7lver2/ClaudeChan && claude plugin install subagentes-en-vivo@claudechan"
  fi
fi

echo "listo — workflow instalado en este proyecto"
echo "IMPORTANTE: el MCP 'workflow' solo carga al arrancar el proceso — reinicia"
echo "esta sesion de Claude Code antes de seguir. Tras reiniciar, corre /study"
echo "para forzar la primera lectura completa de convenciones + tree del repo."