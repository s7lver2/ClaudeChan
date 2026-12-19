export type Tarea = {
  id: string
  modelo: string
  cli: string
  /** EN_COLA, EN_CURSO, o el estado final: DONE, BLOCKED, TIMEOUT, ERROR_1... */
  estado: string
  inicio_ms: number
  fin_ms: number | null
  /** Lo que se le pidió al subagente (prompt.md). */
  prompt: string
  /** Tamaño del log en bytes, para estimar los tokens generados. */
  bytes: number
  /** [USD/Mtok entrada, USD/Mtok salida, EUR por USD], de modelos.json. */
  precio: [number, number, number]
  /** Líneas del log que son llamadas a herramientas / órdenes ejecutadas. */
  comandos: string[]
  lineas: string[]
}

/** Consumo del plan de MiniMax según lanzar.py (solo porcentajes). */
export type Plan = { p5: string; pw: string; fin5_ms: number; finw_ms: number; estado5: number; ts: number }

export type Reloj = { frame: number; ahora: number }

declare module 'claude-code' {
  interface PluginState {
    'subagentes-en-vivo': { tareas: Shaped<Tarea[]>; foco: string; reloj: Reloj; plan: Shaped<Plan | null> }
  }
}
