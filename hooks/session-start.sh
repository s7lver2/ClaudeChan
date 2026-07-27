#!/usr/bin/env bash
# Se registra en .claude/settings.json bajo hooks.SessionStart (ver README).
# Su stdout se añade como contexto al arrancar la sesión.
cat "$(dirname "$0")/../PROJECT-CONVENTIONS.md"
