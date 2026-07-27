"""
workflow-mcp — servidor MCP local de bajo consumo de tokens.

Filosofía: cada tool devuelve lo MÍNIMO necesario, no un dump completo.
Instala:  pip install mcp
Registra: claude mcp add workflow -- python /ruta/a/server.py
"""

import os
import re
import pathlib
import subprocess

from mcp.server.fastmcp import FastMCP

mcp = FastMCP("workflow")

IGNORE_DIRS = {".git", "node_modules", "dist", "build", "__pycache__", ".venv", "target", ".next"}
MAX_OUTPUT = 4000  # cap de caracteres por respuesta


def _cap(text: str, limit: int = MAX_OUTPUT) -> str:
    if len(text) <= limit:
        return text
    return text[:limit] + f"\n...[truncado, {len(text) - limit} chars más — usa un rango de líneas o grep() para acotar]"


@mcp.tool()
def tree(path: str = ".", depth: int = 2) -> str:
    """Listado ligero de directorio, ignora .git/node_modules/etc, profundidad limitada.
    Úsalo UNA vez al empezar a explorar un repo, en vez de varios ls/view sueltos."""
    base = pathlib.Path(path)
    lines: list[str] = []

    def walk(p: pathlib.Path, d: int):
        if d > depth:
            return
        try:
            entries = sorted(p.iterdir())
        except Exception:
            return
        for e in entries:
            if e.name in IGNORE_DIRS:
                continue
            lines.append("  " * d + e.name + ("/" if e.is_dir() else ""))
            if e.is_dir():
                walk(e, d + 1)

    walk(base, 0)
    return _cap("\n".join(lines) or "(vacío)")


@mcp.tool()
def read(paths: list[str]) -> str:
    """Lee uno o varios archivos EN UNA SOLA LLAMADA. Cada elemento puede ser 'archivo.py'
    o 'archivo.py:10-40' para un rango de líneas. SIEMPRE agrupa varios archivos en una
    sola llamada en vez de llamar read() repetidamente uno por uno."""
    out = []
    for p in paths:
        path, line_range = p, None
        if ":" in p:
            candidate, rng = p.rsplit(":", 1)
            if re.fullmatch(r"\d+-\d+", rng):
                a, b = map(int, rng.split("-"))
                path, line_range = candidate, (a, b)
        try:
            with open(path, errors="ignore") as f:
                lines = f.readlines()
            if line_range:
                a, b = line_range
                content = "".join(lines[a - 1 : b])
                header = f"--- {path}:{a}-{b} ---"
            else:
                content = "".join(lines)
                header = f"--- {path} ({len(lines)} líneas) ---"
            out.append(header + "\n" + _cap(content))
        except Exception as e:
            out.append(f"--- {path} ERROR: {e} ---")
    return "\n\n".join(out)


@mcp.tool()
def grep(pattern: str, glob: str = "**/*", max_results: int = 30) -> str:
    """Busca un patrón (regex) en el repo. Devuelve SOLO archivo:línea:coincidencia,
    no archivos completos. Prefiere esto sobre read() cuando solo necesitas encontrar
    DÓNDE está algo, no leer el archivo entero."""
    results = []
    try:
        regex = re.compile(pattern)
    except re.error as e:
        return f"ERROR regex inválida: {e}"
    for path in pathlib.Path(".").glob(glob):
        if not path.is_file() or any(part in IGNORE_DIRS for part in path.parts):
            continue
        try:
            with open(path, errors="ignore") as f:
                for i, line in enumerate(f, 1):
                    if regex.search(line):
                        results.append(f"{path}:{i}: {line.strip()}")
                        if len(results) >= max_results:
                            return "\n".join(results) + f"\n...[tope de {max_results}, acota el patrón/glob para más]"
        except Exception:
            continue
    return "\n".join(results) if results else "sin coincidencias"


@mcp.tool()
def patch(path: str, old: str, new: str) -> str:
    """Reemplaza UNA ocurrencia exacta de `old` por `new` en un archivo existente.
    Prefiere esto SIEMPRE sobre write() para editar — cuesta muchos menos tokens
    que reenviar el archivo completo."""
    with open(path) as f:
        content = f.read()
    count = content.count(old)
    if count != 1:
        return f"ERROR: 'old' aparece {count} veces, debe ser exactamente 1. Amplíalo para que sea único."
    with open(path, "w") as f:
        f.write(content.replace(old, new, 1))
    return f"OK: patch aplicado en {path}"


@mcp.tool()
def write(path: str, content: str) -> str:
    """Crea un archivo nuevo o sobrescribe uno existente por completo.
    Úsalo solo para archivos nuevos o reescrituras totales — para editar algo
    que ya existe, usa patch(), es más barato."""
    d = os.path.dirname(path)
    if d:
        os.makedirs(d, exist_ok=True)
    with open(path, "w") as f:
        f.write(content)
    return f"OK: {path} escrito ({len(content)} chars)"


@mcp.tool()
def run(cmd: str, timeout: int = 60, tail: int = 60) -> str:
    """Ejecuta un comando de shell (tools/build.py, tools/package.py, git, etc).
    La salida viene RECORTADA: si el comando tuvo éxito, solo se devuelven las
    últimas `tail` líneas de stdout; si falló, se devuelve el stderr completo.
    Sube `tail` solo si de verdad necesitas más contexto."""
    try:
        result = subprocess.run(cmd, shell=True, capture_output=True, text=True, timeout=timeout)
    except subprocess.TimeoutExpired:
        return f"ERROR: comando excedió {timeout}s"

    out_lines = result.stdout.splitlines()
    shown = out_lines[-tail:] if len(out_lines) > tail else out_lines
    parts = [f"exit={result.returncode}"]
    if shown:
        parts.append(f"stdout (últimas {len(shown)} líneas):\n" + "\n".join(shown))
    if result.returncode != 0 and result.stderr.strip():
        parts.append("stderr:\n" + _cap(result.stderr))
    return "\n\n".join(parts)


if __name__ == "__main__":
    mcp.run()
