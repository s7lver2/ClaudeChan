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

// Tokens del CLI si los informó; si no, una estimación (~4 caracteres por token) sobre el encargo y el log.
export function tokensTotales(t: Tarea): { n: number; real: boolean } {
  if (t.entrada + t.salida > 0) return { n: t.entrada + t.salida, real: true }
  return { n: Math.round((t.bytes + t.prompt.length) / 4), real: false }
}

// Con tokens informados el coste es exacto; si no, el encargo cuenta como entrada y el log como salida.
export function costeEur(t: Tarea): number {
  const [pIn, pOut, eurPorUsd] = t.precio
  const real = t.entrada + t.salida > 0
  const entrada = real ? t.entrada : t.prompt.length / 4
  const salida = real ? t.salida : t.bytes / 4
  return ((entrada * pIn + salida * pOut) / 1e6) * eurPorUsd
}
