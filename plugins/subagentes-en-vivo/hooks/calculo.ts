// Cálculos puros sobre los datos del panel (sin `$`), compartidos por el render y las alertas.
import type { Tarea } from '../types'

export const ATASCO_MS = 5 * 60_000

export function segundos(t: Tarea, ahora: number): number {
  if (t.inicio_ms === 0) return 0
  return Math.max(0, Math.round(((t.fin_ms ?? ahora) - t.inicio_ms) / 1000))
}

export function atascado(t: Tarea, ahora: number): boolean {
  return t.estado === 'EN_CURSO' && t.act_ms > 0 && ahora - t.act_ms > ATASCO_MS
}

// Sin tokens informados (agente en marcha, detenido o caído antes del `result`) se estima desde el tamaño del log.
// Calibrado con 20 ejecuciones reales de Hermes: por cada byte de log entran ~0,55 tokens (sin contar caché) y
// salen ~0,20, porque el contexto se reenvía en cada turno; el «bytes/4» de antes se quedaba en un tercio.
const ENTRADA_POR_BYTE = 0.55
const SALIDA_POR_BYTE = 0.2

function estimar(t: Tarea): { entrada: number; salida: number } {
  return { entrada: t.prompt.length / 4 + t.bytes * ENTRADA_POR_BYTE, salida: t.bytes * SALIDA_POR_BYTE }
}

// Tokens del CLI si los informó; si no, la estimación de arriba.
export function tokensTotales(t: Tarea): { n: number; real: boolean } {
  if (t.entrada + t.salida > 0) return { n: t.entrada + t.salida, real: true }
  const e = estimar(t)
  return { n: Math.round(e.entrada + e.salida), real: false }
}

// Con tokens informados el coste es exacto; si no, el estimado.
export function costeEur(t: Tarea): number {
  const [pIn, pOut, eurPorUsd] = t.precio
  const real = t.entrada + t.salida > 0
  const e = real ? { entrada: t.entrada, salida: t.salida } : estimar(t)
  return ((e.entrada * pIn + e.salida * pOut) / 1e6) * eurPorUsd
}
