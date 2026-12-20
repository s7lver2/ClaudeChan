export type Evento =
  | { k: 'texto'; t: string }
  | { k: 'razon'; t: string }
  | { k: 'tool'; id: string; n: string; a: string; o: string; e: boolean; ms: number; fin: boolean; sc?: boolean; d?: string[] }

export type Tarea = {
  id: string
  /** Carpeta de trabajo del agente, para acortar las rutas que muestra. */
  cwd: string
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
  /** Última vez (ms) que el log creció; sirve para detectar agentes atascados. */
  act_ms: number
  /** [USD/Mtok entrada, USD/Mtok salida, EUR por USD], de modelos.json. */
  precio: [number, number, number]
  /** La conversación: texto, razonamiento y herramientas con lo que devolvieron. */
  eventos: Evento[]
  /** Tokens que informó el CLI (0 si no los informa). */
  entrada: number
  salida: number
  imagenes: string[]
}

/** Consumo del plan de MiniMax según lanzar.py (solo porcentajes). */
/** Un registro del historial de ejecuciones por modelo. */
export type Registro = { k: string; modelo: string; estado: string; seg: number; eur: number; tok: number }

export type Plan = { p5: string; pw: string; fin5_ms: number; finw_ms: number; estado5: number; ts: number }

/** Ficha de una ejecución de agente, guardada por proyecto; base de las estadísticas (.subagentes/fichas.json). */
export type Ficha = {
  id: string
  modelo: string
  cli: string
  estado: string
  /** Inicio y fin en ms (fin 0 = sigue en curso). */
  ini: number
  fin: number
  seg: number
  /** Tokens totales (reales si el CLI los informó, si no estimados) y su desglose. */
  tok: number
  real: boolean
  ent: number
  sal: number
  eur: number
  /** Herramientas usadas. */
  acc: number
}

export type Reloj = { frame: number; ahora: number }

declare module 'claude-code' {
  interface PluginState {
    'subagentes-en-vivo': { tareas: Shaped<Tarea[]>; foco: string; reloj: Reloj; plan: Shaped<Plan | null>; abiertos: string[]; razon: boolean; historial: Registro[]; cerrados: string[]; gasto: { sesion: number; proyecto: number }; fichas: Ficha[]; seguir: boolean; diag: string }
  }
}
