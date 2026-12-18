#!/usr/bin/env python3
"""Captura un mockup (HTML, URL o vídeo) frame a frame.

Ejemplos:
  python capturar.py mockup.html --salida capturas/mockup
  python capturar.py http://localhost:3000 --salida capturas/impl --fps 60 --duracion 2000
  python capturar.py mockup.html --salida capturas/btn --acciones acciones.json --selector ".card" --escala 2
  python capturar.py grabacion.mp4 --salida capturas/video --fps 0      (0 = todos los frames)

acciones.json (tiempos en ms virtuales):
  [{"t": 500, "accion": "hover", "selector": "#cta"},
   {"t": 900, "accion": "click", "selector": "#cta"},
   {"t": 1500, "accion": "scroll", "y": 600},
   {"t": 1800, "accion": "tecla", "tecla": "Escape"}]

Genera en --salida:
  frames/      un PNG por frame
  hojas/       hojas de contacto con los frames que cambian, etiquetados en ms
  manifest.json, y para HTML: estilos.json, animaciones.json, pagina.png
"""
import argparse
import json
import pathlib
import shutil
import subprocess
import sys

from PIL import Image, ImageChops, ImageDraw

VIDEO = {".mp4", ".webm", ".mov", ".mkv", ".gif", ".avi"}
MAX_FRAMES = 900

# Congela las animaciones CSS / Web Animations y las coloca en el instante t.
SINCRONIZAR = """
(t) => {
  const vistos = window.__vistos || (window.__vistos = new Map());
  const info = window.__info || (window.__info = []);
  const ruta = (el) => {
    const p = [];
    while (el && el.nodeType === 1 && el !== document.body) {
      if (el.id) { p.unshift('#' + el.id); break; }
      const n = el.parentElement ? [...el.parentElement.children].indexOf(el) + 1 : 1;
      p.unshift(el.tagName.toLowerCase() + ':nth-child(' + n + ')');
      el = el.parentElement;
    }
    return p.join(' > ') || 'body';
  };
  for (const a of document.getAnimations()) {
    let v = vistos.get(a);
    if (!v) {
      v = { t0: t, hecho: false };
      vistos.set(a, v);
      const e = a.effect;
      info.push({
        tipo: a.constructor.name,
        nombre: a.animationName || a.transitionProperty || a.id || '',
        objetivo: e && e.target ? ruta(e.target) + (e.pseudoElement || '') : '',
        aparece_ms: t,
        timing: e ? e.getTiming() : null,
        keyframes: e && e.getKeyframes ? e.getKeyframes() : []
      });
    }
    if (v.hecho) continue;
    const fin = a.effect ? a.effect.getComputedTiming().endTime : Infinity;
    const local = t - v.t0;
    a.pause();
    if (Number.isFinite(fin) && local >= fin) { a.finish(); v.hecho = true; }
    else a.currentTime = local;
  }
}
"""

DURACION_AUTO = """
() => Math.max(0, ...document.getAnimations().map(a => {
  const c = a.effect.getComputedTiming();
  return Number.isFinite(c.endTime) ? c.endTime : (c.delay + 2 * (c.duration || 0));
}))
"""

ESTILOS = """
() => {
  const props = ['display','position','color','background-color','background-image','font-family',
    'font-size','font-weight','line-height','letter-spacing','text-transform','padding','margin','gap',
    'border','border-radius','box-shadow','opacity','transform','filter','backdrop-filter',
    'mix-blend-mode','transition','animation','z-index','grid-template-columns','flex-direction',
    'justify-content','align-items'];
  const vacio = ['none','normal','auto','0px','rgba(0, 0, 0, 0)','all 0s ease 0s'];
  const ruta = (el) => {
    const p = [];
    while (el && el !== document.body) {
      if (el.id) { p.unshift('#' + el.id); break; }
      const n = [...el.parentElement.children].indexOf(el) + 1;
      p.unshift(el.tagName.toLowerCase() + ':nth-child(' + n + ')');
      el = el.parentElement;
    }
    return p.join(' > ') || 'body';
  };
  const elementos = [];
  for (const el of [document.body, ...document.body.querySelectorAll('*')]) {
    if (['SCRIPT','STYLE','NOSCRIPT'].includes(el.tagName)) continue;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) continue;
    const s = getComputedStyle(el);
    if (s.visibility === 'hidden') continue;
    const estilo = {};
    for (const p of props) { const v = s.getPropertyValue(p); if (v && !vacio.includes(v)) estilo[p] = v; }
    const texto = [...el.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent.trim()).join(' ').trim();
    elementos.push({ selector: ruta(el), clase: el.getAttribute('class') || '', texto: texto.slice(0, 200),
      caja: [r.x, r.y, r.width, r.height].map(n => Math.round(n * 10) / 10), estilo });
    if (elementos.length >= 2000) break;
  }
  const variables = {};
  const raiz = getComputedStyle(document.documentElement);
  for (const n of raiz) if (n.startsWith('--')) variables[n] = raiz.getPropertyValue(n).trim();
  return { variables, elementos, truncado: elementos.length >= 2000 };
}
"""


def escribir(ruta, datos):
    ruta.write_text(json.dumps(datos, ensure_ascii=False, indent=1), encoding="utf-8")


def capturar_html(args, salida, frames):
    from playwright.sync_api import sync_playwright

    origen = args.origen
    if "://" not in origen:
        archivo = pathlib.Path(origen).resolve()
        if not archivo.is_file():
            sys.exit(f"No existe: {archivo}")
        origen = archivo.as_uri()
    ancho, alto = (int(x) for x in args.viewport.lower().split("x"))
    acciones = []
    if args.acciones:
        acciones = sorted(json.loads(pathlib.Path(args.acciones).read_text(encoding="utf-8")),
                          key=lambda a: a["t"])

    with sync_playwright() as p:
        navegador = p.chromium.launch()
        pagina = navegador.new_page(viewport={"width": ancho, "height": alto},
                                    device_scale_factor=args.escala)
        errores = []
        pagina.on("pageerror", lambda e: errores.append(str(e)))
        pagina.on("console", lambda m: errores.append(m.text) if m.type == "error" else None)
        # Reloj falso: requestAnimationFrame y los timers solo avanzan cuando lo pedimos.
        pagina.clock.install(time=0)
        pagina.clock.pause_at(1000)
        pagina.goto(origen, wait_until="load")
        pagina.evaluate("() => document.fonts.ready.then(() => true)")

        duracion = args.duracion
        if duracion is None:
            auto = pagina.evaluate(DURACION_AUTO) or 2000
            ultima = max((a["t"] for a in acciones), default=0) + 1000 if acciones else 0
            duracion = int(min(max(auto, ultima, 1000), 10000))
        fps = args.fps or 30
        total = int(duracion * fps / 1000) + 1
        if total > MAX_FRAMES:
            sys.exit(f"{total} frames son demasiados (máx. {MAX_FRAMES}). Baja --fps o --duracion.")

        tiempos, anterior, pendientes = [], 0, list(acciones)
        for i in range(total):
            t = round(i * 1000 / fps)
            if t > anterior:
                pagina.clock.run_for(t - anterior)
            anterior = t
            while pendientes and pendientes[0]["t"] <= t:
                ejecutar(pagina, pendientes.pop(0))
            pagina.evaluate(SINCRONIZAR, t)
            destino = frames / f"f{i:05d}.png"
            if args.selector:
                caja = pagina.locator(args.selector).first.bounding_box(timeout=5000)
                if not caja:
                    sys.exit(f"El selector {args.selector!r} no es visible en t={t} ms")
                pagina.screenshot(path=destino, clip=caja)
            else:
                pagina.screenshot(path=destino)
            tiempos.append(t)
            if i == 0:
                escribir(salida / "estilos.json", pagina.evaluate(ESTILOS))

        escribir(salida / "estilos_final.json", pagina.evaluate(ESTILOS))
        escribir(salida / "animaciones.json", pagina.evaluate("() => window.__info || []"))
        pagina.screenshot(path=salida / "pagina.png", full_page=True)
        navegador.close()
    if errores:
        print(f"AVISO: {len(errores)} errores de consola. Primero: {errores[0][:200]}", file=sys.stderr)
    return tiempos, {"viewport": args.viewport, "escala": args.escala, "fps": fps,
                     "errores_consola": errores[:20]}


def ejecutar(pagina, a):
    tipo = a["accion"]
    if tipo in ("click", "hover"):
        getattr(pagina.locator(a["selector"]).first, tipo)(force=True, timeout=5000)
    elif tipo == "scroll":
        pagina.evaluate("y => window.scrollTo({top: y, behavior: 'instant'})", a["y"])
    elif tipo == "tecla":
        pagina.keyboard.press(a["tecla"])
    elif tipo == "escribir":
        pagina.locator(a["selector"]).first.fill(a["texto"], force=True, timeout=5000)
    else:
        sys.exit(f"Acción desconocida: {tipo}")


def capturar_video(args, frames):
    if not shutil.which("ffmpeg"):
        sys.exit("Falta ffmpeg en el PATH.")
    orden = ["ffmpeg", "-v", "error", "-i", args.origen]
    if args.fps:
        orden += ["-vf", f"fps={args.fps}"]
        fps = args.fps
    else:
        r = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
                            "stream=avg_frame_rate", "-of", "csv=p=0", args.origen],
                           capture_output=True, text=True, check=True)
        num, den = r.stdout.strip().strip(",").split("/")
        fps = float(num) / float(den)
        orden += ["-vsync", "0"]
    orden += ["-start_number", "0", "-frames:v", str(MAX_FRAMES), str(frames / "f%05d.png")]
    subprocess.run(orden, check=True)
    n = len(list(frames.glob("f*.png")))
    if n >= MAX_FRAMES:
        print(f"AVISO: vídeo cortado en {MAX_FRAMES} frames.", file=sys.stderr)
    return [round(i * 1000 / fps) for i in range(n)], {"fps": fps}


def distintos(a, b):
    if a.size != b.size:
        return True
    d = ImageChops.difference(a, b).convert("L").point(lambda v: 255 if v > 8 else 0)
    return d.getbbox() is not None


def hojas(salida, lista, columnas=3, filas=4, ancho=480):
    carpeta = salida / "hojas"
    carpeta.mkdir()
    por_hoja = columnas * filas
    for n in range(0, len(lista), por_hoja):
        grupo = lista[n:n + por_hoja]
        minis = []
        for f in grupo:
            im = Image.open(salida / f["archivo"]).convert("RGB")
            w = min(ancho, im.width)
            minis.append(im.resize((w, max(1, round(im.height * w / im.width)))))
        cw, ch = max(m.width for m in minis), max(m.height for m in minis) + 22
        hoja = Image.new("RGB", (cw * columnas + 8 * (columnas + 1),
                                 ch * ((len(grupo) - 1) // columnas + 1) + 8 * filas), "#ff00ff")
        dibujo = ImageDraw.Draw(hoja)
        for i, (f, mini) in enumerate(zip(grupo, minis)):
            x, y = 8 + (i % columnas) * (cw + 8), 8 + (i // columnas) * (ch + 8)
            dibujo.rectangle([x, y, x + cw - 1, y + 21], fill="black")
            dibujo.text((x + 6, y + 5), f"{pathlib.Path(f['archivo']).stem}  {f['t_ms']} ms", fill="white")
            hoja.paste(mini, (x, y + 22))
        hoja.save(carpeta / f"hoja_{n // por_hoja + 1:03d}.png")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("origen", help="archivo HTML, URL o vídeo")
    ap.add_argument("--salida", required=True)
    ap.add_argument("--fps", type=float, default=30)
    ap.add_argument("--duracion", type=int, help="ms (HTML). Por defecto se deduce de las animaciones")
    ap.add_argument("--viewport", default="1440x900")
    ap.add_argument("--escala", type=float, default=1, help="2 para ver detalles finos")
    ap.add_argument("--selector", help="recorta cada frame a este elemento")
    ap.add_argument("--acciones", help="JSON con clicks, hovers, scroll...")
    args = ap.parse_args()

    salida = pathlib.Path(args.salida)
    frames = salida / "frames"
    if frames.exists():
        shutil.rmtree(frames)
    shutil.rmtree(salida / "hojas", ignore_errors=True)
    frames.mkdir(parents=True)

    if pathlib.Path(args.origen).suffix.lower() in VIDEO and "://" not in args.origen:
        tiempos, extra = capturar_video(args, frames)
    else:
        tiempos, extra = capturar_html(args, salida, frames)

    lista, anterior = [], None
    for i, t in enumerate(tiempos):
        archivo = f"frames/f{i:05d}.png"
        actual = Image.open(salida / archivo).convert("RGB")
        cambia = anterior is None or distintos(anterior, actual)
        if cambia:
            anterior = actual
        lista.append({"archivo": archivo, "t_ms": t, "cambia": cambia})
    claves = [f for f in lista if f["cambia"]]
    hojas(salida, claves)
    escribir(salida / "manifest.json", {"origen": args.origen, **extra, "frames": lista})
    print(f"{len(lista)} frames, {len(claves)} con cambios, "
          f"{len(list((salida / 'hojas').glob('*.png')))} hojas en {salida}")


if __name__ == "__main__":
    main()
