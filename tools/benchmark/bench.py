#!/usr/bin/env python3
"""Benchmark sencillo de subagentes: la misma tarea pequeña de Rust con distintos ajustes, medida con los logs.

    python bench.py                 # 4 variantes x 2 repeticiones
    python bench.py --reps 3
    python bench.py --verificar     # solo comprueba que la solución de referencia pasa los tests ocultos

Cada ejecución copia `tarea/` a `.subagentes/bench/<variante>-<n>/`, lanza Hermes con MiniMax y, al acabar, corre los tests
ocultos (`oculto/oculto.rs`) para medir calidad. Resultado: tabla en pantalla y `.subagentes/bench/resultados.json`.
"""
import argparse, json, pathlib, re, shutil, statistics as st, subprocess, sys, time
from concurrent.futures import ThreadPoolExecutor

AQUI = pathlib.Path(__file__).resolve().parent
RAIZ = AQUI.parent.parent
SALIDA = RAIZ / ".subagentes" / "bench"
MIN_TIMEOUT = 20

# nombre: (prompt, args extra de hermes). Sin --ignore-user-config se usa tu config (LSP apagado, esfuerzo medium).
VARIANTES = {
    "A-lsp-on":       ("prompt_ingenuo.md", ["--ignore-user-config"]),                  # valores de fábrica: LSP encendido
    "B-lsp-off":      ("prompt_ingenuo.md", []),                                        # tu config actual
    "C-lsp-off+guia": ("prompt_guiado.md",  []),                                        # + prompt según la skill
    "D-guia+low":     ("prompt_guiado.md",  ["--reasoning", "low"]),                    # + menos razonamiento
}


def tests_ocultos(carpeta):
    shutil.copy2(AQUI / "oculto" / "oculto.rs", carpeta / "tests" / "oculto.rs")
    r = subprocess.run(["cargo", "test", "--test", "oculto", "--quiet"], cwd=carpeta, capture_output=True, text=True, timeout=300)
    m = re.search(r"(\d+) passed; (\d+) failed", r.stdout + r.stderr)
    return (int(m[1]), int(m[2])) if m else (0, 99)


def ejecutar(nombre, rep):
    prompt, extra = VARIANTES[nombre]
    carpeta = SALIDA / f"{nombre}-{rep}"
    shutil.rmtree(carpeta, ignore_errors=True)
    shutil.copytree(AQUI / "tarea", carpeta)
    shutil.copy2(AQUI / prompt, carpeta / "prompt.md")
    msg = "Lee el archivo prompt.md de este directorio y cumple sus instrucciones al pie de la letra."
    cmd = [shutil.which("hermes") or "hermes", "chat", "--provider", "minimax", "-m", "MiniMax-M4", "-q", msg,
           "--format", "stream-json", "--yolo", *extra]
    t0 = time.time()
    with open(carpeta / "salida.log", "w", encoding="utf-8", errors="replace") as log:
        try:
            subprocess.run(cmd, cwd=carpeta, stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT, timeout=MIN_TIMEOUT * 60)
            fin = "ok"
        except subprocess.TimeoutExpired:
            fin = "timeout"
    seg = time.time() - t0
    try:
        ok, mal = tests_ocultos(carpeta)
    except Exception:
        ok, mal = 0, 99
    return medir(nombre, rep, carpeta / "salida.log", seg, fin, ok, mal)


def medir(nombre, rep, log, seg, fin, ok, mal):
    ev = []
    for l in log.read_text(encoding="utf-8", errors="replace").splitlines():
        if l.startswith("{"):
            try:
                ev.append(json.loads(l))
            except ValueError:
                pass
    ts = [e for e in ev if "timestamp" in e]
    turnos, prev, D, pend = 0, "system", {}, {}
    for e in ts:
        k = e["type"]
        if k in ("text", "tool_use") and prev in ("tool_result", "system"):
            turnos += 1
        prev = k
        if k == "tool_result":
            D.setdefault(e["name"], []).append((e.get("duration_ms") or 0) / 1000)
    res = [e for e in ev if e["type"] == "result"]
    tk = res[-1].get("tokens", {}) if res else {}
    med = lambda n: round(st.median(D[n]), 1) if D.get(n) else None
    return dict(variante=nombre, rep=rep, fin=fin, seg=round(seg), turnos=turnos,
                llamadas=sum(len(v) for v in D.values()), ent=tk.get("input", 0), sal=tk.get("output", 0),
                patch=med("patch"), write=med("write_file"), term=med("terminal"),
                tests_ok=ok, tests_mal=mal)


def tabla(rs):
    print(f"\n{'variante':<16}{'rep':>4}{'seg':>6}{'turnos':>7}{'llam':>6}{'tok_ent':>9}{'tok_sal':>9}{'patch':>7}{'write':>7}{'tests':>8}")
    for r in sorted(rs, key=lambda r: (r["variante"], r["rep"])):
        print(f"{r['variante']:<16}{r['rep']:>4}{r['seg']:>6}{r['turnos']:>7}{r['llamadas']:>6}{r['ent']:>9}{r['sal']:>9}"
              f"{str(r['patch']):>7}{str(r['write']):>7}{r['tests_ok']:>5}/{r['tests_ok'] + r['tests_mal']:<2}")
    print("\nMedianas por variante")
    for v in VARIANTES:
        g = [r for r in rs if r["variante"] == v]
        if g:
            m = lambda k: round(st.median(r[k] for r in g))
            print(f"  {v:<16} {m('seg')} s · {m('turnos')} turnos · {m('sal')} tok salida · {m('ent')} tok entrada · "
                  f"tests {sum(r['tests_ok'] for r in g)}/{sum(r['tests_ok'] + r['tests_mal'] for r in g)}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--reps", type=int, default=2)
    ap.add_argument("--paralelo", type=int, default=4)
    ap.add_argument("--verificar", action="store_true")
    a = ap.parse_args()
    SALIDA.mkdir(parents=True, exist_ok=True)
    (SALIDA / ".gitignore").write_text("*\n", encoding="utf-8")
    if a.verificar:
        c = SALIDA / "referencia"
        shutil.rmtree(c, ignore_errors=True)
        shutil.copytree(AQUI / "tarea", c)
        shutil.copy2(AQUI / "referencia_lib.rs", c / "src" / "lib.rs")
        print("referencia: tests ocultos ok/mal =", tests_ocultos(c))
        return
    trabajos = [(v, r) for r in range(1, a.reps + 1) for v in VARIANTES]
    print(f"{len(trabajos)} ejecuciones, {a.paralelo} a la vez. Tarda unos minutos y gasta unos céntimos de MiniMax.", flush=True)
    with ThreadPoolExecutor(a.paralelo) as ex:
        rs = []
        for r in ex.map(lambda t: ejecutar(*t), trabajos):
            rs.append(r)
            print(f"  {r['variante']}-{r['rep']}: {r['seg']} s, tests {r['tests_ok']}/{r['tests_ok'] + r['tests_mal']}", flush=True)
    (SALIDA / "resultados.json").write_text(json.dumps(rs, indent=1), encoding="utf-8")
    tabla(rs)


if __name__ == "__main__":
    main()
