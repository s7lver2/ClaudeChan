export type Tarea = {
  id: string
  modelo: string
  cli: string
  /** EN_CURSO, o el estado final: DONE, BLOCKED, TIMEOUT, ERROR_1... */
  estado: string
  segundos: number
  lineas: string[]
}

declare module 'claude-code' {
  interface PluginState {
    'subagentes-en-vivo': { tareas: Shaped<Tarea[]>; foco: string }
  }
}
