#!/usr/bin/env python3
"""Compara dos capturas de capturar.py (mockup vs implementación).

  python comparar.py capturas/mockup capturas/impl --salida capturas/diff

Genera informe.json y, para los peores frames, una imagen
MOCKUP | IMPLEMENTACIÓN | DIFERENCIAS. Sale con código 1 si supera --umbral.
"""
import argparse
import json
import pathlib
import shutil
import sys

from PIL import Image, ImageChops, ImageDraw


def leer(ruta):
    return json.loads(ruta.read_text(encoding="utf-8"))


def comparar_imagen(a, b):
    ancho, alto = max(a.width, b.width), max(a.height, b.height)
    la, lb = Image.new("RGB", (ancho, alto), "#ff00ff"), Image.new("RGB", (ancho, alto), "#00ff00")
    la.paste(a, (0, 0))
    lb.paste(b, (0, 0))
    r, g, bl = ImageChops.difference(la, lb).split()
    mascara = ImageChops.lighter(ImageChops.lighter(r, g), bl).point(lambda v: 255 if v > 6 else 0)
    pct = 100 * mascara.histogram()[255] / (ancho * alto)
    marcado = Image.composite(Image.new("RGB", (ancho, alto), "red"), la.point(lambda v: v // 3), mascara)
    return pct, la, lb, marcado


def comparar_estilos(a, b):
    ea = {e["selector"]: e for e in a["elementos"]}
    eb = {e["selector"]: e for e in b["elementos"]}
    difs = []
    for sel, x in ea.items():
        y = eb.get(sel)
        if y is None:
            difs.append({"selector": sel, "falta_en_implementacion": x["texto"] or x["clase"]})
            continue
        cambios = {p: [x["estilo"].get(p), y["estilo"].get(p)]
                   for p in sorted(set(x["estilo"]) | set(y["estilo"]))
                   if x["estilo"].get(p) != y["estilo"].get(p)}
        if x["texto"] != y["texto"]:
            cambios["texto"] = [x["texto"], y["texto"]]
        if any(abs(m - n) > 1 for m, n in zip(x["caja"], y["caja"])):
            cambios["caja"] = [x["caja"], y["caja"]]
        if cambios:
            difs.append({"selector": sel, "cambios": cambios})
    return difs


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("mockup")
    ap.add_argument("implementacion")
    ap.add_argument("--salida", required=True)
    ap.add_argument("--umbral", type=float, default=1.0, help="%% de píxeles distintos tolerado por frame")
    ap.add_argument("--peores", type=int, default=8)
    ap.add_argument("--solo-pixeles", action="store_true",
                    help="ignora las diferencias de estilo (contenido dinámico, datos de ejemplo distintos)")
    args = ap.parse_args()

    a, b, salida = (pathlib.Path(x) for x in (args.mockup, args.implementacion, args.salida))
    shutil.rmtree(salida, ignore_errors=True)
    salida.mkdir(parents=True)
    fa, fb = leer(a / "manifest.json")["frames"], leer(b / "manifest.json")["frames"]

    resultados = []
    for i, (x, y) in enumerate(zip(fa, fb)):
        if x["t_ms"] != y["t_ms"]:
            sys.exit("Las capturas usan tiempos distintos: repite ambas con el mismo --fps.")
        pct = comparar_imagen(Image.open(a / x["archivo"]).convert("RGB"),
                              Image.open(b / y["archivo"]).convert("RGB"))[0]
        resultados.append({"i": i, "t_ms": x["t_ms"], "pct": round(pct, 3)})

    malos = [r for r in resultados if r["pct"] > args.umbral]
    for r in sorted(malos, key=lambda r: -r["pct"])[:args.peores]:
        _, la, lb, marcado = comparar_imagen(
            Image.open(a / fa[r["i"]]["archivo"]).convert("RGB"),
            Image.open(b / fb[r["i"]]["archivo"]).convert("RGB"))
        tira = Image.new("RGB", (la.width * 3 + 16, la.height + 24), "black")
        dibujo = ImageDraw.Draw(tira)
        for n, (titulo, im) in enumerate((("MOCKUP", la), ("IMPLEMENTACION", lb), ("DIFERENCIAS", marcado))):
            tira.paste(im, (n * (la.width + 8), 24))
            dibujo.text((n * (la.width + 8) + 6, 6), f"{titulo}  {r['t_ms']} ms  {r['pct']}%", fill="white")
        tira.save(salida / f"dif_{r['t_ms']:06d}ms.png")

    estilos = []
    for nombre in ("estilos.json", "estilos_final.json"):
        if (a / nombre).exists() and (b / nombre).exists():
            for d in comparar_estilos(leer(a / nombre), leer(b / nombre)):
                estilos.append({"momento": nombre.replace(".json", ""), **d})

    peor = max((r["pct"] for r in resultados), default=100)
    # Un cambio pequeño (un color, un borde) ocupa pocos píxeles y pasa el umbral
    # de píxeles, por eso las diferencias de estilo también hacen fallar la comparación.
    estilos_cuentan = bool(estilos) and not args.solo_pixeles
    ok = bool(resultados) and not malos and len(fa) == len(fb) and not estilos_cuentan
    (salida / "informe.json").write_text(json.dumps({
        "ok": ok, "peor_pct": peor, "frames_mockup": len(fa), "frames_implementacion": len(fb),
        "frames_sobre_umbral": malos, "estilos": estilos}, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"{'OK' if ok else 'DIFIERE'}: peor frame {peor}% · {len(malos)}/{len(resultados)} sobre el umbral "
          f"· {len(estilos)} elementos con diferencias de estilo")
    if len(fa) != len(fb):
        print(f"Distinto número de frames: {len(fa)} vs {len(fb)} (revisa la duración de las animaciones)")
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()
