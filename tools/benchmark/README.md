# Benchmark de subagentes

Misma tarea pequeña de Rust (`tarea/`: tres funciones con `todo!()`), cuatro variantes de ajustes y calidad medida con tests ocultos (`oculto/oculto.rs`).

```
python tools/benchmark/bench.py --verificar   # la solución de referencia debe pasar 4/4
python tools/benchmark/bench.py --reps 2      # 4 variantes x 2 repeticiones con Hermes + MiniMax
```

Variantes: A LSP encendido (`--ignore-user-config`), B tu config (LSP apagado), C + prompt guiado, D + `--reasoning low`.
Los resultados se guardan en `.subagentes/bench/` (ignorado por git). Con 2 repeticiones hay mucho ruido: fíate de los turnos y de las diferencias grandes.
Haiku no está en el script: el `claude` de la terminal necesita sesión; se probó con subagentes de Claude Code sobre las mismas carpetas y prompts.
