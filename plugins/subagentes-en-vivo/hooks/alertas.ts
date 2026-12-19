import type { Plan, Tarea } from '../types'
import { ATASCO_MS, atascado, costeEur, tokensTotales } from './calculo'

export type Alerta = { k: string; txt: string; grave: boolean }

export const UMBRAL_EUR = 1
export const UMBRAL_TOKENS = 500_000
const VENTANA_MS = 5 * 3_600_000

/** Todo sale de datos que ya tiene el panel. `k` es estable: sirve para avisar una sola vez. */
export function alertas(lista: Tarea[], cuota: Plan | null, ahora: number): Alerta[] {
  const out: Alerta[] = []
  for (const t of lista) {
    if (atascado(t, ahora)) {
      const m = Math.round((ahora - t.act_ms) / 60_000)
      out.push({ k: `atasco:${t.id}`, txt: `${t.id} lleva ${m} min sin actividad (límite ${ATASCO_MS / 60_000})`, grave: true })
    }
    // Bucle: la misma herramienta con los mismos argumentos tres veces seguidas.
    const tools = t.eventos.filter(v => v.k === 'tool')
    const ult = tools.slice(-3)
    if (
      t.estado === 'EN_CURSO' &&
      ult.length === 3 &&
      ult.every(v => v.k === 'tool' && v.n === (ult[0] as any).n && v.a === (ult[0] as any).a)
    ) {
      const v = ult[0] as { n: string; a: string }
      out.push({ k: `bucle:${t.id}:${tools.length}`, txt: `${t.id} repite ${v.n}(${v.a}) ×3`, grave: true })
    }
    if (costeEur(t) > UMBRAL_EUR) {
      out.push({ k: `coste:${t.id}`, txt: `${t.id} ya cuesta más de ${UMBRAL_EUR} €`, grave: false })
    }
    if (tokensTotales(t).n > UMBRAL_TOKENS) {
      out.push({ k: `tokens:${t.id}`, txt: `${t.id} supera ${UMBRAL_TOKENS / 1000}k tokens`, grave: false })
    }
  }

  if (cuota !== null) {
    const usado = parseFloat(cuota.p5)
    const restante = Math.max(0, cuota.fin5_ms - ahora)
    const transcurrido = VENTANA_MS - restante
    if (usado >= 90) {
      out.push({ k: 'plan:90', txt: `MiniMax: ${cuota.p5} de las 5 h gastado`, grave: true })
    } else if (usado > 0 && transcurrido > 10 * 60_000 && transcurrido <= VENTANA_MS) {
      const ritmo = usado / (transcurrido / 60_000) // % por minuto
      const hastaLleno = (100 - usado) / ritmo
      const quedan = restante / 60_000
      if (hastaLleno < quedan) {
        out.push({
          k: 'plan:ritmo',
          txt: `A este ritmo agotas las 5 h de MiniMax en ${Math.round(hastaLleno)} min (quedan ${Math.round(quedan)} min de ventana)`,
          grave: false,
        })
      }
    }
  }
  return out
}
