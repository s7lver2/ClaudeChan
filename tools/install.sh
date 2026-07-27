#!/usr/bin/env bash
# ClaudeChan — instalador por proyecto.
# Uso:  curl -fsSL https://raw.githubusercontent.com/s7lver2/ClaudeChan/main/tools/install.sh | bash
# Idempotente: si ya existe, actualiza en vez de duplicar.
set -e

REPO="https://github.com/s7lver2/ClaudeChan.git"
ROOT="$(pwd)"
DEST="$ROOT/workflow"

if [ -d "$DEST/.git" ]; then
  git -C "$DEST" pull --quiet
  echo "workflow actualizado en $DEST"
else
  git clone --quiet --depth 1 "$REPO" "$DEST"
  echo "workflow clonado en $DEST"
fi

pip install --quiet --break-system-packages mcp 2>/dev/null || pip install --quiet mcp
command -v node >/dev/null || echo "aviso: node no encontrado — los scripts de impeccable no correran"

mkdir -p "$ROOT/.claude/commands"
cp "$DEST/.claude/commands/study.md" "$ROOT/.claude/commands/study.md"

python3 - "$DEST" "$ROOT" <<'PY'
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

claude mcp add workflow -- python "$DEST/server.py" 2>/dev/null \
  || echo "MCP 'workflow' ya registrado (o CLI 'claude' no disponible aqui)"

echo "listo — workflow activo en este proyecto"