#!/usr/bin/env python3
"""Lanza subagentes externos con hermes u opencode (máximo 4 a la vez).

  python lanzar.py lote tareas.json [--simular]
  python lanzar.py vision --cli opencode --modelo nemotron

tareas.json (rutas relativas al propio archivo):
  {"tareas": [{
     "id": "hero", "cli": "opencode", "modelo": "minimax",
     "cwd": "../wt-hero", "prompt": "prompts/hero.md",
     "material": ["capturas/mockup"],
     "adjuntar": ["mockup/hojas/hoja_001.png"],
     "timeout_min": 30, "auto_aprobar": false, "guia": true
  }]}

Cada tarea recibe en <cwd>/.subagentes/<id>/ su prompt y su material. En el prompt,
{CARPETA} y {HERRAMIENTAS} se sustituyen por las rutas relativas correspondientes.
Se antepone guia.md (reglas para ir rápido; "guia": false en una tarea la omite). En proyectos
Rust se comparte un CARGO_TARGET_DIR entre worktrees y se precompila una vez antes de lanzar
(--sin-precompilar lo evita; una CARGO_TARGET_DIR ya definida en el entorno se respeta).
"""
import argparse
import json
import os
import pathlib
import random
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed

AQUI = pathlib.Path(__file__).resolve().parent
MODELOS = json.loads((AQUI / "modelos.json").read_text(encoding="utf-8"))
MAX_EXTERNOS = 4
EUR_POR_USD = float(os.environ.get("EUR_POR_USD", "0.92"))  # supuesto, ajústalo con la variable de entorno

# Índice que lee el panel "subagentes-en-vivo" (un mod de Claude Desktop): se escribe
# en .subagentes/vivo.json del directorio desde el que se ejecuta este script, que debe
# ser la raíz del proyecto de la sesión. Sin el mod no estorba: son 2 KB.
_candado = threading.Lock()
_procesos = {}      # id -> Popen, para poder detener una tarea desde el panel
_detenidas = set()  # ids que el usuario ha parado
_indice = {"lote": 0, "tareas": []}
_ruta_indice = None
_entorno_extra = {}  # variables para los agentes (p. ej. CARGO_TARGET_DIR compartido)


def _leer():
    try:
        return json.loads(_ruta_indice.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {"lote": 0, "tareas": []}


def indice_iniciar(tareas, archivo=None):
    """Añade las tareas al índice sin borrar las de otros lotes que sigan en marcha."""
    global _ruta_indice
    _ruta_indice = pathlib.Path.cwd() / ".subagentes" / "vivo.json"
    nuevas = [{"id": t["id"], "modelo": t["modelo"], "cli": t["cli"], "estado": "EN_COLA",
               "inicio_ms": 0, "fin_ms": None, "log": "",
               "precio": [*MODELOS[t["modelo"]].get("precio_usd_mtok", [0, 0]), EUR_POR_USD]} for t in tareas]
    with _candado:
        previo = _leer()["tareas"] if _ruta_indice.exists() else []
        ids = {t["id"] for t in nuevas}
        _indice["lote"] = int(time.time() * 1000)
        if archivo is not None:
            # Cómo relanzar una tarea suelta: lo usa el botón «reintentar» del panel.
            _indice["lanzar"] = [sys.executable, str(pathlib.Path(__file__).resolve()), "lote", str(archivo)]
        _indice["tareas"] = [f for f in previo if f["id"] not in ids] + nuevas
        _guardar()


def indice_actualizar(id_, **campos):
    if _ruta_indice is None:
        return
    with _candado:
        # Se relee el archivo: otro lanzar.py puede haber añadido o cambiado filas desde la última vez.
        _indice["tareas"] = _leer()["tareas"]
        for fila in _indice["tareas"]:
            if fila["id"] == id_:
                fila.update(campos)
        _guardar()


def _guardar():
    _ruta_indice.parent.mkdir(parents=True, exist_ok=True)
    temporal = _ruta_indice.with_suffix(".tmp")
    temporal.write_text(json.dumps(_indice, ensure_ascii=False), encoding="utf-8")
    os.replace(temporal, _ruta_indice)  # el panel nunca lee un archivo a medias


CUOTA_URL = "https://api.minimax.io/backend/account/token_plan/remains_percent"


def clave_minimax():
    """La clave del plan, buscada siempre fuera del repo: variable de entorno, ~/.claudechan/minimax_key,
    el config.toml de claudussy o el .env que Hermes ya tiene. Nunca se escribe ni se imprime."""
    if os.environ.get("MINIMAX_API_KEY"):
        return os.environ["MINIMAX_API_KEY"].strip()
    propio = pathlib.Path.home() / ".claudechan" / "minimax_key"
    try:
        if propio.is_file():
            return propio.read_text(encoding="utf-8").strip() or None
    except OSError:
        pass
    # claudussy: [providers.minimax] key = "..." (o "env:NOMBRE") en su config.toml
    for base in (os.environ.get("APPDATA"), str(pathlib.Path.home() / ".config")):
        if not base:
            continue
        try:
            seccion = False
            for linea in (pathlib.Path(base) / "claudussy" / "config.toml").read_text(encoding="utf-8").splitlines():
                t = linea.strip()
                if t.startswith("["):
                    seccion = t == "[providers.minimax]"
                    continue
                m = seccion and re.match(r'key\s*=\s*["\']?([^"\'#\s]+)', t)
                if m:
                    v = m.group(1)
                    return (os.environ.get(v[4:]) if v.startswith("env:") else v) or None
        except OSError:
            continue
    hogares = [os.environ.get("HERMES_HOME"), os.path.join(os.environ.get("LOCALAPPDATA", ""), "hermes"),
               str(pathlib.Path.home() / ".hermes")]
    for h in filter(None, hogares):
        try:
            for linea in (pathlib.Path(h) / ".env").read_text(encoding="utf-8").splitlines():
                m = re.match(r"\s*MINIMAX_API_KEY\s*=\s*(.+?)\s*$", linea)
                if m:
                    return m.group(1).strip("\"'")
        except OSError:
            continue
    return None


def cuota_minimax():
    """Porcentaje usado del plan de MiniMax (ventana de 5 h y semanal), o None sin clave o sin red.
    Necesita la clave del plan en MINIMAX_API_KEY; la API solo da porcentajes, no tokens absolutos."""
    clave = clave_minimax()
    if not clave:
        return None
    try:
        req = urllib.request.Request(CUOTA_URL, headers={"Authorization": f"Bearer {clave}"})
        with urllib.request.urlopen(req, timeout=10) as r:
            d = json.load(r)
        m = d["model_remains"][0]
        return {"p5": m["current_interval_used_percent"], "pw": m["current_weekly_used_percent"],
                "fin5_ms": m["end_time"], "finw_ms": m["weekly_end_time"],
                "estado5": m["current_interval_status"], "ts": int(time.time() * 1000)}
    except Exception:
        return None


def ordenes_vigilar(parar):
    """Atiende .subagentes/ordenes.json, que escribe el panel: {"ordenes": [{"n": 3, "accion": "detener", "id": "ana"}]}."""
    ruta = pathlib.Path.cwd() / ".subagentes" / "ordenes.json"

    def leer():
        try:
            return json.loads(ruta.read_text(encoding="utf-8")).get("ordenes", [])
        except (OSError, ValueError):
            return []

    vistas = max((o.get("n", 0) for o in leer()), default=0)  # lo anterior a este lote no cuenta
    while not parar.is_set():
        for o in sorted(leer(), key=lambda x: x.get("n", 0)):
            if o.get("n", 0) <= vistas:
                continue
            vistas = o["n"]
            p = _procesos.get(o.get("id"))
            if o.get("accion") == "detener" and p is not None:
                _detenidas.add(o["id"])
                matar(p)
        parar.wait(1)


def cuota_vigilar(parar):
    while not parar.is_set():
        c = cuota_minimax()
        if c is not None:
            with _candado:
                _indice["tareas"] = _leer()["tareas"]
                _indice["plan"] = c
                _guardar()
        parar.wait(60)


def pulso_vigilar(parar):
    """Latido: cada 5 s marca `pulso` en las tareas que este proceso tiene vivas. Si alguien mata el lanzador
    (TaskStop, cerrar la terminal) el estado EN_CURSO se queda escrito; sin latido, el panel sabe que murió."""
    while not parar.is_set():
        vivas = list(_procesos)
        if vivas:
            ahora = int(time.time() * 1000)
            with _candado:
                _indice["tareas"] = _leer()["tareas"]
                for fila in _indice["tareas"]:
                    if fila["id"] in vivas:
                        fila["pulso"] = ahora
                _guardar()
        parar.wait(5)


def orden(cli, modelo, mensaje, imagenes, auto):
    conf = MODELOS[modelo][cli]
    ejecutable = shutil.which(cli) or cli
    if cli == "hermes":
        # stream-json: una línea JSON por evento (texto, herramienta y su resultado, tokens reales).
        # El panel en vivo lo convierte en conversación; sin él habría que adivinar sobre texto plano.
        o = [ejecutable, "chat", "--provider", conf["provider"], "-m", conf["model"], "-q", mensaje,
             "--format", "stream-json"]
        if imagenes:
            o += ["--image", str(imagenes[0])]  # hermes admite una; el resto las abre el agente
        if auto:
            o.append("--yolo")
    else:
        # El mensaje va antes de --file para que no se interprete como otro archivo.
        o = [ejecutable, "run", mensaje, "--model", conf["model"], "--format", "json"]
        for imagen in imagenes:
            o += ["--file", str(imagen)]
        if auto:
            o.append("--auto")
    return o


def matar(p):
    if os.name == "nt":
        subprocess.run(["taskkill", "/F", "/T", "/PID", str(p.pid)], capture_output=True)
    else:
        os.killpg(p.pid, signal.SIGKILL)


def correr(o, cwd, registro, minutos, id_=None):
    # Sin colores y sin búfer, para que lo que escribe el agente llegue al log (y al panel) al momento.
    entorno = {**os.environ, **_entorno_extra, "NO_COLOR": "1", "PYTHONUNBUFFERED": "1", "FORCE_COLOR": "0"}
    with open(registro, "w", encoding="utf-8", errors="replace") as log:
        p = subprocess.Popen(o, cwd=cwd, stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT,
                             env=entorno, start_new_session=os.name != "nt")
        if id_:
            _procesos[id_] = p
            indice_actualizar(id_, pid=p.pid)  # el panel puede matarlo aunque este lanzador muera
        try:
            return p.wait(timeout=minutos * 60)
        except subprocess.TimeoutExpired:
            matar(p)
            p.wait()
            return "timeout"
        finally:
            _procesos.pop(id_, None)


def preparar(tarea, base):
    cwd = (base / tarea["cwd"]).resolve()
    raiz = cwd / ".subagentes"
    carpeta = raiz / tarea["id"]
    shutil.rmtree(carpeta, ignore_errors=True)
    (carpeta / "material").mkdir(parents=True)
    (raiz / ".gitignore").write_text("*\n", encoding="utf-8")
    herramientas = raiz / "herramientas"
    herramientas.mkdir(exist_ok=True)
    for script in ("capturar.py", "comparar.py"):
        shutil.copy2(AQUI / script, herramientas / script)
    for origen in tarea.get("material", []):
        origen = (base / origen).resolve()
        destino = carpeta / "material" / origen.name
        if origen.is_dir():
            shutil.copytree(origen, destino)
        else:
            shutil.copy2(origen, destino)
    relativa = f".subagentes/{tarea['id']}"
    texto = (base / tarea["prompt"]).read_text(encoding="utf-8")
    if tarea.get("guia", True):
        texto = (AQUI / "guia.md").read_text(encoding="utf-8") + texto
    texto = texto.replace("{CARPETA}", relativa).replace("{HERRAMIENTAS}", ".subagentes/herramientas")
    (carpeta / "prompt.md").write_text(texto, encoding="utf-8")
    imagenes = [carpeta / "material" / a for a in tarea.get("adjuntar", [])]
    for imagen in imagenes:
        if not imagen.is_file():
            raise FileNotFoundError(f"adjunto no encontrado: {imagen}")
    return cwd, carpeta, imagenes


def validar(tareas, base, simular):
    errores, ids, cwds = [], set(), []
    for t in tareas:
        falta = [k for k in ("id", "cli", "modelo", "cwd", "prompt") if k not in t]
        if falta:
            errores.append(f"{t.get('id', '?')}: faltan campos {falta}")
            continue
        if not re.fullmatch(r"[A-Za-z0-9_-]+", t["id"]) or t["id"] in ids or t["id"] == "herramientas":
            errores.append(f"{t['id']}: id inválido o repetido")
        ids.add(t["id"])
        if t["cli"] not in ("hermes", "opencode"):
            errores.append(f"{t['id']}: cli debe ser hermes u opencode")
        elif t["modelo"] not in MODELOS or t["cli"] not in MODELOS[t["modelo"]]:
            errores.append(f"{t['id']}: el modelo {t['modelo']!r} no está disponible en {t['cli']}")
        elif not simular and not shutil.which(t["cli"]):
            errores.append(f"{t['id']}: {t['cli']} no está en el PATH")
        if not (base / t["cwd"]).is_dir():
            errores.append(f"{t['id']}: no existe el cwd {t['cwd']}")
        else:
            cwds.append((base / t["cwd"]).resolve())
        for ruta in [t["prompt"], *t.get("material", [])]:
            if not (base / ruta).exists():
                errores.append(f"{t['id']}: no existe {ruta}")
    if errores:
        sys.exit("Lote no lanzado:\n  " + "\n  ".join(errores))
    if len(cwds) != len(set(cwds)):
        print("AVISO: varias tareas comparten cwd; deben tocar archivos distintos.")


def ejecutar_tarea(t, base, simular):
    cwd, carpeta, imagenes = preparar(t, base)
    rel = f".subagentes/{t['id']}"
    mensaje = (f"Lee el archivo {rel}/prompt.md y cumple sus instrucciones al pie de la letra. "
               f"Al terminar escribe tu informe en {rel}/informe.md.")
    o = orden(t["cli"], t["modelo"], mensaje, imagenes, t.get("auto_aprobar", False))
    if simular:
        return {"id": t["id"], "estado": "SIMULADO", "orden": o}
    minutos = t.get("timeout_min", 90 if MODELOS[t["modelo"]]["lento"] else 30)
    indice_actualizar(t["id"], estado="EN_CURSO", inicio_ms=int(time.time() * 1000),
                      log=str(carpeta / "salida.log"))
    (carpeta / "salida.log").touch()
    codigo = correr(o, cwd, carpeta / "salida.log", minutos, t["id"])
    informe = carpeta / "informe.md"
    estado = "SIN_INFORME"
    if t["id"] in _detenidas:
        estado = "DETENIDO"
    elif codigo == "timeout":
        estado = "TIMEOUT"
    elif codigo != 0:
        estado = f"ERROR_{codigo}"
    elif informe.is_file():
        m = re.findall(r"ESTADO:\W*(DONE_WITH_CONCERNS|DONE|NEEDS_CONTEXT|BLOCKED)",
                       informe.read_text(encoding="utf-8", errors="replace"))
        estado = m[-1] if m else "SIN_ESTADO"
    indice_actualizar(t["id"], estado=estado, fin_ms=int(time.time() * 1000))
    return {"id": t["id"], "modelo": t["modelo"], "cli": t["cli"], "estado": estado,
            "informe": str(informe), "log": str(carpeta / "salida.log")}


def preparar_cargo(cwds, base, precompilar):
    """Rust: un target compartido entre worktrees y una compilación previa, para que ningún agente pague el build en frío."""
    rust = [c for c in dict.fromkeys(cwds) if (c / "Cargo.toml").is_file()]
    if not rust:
        return
    destino = os.environ.get("CARGO_TARGET_DIR")
    if not destino:
        destino = str(base / ".subagentes" / "target")
        (base / ".subagentes").mkdir(exist_ok=True)
        (base / ".subagentes" / ".gitignore").write_text("*\n", encoding="utf-8")
        _entorno_extra["CARGO_TARGET_DIR"] = destino
    if precompilar and shutil.which("cargo"):
        print(f"Precompilando {rust[0].name} en {destino} (una vez, para todos)…", flush=True)
        t0 = time.time()
        r = subprocess.run(["cargo", "test", "--workspace", "--no-run"], cwd=rust[0], capture_output=True,
                           env={**os.environ, **_entorno_extra}, timeout=900)
        print(f"  {'listo' if r.returncode == 0 else 'falló (no es grave; los agentes compilan igualmente)'} "
              f"en {time.time() - t0:.0f} s", flush=True)


def lote(args):
    archivo = pathlib.Path(args.archivo).resolve()
    tareas = json.loads(archivo.read_text(encoding="utf-8"))["tareas"]
    if args.solo:
        pedidas = set(args.solo.split(","))
        tareas = [t for t in tareas if t.get("id") in pedidas]
        if not tareas:
            sys.exit(f"ninguna tarea con id {args.solo}")
    validar(tareas, archivo.parent, args.simular)
    for t in tareas:
        if MODELOS[t["modelo"]]["lento"]:
            print(f"AVISO: {t['id']} usa {MODELOS[t['modelo']]['nombre']}, extremadamente lento.")
    print(f"{len(tareas)} tareas, máximo {MAX_EXTERNOS} en paralelo.", flush=True)
    if not args.simular:
        try:
            preparar_cargo([(archivo.parent / t["cwd"]).resolve() for t in tareas], archivo.parent,
                           not args.sin_precompilar)
        except Exception as e:
            print(f"AVISO: no se pudo preparar cargo: {e}", flush=True)
    parar = threading.Event()
    if not args.simular:
        indice_iniciar(tareas, archivo)
        threading.Thread(target=cuota_vigilar, args=(parar,), daemon=True).start()
        threading.Thread(target=ordenes_vigilar, args=(parar,), daemon=True).start()
        threading.Thread(target=pulso_vigilar, args=(parar,), daemon=True).start()
    resultados = []
    with ThreadPoolExecutor(MAX_EXTERNOS) as grupo:
        futuros = {grupo.submit(ejecutar_tarea, t, archivo.parent, args.simular): t["id"] for t in tareas}
        for f in as_completed(futuros):
            try:
                r = f.result()
            except Exception as e:  # una tarea rota no debe tumbar las demás
                r = {"id": futuros[f], "estado": "ERROR_LANZADOR", "detalle": str(e)}
                indice_actualizar(r["id"], estado="ERROR_LANZADOR", fin_ms=int(time.time() * 1000))
            resultados.append(r)
            print(json.dumps(r, ensure_ascii=False), flush=True)
    parar.set()
    if not args.simular and not args.solo:
        archivo.with_suffix(".resultados.json").write_text(
            json.dumps(resultados, ensure_ascii=False, indent=1), encoding="utf-8")
    sys.exit(0 if all(r["estado"] in ("DONE", "DONE_WITH_CONCERNS", "SIMULADO") for r in resultados) else 1)


def cuota(args):
    """Consulta el plan de MiniMax una vez y lo deja en .subagentes/vivo.json para el panel."""
    global _ruta_indice
    _ruta_indice = pathlib.Path.cwd() / ".subagentes" / "vivo.json"
    if clave_minimax() is None:
        sys.exit("sin clave: define MINIMAX_API_KEY, ~/.claudechan/minimax_key, o usa la de claudussy/Hermes")
    c = cuota_minimax()
    if c is None:
        sys.exit("la clave no sirvió para consultar el plan (¿es la clave del plan M Plan?)")
    with _candado:
        previo = _leer()
        _indice.update(previo)
        _indice["plan"] = c
        _indice.setdefault("lanzar", [sys.executable, str(pathlib.Path(__file__).resolve())])  # el panel se refresca solo
        _guardar()
    print(f"5 h: {c['p5']} · semana: {c['pw']}")


def vision(args):
    """Comprueba que el modelo ve imágenes de verdad y no las ignora en silencio."""
    from PIL import Image, ImageDraw

    if args.cli not in MODELOS.get(args.modelo, {}):
        sys.exit(f"{args.modelo!r} no está disponible en {args.cli}")
    codigo = "".join(random.choice("23456789") for _ in range(6))
    with tempfile.TemporaryDirectory() as d:
        im = Image.new("RGB", (120, 40), "white")
        ImageDraw.Draw(im).text((40, 14), codigo, fill="black")
        ruta = pathlib.Path(d) / "prueba.png"
        im.resize((960, 320), Image.NEAREST).save(ruta)
        mensaje = "Mira la imagen adjunta (prueba.png) y responde solo con el número que aparece en ella."
        registro = pathlib.Path(d) / "log.txt"
        estado = correr(orden(args.cli, args.modelo, mensaje, [ruta], False), d, registro,
                        15 if MODELOS[args.modelo]["lento"] else 4)
        salida = registro.read_text(encoding="utf-8", errors="replace")
    visto = codigo in re.sub(r"\s", "", salida)
    print(f"{'VE' if visto else 'NO VE'} imágenes: {args.modelo} en {args.cli} (código {codigo}, fin: {estado})")
    if not visto:
        print(salida[-1500:])
    sys.exit(0 if visto else 1)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    a = sub.add_parser("lote")
    a.add_argument("archivo")
    a.add_argument("--sin-precompilar", action="store_true", help="no compilar una vez antes de lanzar (Rust)")
    a.add_argument("--simular", action="store_true", help="prepara todo y muestra las órdenes sin lanzar")
    a.add_argument("--solo", help="ids separados por comas: relanza solo esas tareas")
    a.set_defaults(f=lote)
    sub.add_parser("cuota").set_defaults(f=cuota)
    b = sub.add_parser("vision")
    b.add_argument("--cli", required=True, choices=["hermes", "opencode"])
    b.add_argument("--modelo", required=True, choices=list(MODELOS))
    b.set_defaults(f=vision)
    args = ap.parse_args()
    args.f(args)


if __name__ == "__main__":
    main()
