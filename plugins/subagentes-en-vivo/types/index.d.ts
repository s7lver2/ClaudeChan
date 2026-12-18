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
  /** Líneas del log que son llamadas a herramientas / órdenes ejecutadas. */
  comandos: string[]
  lineas: string[]
}

export type Reloj = { frame: number; ahora: number }

declare module 'claude-code' {
  interface PluginState {
    'subagentes-en-vivo': { tareas: Shaped<Tarea[]>; foco: string; reloj: Reloj }
  }
}
