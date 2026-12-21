import { atom, read, update } from 'claude-code'
import type { Register, RenderChildren } from 'claude-code'

import type { Evento, Ficha, Plan, Registro, Reloj, Tarea } from '../types'
import { alertas } from './alertas'
import type { Alerta } from './alertas'
import { ATASCO_MS, atascado, costeEur, segundos, tokensTotales } from './calculo'
import { crearParser, parsear } from './parse'
import type { Parseado } from './parse'

const PANE = 'subagentes'
// Versión del código cargado (la misma que plugin.json): sirve para ver si una conversación antigua sigue con un mod viejo.
const VERSION = '0.13.4'
const INDICE = '.subagentes/vivo.json'

/** Carpetas donde puede estar .subagentes/: la raíz y el cwd de la sesión, sus padres y el repo principal si es un worktree. */
function candidatas(...dirs: string[]): string[] {
  const out: string[] = []
  for (const d of dirs) {
    const p = d.replace(/\\/g, '/').replace(/\/+$/, '')
    if (p === '') continue
    const wt = p.search(/\/\.worktrees\//)
    if (wt > 0) out.push(p.slice(0, wt))
    let q = p
    while (q.length > 2) {
      out.push(q)
      const i = q.lastIndexOf('/')
      if (i <= 0) break
      q = q.slice(0, i)
    }
  }
  return [...new Set(out)]
}
// Toda la conversación, hasta donde aguante: el log se lee entero (hasta 4 MiB) y se guardan hasta 2000 eventos.
const EVENTOS_GUARDADOS = 2000
const BYTES_COLA = 4 * 1024 * 1024
const MS_FOTOGRAMA = 250
const MAX_PROMPT = 1500
const LINEAS_COLAPSADO = 8
const LINEAS_EXPANDIDO = 40

// Cambia la etiqueta si cambian los campos de Tarea: rechaza lo que guardó una
// versión anterior, que sobrevive a una recarga.
const tareas = atom({ plugin: 'subagentes-en-vivo', key: 'tareas' } as const, [], {
  shape: 'tareas-9',
})
const plan = atom({ plugin: 'subagentes-en-vivo', key: 'plan' } as const, null as Plan | null, {
  shape: 'plan-1',
})
const foco = atom({ plugin: 'subagentes-en-vivo', key: 'foco' } as const, '')
// Claves "id:n" de los resultados desplegados; "*" los despliega todos.
const abiertos = atom({ plugin: 'subagentes-en-vivo', key: 'abiertos' } as const, [] as string[])
// Pestañas que el usuario ha cerrado, como "id:inicio_ms" (si se relanza, reaparece). Sobrevive entre sesiones.
const cerrados = atom({ plugin: 'subagentes-en-vivo', key: 'cerrados' } as const, [] as string[])
// Gasto en euros: de esta sesión de Claude y de todo el proyecto (guardado en disco, sobrevive a reinicios).
const gasto = atom({ plugin: 'subagentes-en-vivo', key: 'gasto' } as const, { sesion: 0, proyecto: 0 })
// Por qué el panel está vacío (no se encuentra el índice, o el sondeo falló): se enseña en vez de callar.
const diag = atom({ plugin: 'subagentes-en-vivo', key: 'diag' } as const, '')
const fichas = atom({ plugin: 'subagentes-en-vivo', key: 'fichas' } as const, [] as Ficha[])
// Seguir el final de la conversación. En Desktop el plugin no se entera de que subes con la rueda, así que lo decide este botón.
const seguir = atom({ plugin: 'subagentes-en-vivo', key: 'seguir' } as const, true)
const historial = atom({ plugin: 'subagentes-en-vivo', key: 'historial' } as const, [] as Registro[])
const razon = atom({ plugin: 'subagentes-en-vivo', key: 'razon' } as const, true)
const reloj = atom({ plugin: 'subagentes-en-vivo', key: 'reloj' } as const, {
  frame: 0,
  ahora: 0,
} as Reloj)

type Fila = {
  id: string
  modelo: string
  cli: string
  estado: string
  inicio_ms: number
  fin_ms: number | null
  log: string
  precio?: [number, number, number]
  /** Latido de lanzar.py (ms); si deja de llegar, el lanzador murió y la tarea no sigue. */
  pulso?: number
}
type Indice = { lote: number; tareas: Fila[]; plan?: Plan; lanzar?: string[] }

const GIRO = ['·', '✢', '✳', '✶', '✻', '✽', '✻', '✶', '✳', '✢']
const VERBOS = ['Trabajando', 'Leyendo el repo', 'Pensando', 'Escribiendo', 'Probando']

// El estado se lee por el glifo: ● trabaja · ○ en cola · ✓ hecho · ! dudas · ▲ bloqueado · ✗ falló
function glifo(estado: string, frame = 0): string {
  if (estado === 'EN_COLA') return '○'
  if (estado === 'EN_CURSO') return GIRO[frame % GIRO.length] ?? '●'
  if (estado === 'DONE') return '✓'
  if (estado === 'DONE_WITH_CONCERNS') return '!'
  if (estado === 'NEEDS_CONTEXT' || estado === 'BLOCKED') return '▲'
  if (estado === 'DETENIDO' || estado === 'ABANDONADO') return '■'
  return '✗'
}

function color(estado: string): 'inactive' | 'claude' | 'success' | 'warning' | 'error' {
  if (estado === 'EN_COLA') return 'inactive'
  if (estado === 'EN_CURSO') return 'claude'
  if (estado === 'DONE') return 'success'
  if (estado === 'DONE_WITH_CONCERNS' || estado === 'NEEDS_CONTEXT' || estado === 'DETENIDO' || estado === 'ABANDONADO') return 'warning'
  return 'error'
}

function tiempo(s: number): string {
  if (s >= 3600) return `${Math.floor(s / 3600)}h${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}m`
  return s >= 60 ? `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s` : `${s}s`
}


function barra(pct: string): string {
  const n = Math.max(0, Math.min(10, Math.round(parseFloat(pct) / 10)))
  return '█'.repeat(n) + '░'.repeat(10 - n)
}

function reinicio(ms: number, ahora: number): string {
  const m = Math.max(0, Math.round((ms - ahora) / 60000))
  return m >= 60 ? `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}` : `${m}m`
}

export const register: Register = on => {
  let lote = 0
  let ultimo = ''
  let animando = false
  const estados = new Map<string, string>()
  const prompts = new Map<string, string>()
  const cache = new Map<string, { size: number; pos: number; saltar: boolean; parser: ReturnType<typeof crearParser>; p: Parseado }>()
  const actividad = new Map<string, { size: number; t: number }>()
  let firmaPlan = ''
  const avisadas = new Set<string>()
  const registradas = new Set<string>()
  let cargado = false
  let ultimoRefresco = 0
  // Tras pulsar un botón la animación calla unos fotogramas: así el redibujado del clic no hace cola con el del giro.
  let silencio = 0
  // `pendiente` cuenta fotogramas hasta bajar al final (deja que lo nuevo se dibuje antes de medir).
  let pendiente = 0
  let latido = 0
  let enTerminal = false // lo fija el dibujo del panel: el evento de scroll no dice en qué superficie está
  // Libro de gasto del proyecto: "id:inicio_ms" -> euros (monótono). Se guarda en $.store bajo la raíz del proyecto.
  let raiz = ''
  let inicioSesion = 0
  let libro: Record<string, Ficha> | null = null
  let libroSucio = false
  let ultimasFichas = ''
  let ultimoGuardado = 0
  const baseSesion = new Map<string, number>()
  // Carpeta que contiene .subagentes/ (donde lanzar.py escribe el índice). La sesión puede haber saltado a un worktree,
  // así que no se da por buena la raíz: se busca y se vuelve a buscar mientras no aparezca.
  let base = ''
  let ultimaBusqueda = 0
  const en = (rel: string) => (base === '.' ? rel : `${base}/${rel}`)
  let ultimaDiag = ''

  on('session.start', async ($, e, next) => {
    inicioSesion = await $.clock.now()
    await $.command.register({
      name: 'subagentes',
      description: 'Muestra en directo la conversación de los subagentes externos',
    })

    // Lee el índice y los logs. Un fallo no debe matar el intervalo ("un período rechazado lo termina"): se atrapa y se muestra.
    const sondear = async () => {
      if (base === '' && (await $.clock.now()) - ultimaBusqueda > 3000) {
        ultimaBusqueda = await $.clock.now()
        const dirs: string[] = []
        try {
          dirs.push(await $.session.root(), await $.session.cwd())
        } catch {
          // sin sesión de la que leer
        }
        const probadas: string[] = []
        for (const c of ['.', ...candidatas(...dirs).flatMap(d => [d, d.replace(/\//g, '\\')])]) {
          probadas.push(c)
          try {
            await $.fs.stat(c === '.' ? INDICE : `${c}/${INDICE}`)
            base = c
            raiz = c === '.' ? dirs[0] ?? '.' : c
            break
          } catch {
            // no está aquí
          }
        }
        if (base === '') {
          const m = `no encuentro ${INDICE}; probé: ${[...new Set(probadas)].slice(0, 6).join(' · ')}`
          if (m !== ultimaDiag) {
            ultimaDiag = m
            await update($, diag, () => m)
          }
        }
      }
      if (base === '') return // todavía no hay ningún lote lanzado
      let indice: Indice
      try {
        indice = JSON.parse(await $.fs.read(en(INDICE)))
      } catch {
        base = '' // el índice ya no está ahí: se busca de nuevo
        return
      }

      const info = `índice en ${base === '.' ? 'la carpeta de la sesión' : base} · ${indice.tareas.length} tareas`
      if (info !== ultimaDiag) {
        ultimaDiag = info
        await update($, diag, () => info)
      }

      if (!cargado) {
        cargado = true
        try {
          const guardado = await $.store.get('cerrados')
          if (typeof guardado === 'string') await update($, cerrados, () => JSON.parse(guardado) as string[])
        } catch {
          // nada cerrado todavía
        }
        try {
          const guardado = await $.store.get('historial')
          if (typeof guardado === 'string') {
            const lista = JSON.parse(guardado) as Registro[]
            for (const r of lista) registradas.add(r.k)
            await update($, historial, () => lista)
          }
        } catch {
          // sin historial todavía
        }
      }

      // El estado del panel tiene un tope (~4 MiB): con 16 agentes de cientos de eventos se pasaba y el panel se quedaba
      // vacío. Solo el agente que se está viendo lleva la conversación completa; los demás, una versión aligerada.
      const enfoque = (await read($, foco)).replace(/!$/, '')
      const aligerar = (v: Evento): Evento =>
        v.k === 'tool' ? { ...v, o: v.o.slice(0, 200), d: undefined } : { ...v, t: v.t.slice(0, 300) }
      const nuevas: Tarea[] = []
      const ahoraSondeo = await $.clock.now()
      for (const fila of indice.tareas) {
        let size = 0
        try {
          size = (await $.fs.stat(fila.log)).size
        } catch {
          size = 0
        }
        const previo = actividad.get(fila.id)
        if (!previo || previo.size !== size) actividad.set(fila.id, { size, t: ahoraSondeo })
        // Solo se vuelve a leer y a interpretar el log si ha crecido.
        // Lectura incremental: solo los bytes nuevos desde la última vez, y solo líneas completas. Releer y reinterpretar
        // el log entero en cada sondeo (hasta 4 MiB cada 500 ms) era lo que dejaba el panel lagueado.
        let hit = cache.get(fila.id)
        if (!hit || size < hit.pos) {
          const grande = size > BYTES_COLA
          hit = { size: -1, pos: grande ? size - BYTES_COLA : 0, saltar: grande, parser: crearParser(), p: parsear('') }
          cache.set(fila.id, hit)
        }
        if (size > hit.pos) {
          let crudo = await $.fs.read(fila.log, { offset: hit.pos, length: size - hit.pos })
          if (hit.saltar) {
            // Empezar a mitad de línea dejaría una primera línea rota: se descarta hasta el primer salto.
            const k = crudo.indexOf('\n')
            if (k >= 0) {
              hit.pos += bytesUtf8(crudo.slice(0, k + 1))
              crudo = crudo.slice(k + 1)
              hit.saltar = false
            } else {
              crudo = ''
            }
          }
          const ult = crudo.lastIndexOf('\n')
          if (ult >= 0) {
            const util = crudo.slice(0, ult + 1)
            hit.parser.alimentar(util)
            hit.pos += bytesUtf8(util)
            hit.p = hit.parser.resultado()
          }
        }
        hit.size = size
        // El encargo, como primer mensaje de la conversación. Se lee una vez.
        if (!prompts.has(fila.id) && fila.log) {
          try {
            const ruta = fila.log.replace(/salida\.log$/, 'prompt.md')
            prompts.set(fila.id, (await $.fs.read(ruta)).slice(0, MAX_PROMPT))
          } catch {
            // aún no existe
          }
        }
        // EN_CURSO sin latido = el lanzador murió (p. ej. Claude lo detuvo): no es un agente atascado, es un cadáver.
        const act = actividad.get(fila.id)?.t ?? ahoraSondeo
        const huerfana =
          fila.estado === 'EN_CURSO' &&
          (fila.pulso
            ? ahoraSondeo - fila.pulso > 30_000
            : ahoraSondeo - act > 2 * ATASCO_MS || (size === 0 && ahoraSondeo - fila.inicio_ms > 2 * ATASCO_MS))
        nuevas.push({
          id: fila.id,
          cwd: fila.log.replace(/[\\/]\.subagentes[\\/].*$/, ''),
          modelo: fila.modelo,
          cli: fila.cli,
          estado: huerfana ? 'ABANDONADO' : fila.estado,
          inicio_ms: fila.inicio_ms,
          fin_ms: huerfana ? Math.max(fila.pulso ?? 0, act) : fila.fin_ms,
          prompt: prompts.get(fila.id) ?? '',
          bytes: size,
          act_ms: actividad.get(fila.id)?.t ?? ahoraSondeo,
          precio: fila.precio ?? [0, 0, 0.92],
          eventos: fila.id === enfoque ? hit.p.eventos.slice(-EVENTOS_GUARDADOS) : hit.p.eventos.slice(-EVENTOS_GUARDADOS).map(aligerar),
          entrada: hit.p.entrada,
          salida: hit.p.salida,
          imagenes: hit.p.imagenes,
        })
      }

      // Gasto: lo de esta sesión (descontando lo que ya llevaba una tarea en curso al arrancar) y el del proyecto.
      if (libro === null) {
        try {
          const g = await $.store.get(`fichas:${raiz}`)
          libro = typeof g === 'string' ? (JSON.parse(g) as Record<string, Ficha>) : {}
        } catch {
          libro = {}
        }
      }
      let sesionEur = 0
      for (const t of nuevas) {
        if (t.inicio_ms === 0) continue
        const k = `${t.id}:${t.inicio_ms}`
        const eur = costeEur(t)
        if (!baseSesion.has(k)) baseSesion.set(k, t.inicio_ms < inicioSesion ? eur : 0)
        sesionEur += eur - (baseSesion.get(k) ?? 0)
        const tk = tokensTotales(t)
        const antes = libro[k]
        const final = t.estado !== 'EN_CURSO' && t.estado !== 'EN_COLA'
        const ficha: Ficha = {
          id: t.id,
          modelo: t.modelo,
          cli: t.cli,
          estado: t.estado,
          ini: t.inicio_ms,
          fin: t.fin_ms ?? 0,
          seg: final ? segundos(t, ahoraSondeo) : (antes?.seg ?? 0),
          tok: Math.max(antes?.tok ?? 0, tk.n),
          real: tk.real,
          ent: Math.max(antes?.ent ?? 0, t.entrada),
          sal: Math.max(antes?.sal ?? 0, t.salida),
          eur: Math.max(antes?.eur ?? 0, eur),
          acc: Math.max(antes?.acc ?? 0, t.eventos.filter(v => v.k === 'tool').length),
        }
        if (JSON.stringify(antes) !== JSON.stringify(ficha)) {
          libro[k] = ficha
          libroSucio = true
        }
      }
      const claves = Object.keys(libro)
      if (claves.length > 500) for (const k of claves.slice(0, claves.length - 500)) delete libro[k]
      if (libroSucio && (ahoraSondeo - ultimoGuardado > 5000 || !nuevas.some(t => t.estado === 'EN_CURSO'))) {
        libroSucio = false
        ultimoGuardado = ahoraSondeo
        await $.store.set(`fichas:${raiz}`, JSON.stringify(libro))
        // Copia legible para estadísticas fuera del panel. .subagentes/ ya está ignorado por git.
        try {
          await $.fs.write(en('.subagentes/fichas.json'), JSON.stringify(Object.values(libro), null, 1))
        } catch {
          // sin permiso de escritura: queda el almacén
        }
      }
      const proyectoEur = Object.values(libro).reduce((n, f) => n + f.eur, 0)
      const listaFichas = Object.values(libro).sort((a, b) => a.ini - b.ini)
      const firmaFichas = JSON.stringify(listaFichas)
      if (firmaFichas !== ultimasFichas) {
        ultimasFichas = firmaFichas
        await update($, fichas, () => listaFichas)
      }
      const prevGasto = await read($, gasto)
      if (Math.abs(prevGasto.sesion - sesionEur) > 1e-6 || Math.abs(prevGasto.proyecto - proyectoEur) > 1e-6) {
        await update($, gasto, () => ({ sesion: sesionEur, proyecto: proyectoEur }))
      }

      // La firma no serializa los eventos (miles de líneas cada 500 ms): basta con lo que cambia cuando el log cambia.
      const firma = nuevas
        .map(x => `${x.id}|${x.estado}|${x.bytes}|${x.fin_ms}|${x.eventos.length}|${x.entrada}|${x.salida}|${x.prompt.length}`)
        .join('\n') + `|${enfoque}`
      if (firma !== ultimo) {
        ultimo = firma
        await update($, tareas, () => nuevas)
        pendiente = 2
      }
      // Fuera de un lote nadie consulta el plan: se pide a lanzar.py cada pocos minutos.
      const edadPlan = indice.plan ? ahoraSondeo - indice.plan.ts : Infinity
      if (indice.lanzar && edadPlan > 90_000 && ahoraSondeo - ultimoRefresco > 60_000) {
        ultimoRefresco = ahoraSondeo
        try {
          await $.process.run([indice.lanzar[0]!, indice.lanzar[1]!, 'cuota'])
        } catch {
          // sin permiso o sin clave: el pie lo dirá
        }
      }

      const fp = JSON.stringify(indice.plan ?? null)
      if (fp !== firmaPlan) {
        firmaPlan = fp
        await update($, plan, () => indice.plan ?? null)
      }

      for (const t of nuevas) {
        const antes = estados.get(t.id)
        if (antes === 'EN_CURSO' && t.estado !== 'EN_CURSO') {
          $.ui.toast(`Subagente ${t.id} (${t.modelo}): ${t.estado}`)
        }
        estados.set(t.id, t.estado)
      }
      // Alertas: un toast la primera vez que aparece cada una.
      const cerradasAhora = await read($, cerrados)
      const abiertasAhora = nuevas.filter(x => !cerradasAhora.includes(`${x.id}:${x.inicio_ms}`))
      for (const a of alertas(abiertasAhora, indice.plan ?? null, ahoraSondeo)) {
        if (!avisadas.has(a.k)) {
          avisadas.add(a.k)
          $.ui.toast(`⚠ ${a.txt}`)
        }
      }

      // Historial por modelo: una entrada por tarea terminada, que sobrevive entre sesiones.
      const finales = ['DONE', 'DONE_WITH_CONCERNS', 'BLOCKED', 'NEEDS_CONTEXT', 'TIMEOUT', 'DETENIDO']
      const nuevos: Registro[] = []
      for (const t of nuevas) {
        const k = `${indice.lote}:${t.id}:${t.inicio_ms}`
        if ((finales.includes(t.estado) || t.estado.startsWith('ERROR') || t.estado === 'SIN_INFORME') && !registradas.has(k)) {
          registradas.add(k)
          nuevos.push({ k, modelo: t.modelo, estado: t.estado, seg: segundos(t, ahoraSondeo), eur: costeEur(t), tok: tokensTotales(t).n })
        }
      }
      if (nuevos.length > 0) {
        await update($, historial, h => [...h, ...nuevos].slice(-300))
        await $.store.set('historial', JSON.stringify([...(await read($, historial))]))
      }

      const vivos = nuevas.filter(t => t.estado === 'EN_CURSO').length
      animando = vivos > 0
      $.ui.status(vivos > 0 ? `Subagentes: ${vivos} en curso de ${nuevas.length}` : undefined)

      // Un lote nuevo abre el panel solo, una vez.
      if (indice.lote !== lote) {
        lote = indice.lote
        if (vivos > 0) void $.ui.open({ id: PANE, title: 'Subagentes' })
      }
    }
    $.clock.every(500, async () => {
      try {
        await sondear()
      } catch (err) {
        const m = `error en el sondeo: ${err instanceof Error ? err.message : String(err)}`
        if (m !== ultimaDiag) {
          ultimaDiag = m
          await update($, diag, () => m)
        }
      }
    })

    // Autoscroll al final de la pestaña de un agente, salvo que el usuario haya subido.
    $.clock.every(200, async () => {
      if (pendiente === 0) return
      if (--pendiente > 0) return
      if (!(await read($, seguir)) || (await read($, foco)) === '') return
      try {
        await $.ui.scroll({ in: PANE, to: 'end' })
      } catch {
        // el panel no está abierto o no se dibuja ahora
      }
    })

    // Animación: solo redibuja mientras haya alguien trabajando.
    $.clock.every(MS_FOTOGRAMA, async () => {
      if (!animando) return
      if (silencio > 0) {
        silencio--
        return
      }
      // En la pestaña de un agente el árbol es enorme: late cada ~0,5 s (reloj y giro), para que los clics no
      // compitan con un dibujo pesado. En el Resumen, que es ligero, la animación va fluida.
      if ((await read($, foco)) !== '' && ++latido % 2 !== 0) return
      const ahora = await $.clock.now()
      await update($, reloj, r => ({ frame: r.frame + 1, ahora }))
    })

    return next(e)
  })

  // En el terminal el plugin sí oye la rueda: arriba = deja de seguir, abajo del todo = vuelve a seguir.
  on('ui.scroll', { requestId: PANE }, async ($, e, next) => {
    // Solo el terminal informa de la rueda con fiabilidad; en Desktop este evento podía reactivar «seguir» sin querer.
    if (enTerminal && e.origin.kind === 'person') {
      const abajo = e.offset >= e.contentRows - e.bodyRows - 1
      if (abajo !== (await read($, seguir))) await update($, seguir, () => abajo)
    }
    return next(e)
  })

  on('command.run', { command: 'subagentes' }, async $ => {
    await $.ui.open({ id: PANE, title: 'Subagentes' })

    return { text: 'Panel de subagentes abierto.' }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button, Select } = $.ui.resolve(e)
    // Las lecturas van en paralelo: cuanto menos tarda un dibujo, menos pulsaciones caen a mitad de uno.
    const [diagnostico, todas, cerr, elegido, desplegados, verRazon, siguiendo, reloj0, cuota, dinero, todasFichas, registros] =
      await Promise.all([
        read($, diag),
        read($, tareas),
        read($, cerrados),
        read($, foco),
        read($, abiertos),
        read($, razon),
        read($, seguir),
        read($, reloj),
        read($, plan),
        read($, gasto),
        read($, fichas),
        read($, historial),
      ])
    const lista = todas.filter(x => !cerr.includes(`${x.id}:${x.inicio_ms}`))
    const { frame } = reloj0
    const ahora = await $.clock.now()

    // Sin agentes visibles pero con historial (fichas o gasto del proyecto) se enseña el Resumen igualmente.
    const hayHistorial = todasFichas.length > 0 || dinero.proyecto > 0
    if (lista.length === 0 && !hayHistorial) {
      return (
        <Box flexDirection="column" padding="sm">
          <Text mono dimColor>
            subagentes v{VERSION} ·{' '}
            {todas.length > 0
              ? `${todas.length} agentes, todos cerrados`
              : 'sin sesiones. Aparecen aquí cuando lanzar.py lance un lote.'}
          </Text>
          {todas.length > 0 ? (
            <Button
              key="reabrir"
              label="↺ reabrir los cerrados"
              onPress={() => {
                void update($, cerrados, () => [])
                void $.store.set('cerrados', '[]')
              }}
            />
          ) : null}
          {diagnostico !== '' ? (
            <Text mono color={/^(error|no encuentro)/.test(diagnostico) ? 'warning' : undefined} dimColor={!/^(error|no encuentro)/.test(diagnostico)} wrap="wrap">
              {diagnostico}
            </Text>
          ) : null}
        </Box>
      )
    }

    // Reducido a un widget: solo una línea por subagente.
    if (e.props.placement === 'widget') {
      return (
        <Box flexDirection="column">
          {lista.map(t => (
            <Text mono>
              {glifo(t.estado, frame)} {t.id} {tiempo(segundos(t, ahora))}
            </Text>
          ))}
        </Box>
      )
    }

    const vivos = lista.filter(t => t.estado === 'EN_CURSO').length
    const hechos = lista.filter(t => t.estado === 'DONE' || t.estado === 'DONE_WITH_CONCERNS').length
    const fallos = lista.filter(t => color(t.estado) === 'error').length
    const verTodo = elegido.endsWith('!')
    const t = lista.find(x => x.id === elegido.replace(/!$/, ''))
    const totalEur = lista.reduce((n, x) => n + costeEur(x), 0)
    const totalTok = lista.reduce((n, x) => n + tokensTotales(x).n, 0)
    const hayEstimado = lista.some(x => !tokensTotales(x).real)
    const avisos = alertas(lista, cuota, ahora)

    // Mesa de control. Detener: el panel deja una orden y lanzar.py la ejecuta. Reintentar: se relanza esa tarea sola.
    const detener = async (id: string) => {
      let n = 1
      try {
        const previo = JSON.parse(await $.fs.read(en('.subagentes/ordenes.json'))) as { ordenes: { n: number }[] }
        n = Math.max(0, ...previo.ordenes.map(o => o.n)) + 1
      } catch {
        // primera orden
      }
      await $.fs.write(en('.subagentes/ordenes.json'), JSON.stringify({ ordenes: [{ n, accion: 'detener', id }] }))
      // Si el lanzador ya no late (murió o se detuvo), nadie leerá la orden: se mata el proceso por su pid
      // y se marca la fila a mano.
      try {
        const ind = JSON.parse(await $.fs.read(en(INDICE))) as { tareas: { id: string; estado: string; pid?: number; pulso?: number }[] }
        const fila = ind.tareas.find(x => x.id === id)
        if (fila && (fila.estado === 'EN_CURSO' || fila.estado === 'EN_COLA') && (!fila.pulso || (await $.clock.now()) - fila.pulso > 30_000)) {
          if (fila.pid) {
            const pid = String(fila.pid)
            try {
              await $.process.run(['taskkill', '/F', '/T', '/PID', pid])
            } catch {
              try {
                await $.process.run(['kill', '-9', pid])
              } catch {
                // ya no existía
              }
            }
          }
          const de = JSON.parse(await $.fs.read(en(INDICE))) as { tareas: { id: string; estado: string; fin_ms?: number | null }[] }
          for (const x of de.tareas) if (x.id === id) Object.assign(x, { estado: 'DETENIDO', fin_ms: await $.clock.now() })
          await $.fs.write(en(INDICE), JSON.stringify(de))
          $.ui.toast(`${id} detenido${fila.pid ? '' : ' (sin pid: solo marcado)'}`)
          return
        }
      } catch {
        // sin índice legible: queda la orden
      }
      $.ui.toast(`Deteniendo ${id}…`)
    }
    const reintentar = async (id: string) => {
      let lanzar: string[] | undefined
      try {
        lanzar = (JSON.parse(await $.fs.read(en(INDICE))) as { lanzar?: string[] }).lanzar
      } catch {
        lanzar = undefined
      }
      if (!lanzar) {
        $.ui.toast('No sé cómo relanzar: lanza el lote de nuevo con lanzar.py')
        return
      }
      void $.process.spawn({ argv: [...lanzar, '--solo', id] })
      $.ui.toast(`Reintentando ${id}…`)
    }

    const terminada = (x: Tarea) => x.estado !== 'EN_CURSO' && x.estado !== 'EN_COLA'
    const cerrar = async (ids: string[]) => {
      silencio = 6
      const claves = lista.filter(x => ids.includes(x.id) && terminada(x)).map(x => `${x.id}:${x.inicio_ms}`)
      if (claves.length === 0) return
      if (ids.includes(elegido.replace(/!$/, ''))) await update($, foco, () => '')
      await update($, cerrados, c => [...c, ...claves].slice(-200))
      await $.store.set('cerrados', JSON.stringify([...(await read($, cerrados))]))
    }
    const cambiar = (id: string) => {
      silencio = 6
      pendiente = 3 // al abrir una pestaña se empieza por lo último
      return update($, foco, () => id)
    }
    const alternar = (clave: string) => {
      silencio = 6
      return update($, abiertos, l => (l.includes(clave) ? l.filter(x => x !== clave) : [...l, clave]))
    }

    // ---- cabecera y pestañas: sin marcos, separadas con líneas tenues
    const regla = (
      <Text mono dimColor wrap="truncate-end">
        {'─'.repeat(120)}
      </Text>
    )

    const cabecera = (
      <Box justifyContent="space-between" alignItems="center">
        <Box gap="sm" alignItems="center">
          <Text mono bold>
            Subagentes
          </Text>
          <Text mono dimColor>
            v{VERSION}
          </Text>
          {vivos > 0 ? (
            <Text mono color="claude">
              {glifo('EN_CURSO', frame)}
            </Text>
          ) : null}
        </Box>
        <Text mono dimColor>
          {vivos} en curso · {hechos} hechos · {fallos} fallidos · {fmtTok(totalTok, !hayEstimado)} tokens ·{' '}
          sesión {fmtEur(dinero.sesion)} · proyecto {fmtEur(dinero.proyecto)}
        </Text>
      </Box>
    )

    // Con pocos agentes, una pestaña cada uno. Con muchos, solo los que trabajan (más el que estás viendo) llevan
    // pestaña; el resto de terminados se elige en un desplegable, para que la barra no ocupe media pantalla.
    const MAX_PESTANAS = 6
    const compacto = lista.length > MAX_PESTANAS
    const orden = (x: Tarea) => (terminada(x) ? 1 : 0)
    const enPestana = (compacto ? lista.filter(x => !terminada(x) || x.id === t?.id) : [...lista]).sort(
      (x, y) => orden(x) - orden(y),
    )
    const enSelector = compacto ? lista.filter(x => terminada(x) && x.id !== t?.id) : []
    const hechas = lista.filter(terminada)
    const pestanas = (
      <Box gap="sm" flexWrap="wrap" alignItems="center">
        <Button
          key="resumen"
          label={t === undefined ? '[ Resumen ]' : '  Resumen  '}
          onPress={() => cambiar('')}
        />
        {lista.length === 0 && todas.length > 0 ? (
          <Button
            key="reabrir-resumen"
            label={`↺ reabrir los cerrados (${todas.length})`}
            onPress={() => {
              void update($, cerrados, () => [])
              void $.store.set('cerrados', '[]')
            }}
          />
        ) : null}
        {enPestana.map(x => (
          <Box alignItems="center">
            <Button
              key={x.id}
              label={`${x.id === t?.id ? '[' : ' '} ${glifo(x.estado, frame)} ${x.id} ${x.id === t?.id ? ']' : ' '}`}
              onPress={() => cambiar(x.id)}
            />
            {terminada(x) ? <Button key={`x-${x.id}`} label="✕" onPress={() => cerrar([x.id])} /> : null}
          </Box>
        ))}
        {enSelector.length > 0 ? (
          <Select
            key="terminados"
            label="Terminados"
            value=""
            options={[
              { value: '', label: `elegir (${enSelector.length})…` },
              ...enSelector.map(x => ({
                value: x.id,
                label: `${glifo(x.estado, 0)} ${x.id} · ${tiempo(segundos(x, ahora))} · ${fmtEur(costeEur(x))}`,
              })),
            ]}
            onSelect={v => {
              if (v !== '') cambiar(v)
            }}
          />
        ) : null}
        {hechas.length > 1 ? (
          <Button
            key="cerrar-hechos"
            label={`✕ cerrar terminados (${hechas.length})`}
            onPress={() => cerrar(hechas.map(x => x.id))}
          />
        ) : null}
      </Box>
    )

    // Barra de nivel con cajas de fondo (no con caracteres): nítida y alineada en cualquier fuente.
    const terminal = e.surface === 'terminal'
    enTerminal = terminal
    const nivel = (pct: number, ancho?: number) => (
      <Box
        {...(ancho !== undefined ? { width: ancho } : { flexGrow: 1 })}
        minWidth={8}
        backgroundColor={terminal ? 'userMessageBackground' : 'promptBorder'}
        height={terminal ? 1 : 0.3}
      >
        <Box
          width={`${Math.max(0, Math.min(100, Math.round(pct)))}%`}
          height={terminal ? 1 : 0.3}
          backgroundColor="claude"
        />
      </Box>
    )

    const pie =
      cuota !== null ? (
        <Box alignItems="center" gap="sm" flexWrap="wrap">
          <Text mono dimColor>
            MiniMax · 5 h
          </Text>
          {nivel(parseFloat(cuota.p5) || 0, 14)}
          <Text mono dimColor>
            {cuota.p5} · semana
          </Text>
          {nivel(parseFloat(cuota.pw) || 0, 14)}
          <Text mono dimColor>
            {cuota.pw} · reinicia en {reinicio(cuota.fin5_ms, ahora)}
            {ahora - cuota.ts > 180_000 ? ` · hace ${Math.round((ahora - cuota.ts) / 60_000)} min` : ''}
          </Text>
        </Box>
      ) : (
        <Text mono dimColor>
          MiniMax · sin datos del plan · `python lanzar.py cuota` los consulta (necesita la clave del plan)
        </Text>
      )

    const marco = (hijos: RenderChildren) => (
      <Box flexDirection="column" gap="sm" padding="sm">
        {cabecera}
        {pestanas}
        {regla}
        {avisos.length > 0 ? (
          <Box flexDirection="column">
            {avisos.map(a => (
              <Text mono color={a.grave ? 'warning' : undefined} dimColor={!a.grave}>
                {'▲ '}
                {a.txt}
              </Text>
            ))}
          </Box>
        ) : null}
        {hijos}
        {regla}
        {pie}
      </Box>
    )

    // Una fila con sangría francesa: marca fija a la izquierda, texto que se parte a su lado.
    const fila = (
      marca: string,
      cuerpo: string,
      o: { dim?: boolean; bold?: boolean; italic?: boolean; c?: 'error' | 'success' | 'claude' } = {},
    ) => (
      <Box>
        <Text mono dimColor={o.dim} color={o.c}>
          {marca}
        </Text>
        <Box flexGrow={1} flexShrink={1}>
          <Text mono wrap="wrap" dimColor={o.dim} bold={o.bold} italic={o.italic} color={o.c}>
            {cuerpo}
          </Text>
        </Box>
      </Box>
    )

    // ================= RESUMEN =================
    if (t === undefined) {
      const acciones = lista.flatMap(x => x.eventos.filter(v => v.k === 'tool'))
      const cuenta = new Map<string, number>()
      for (const a of acciones) cuenta.set(a.n, (cuenta.get(a.n) ?? 0) + 1)
      const mvp = [...cuenta.entries()].sort((a, b) => b[1] - a[1])[0]
      const rutas = new Set(acciones.filter(a => ES_ESCRITURA.test(a.n)).map(a => a.a.trim().split(/\s+/)[0] ?? ''))
      const ejecuciones = acciones.filter(a => ES_EJECUCION.test(a.n)).length
      const tests = acciones.filter(a => ES_EJECUCION.test(a.n) && ES_TEST.test(a.a)).length
      const imagenes = lista.reduce((n, x) => n + x.imagenes.length, 0)
      const atascados = lista.filter(x => atascado(x, ahora))
      const durMax = lista.reduce<Tarea | undefined>((m, x) => (m === undefined || segundos(x, ahora) > segundos(m, ahora) ? x : m), undefined)
      const durTotal = Math.max(...lista.map(x => segundos(x, ahora)))

      const kv = (k: string, v: string, sub = '') => (
        <Box>
          <Text mono dimColor>
            {k.padEnd(16)}
          </Text>
          <Text mono>{v}</Text>
          {sub !== '' ? (
            <Text mono dimColor>
              {'  '}
              {sub}
            </Text>
          ) : null}
        </Box>
      )

      // Gráfico: tokens por agente de todo el proyecto (también los ya cerrados). Una línea por agente con columnas
      // fijas — estado, nombre, barra, tokens, coste — para que todo quede alineado. La barra mide los tokens totales
      // frente al mayor consumidor; la pista tenue (░) marca la escala.
      const top = [...todasFichas].sort((x, y) => y.tok - x.tok).slice(0, 10)
      const maxTok = Math.max(1, ...top.map(f => f.tok))
      const porModeloTok = new Map<string, { tok: number; n: number }>()
      for (const f of todasFichas) {
        const m = porModeloTok.get(f.modelo) ?? { tok: 0, n: 0 }
        porModeloTok.set(f.modelo, { tok: m.tok + f.tok, n: m.n + 1 })
      }
      const variosModelos = porModeloTok.size > 1
      const grafico =
        top.length > 0 ? (
          <Box flexDirection="column">
            <Text mono bold>
              Tokens por agente
            </Text>
            <Text mono dimColor>
              ejecuciones del proyecto, de más a menos consumo · ~ = estimado
            </Text>
            {top.map(f => {
              const quien = variosModelos ? `${f.id.slice(0, 13)} · ${f.modelo.slice(0, 8)}` : f.id.slice(0, 22)
              const detalle = f.real && f.ent + f.sal > 0 ? `↓${fmtTok(f.ent, true)} ↑${fmtTok(f.sal, true)}` : ''
              return (
                <Box alignItems="center" gap="sm">
                  <Text mono color={color(f.estado)}>
                    {glifo(f.estado, 0)}
                  </Text>
                  <Text mono>{quien.padEnd(22)}</Text>
                  {nivel((f.tok / maxTok) * 100)}
                  <Text mono bold>
                    {(f.tok > 0 ? fmtTok(f.tok, f.real) : '—').padStart(7)}
                  </Text>
                  <Text mono dimColor>
                    {fmtEur(f.eur).padStart(8)}
                  </Text>
                  <Text mono dimColor>
                    {detalle.padEnd(15)}
                  </Text>
                </Box>
              )
            })}
            {todasFichas.length > top.length ? (
              <Text mono dimColor>
                … y {todasFichas.length - top.length} más con menos consumo
              </Text>
            ) : null}
            {variosModelos ? (
              <Text mono dimColor>
                {[...porModeloTok.entries()]
                  .sort((x, y) => y[1].tok - x[1].tok)
                  .map(([m, v]) => `${m} ${fmtTok(v.tok, true)} en ${v.n}`)
                  .join(' · ')}
              </Text>
            ) : null}
          </Box>
        ) : null

      // Ranking de modelos, con todo el historial guardado entre sesiones.
      const porModelo = new Map<string, Registro[]>()
      for (const r of registros) porModelo.set(r.modelo, [...(porModelo.get(r.modelo) ?? []), r])
      const ranking =
        porModelo.size > 0 ? (
          <Box flexDirection="column">
            <Text mono bold>
              Modelos (histórico)
            </Text>
            {[...porModelo.entries()]
              .sort((a, b) => b[1].length - a[1].length)
              .map(([modelo, rs]) => {
                const ok = rs.filter(r => r.estado === 'DONE' || r.estado === 'DONE_WITH_CONCERNS').length
                const medio = (f: (r: Registro) => number) => rs.reduce((n, r) => n + f(r), 0) / rs.length
                return (
                  <Box>
                    <Text mono dimColor>
                      {modelo.padEnd(11)}
                    </Text>
                    <Text mono>
                      {rs.length} ejecuciones · {Math.round((ok / rs.length) * 100)} % éxito ·{' '}
                      {tiempo(Math.round(medio(r => r.seg)))} de media · {fmtEur(medio(r => r.eur))} cada una
                    </Text>
                  </Box>
                )
              })}
          </Box>
        ) : null

      return marco(
        <Box flexDirection="column" gap="md">
          <Box flexDirection="column">
            <Text mono bold>
              Agentes
            </Text>
            {lista.map(x => {
              const ultimo = [...x.eventos].reverse().find(v => v.k === 'tool')
              const texto = [...x.eventos].reverse().find(v => v.k === 'texto')
              const que =
                ultimo && ultimo.k === 'tool'
                  ? `${ultimo.n}(${ultimo.a.split('\n')[0]?.trim() ?? ''}${ultimo.a.includes('\n') ? ' …' : ''})`
                  : texto && texto.k === 'texto'
                    ? (texto.t.trim().split('\n')[0] ?? '')
                    : 'sin actividad aún'
              const tk = tokensTotales(x)
              const parado = atascado(x, ahora)
              return (
                <Box flexDirection="column">
                  <Box justifyContent="space-between" alignItems="center">
                    <Box gap="sm">
                      <Text mono bold color={parado ? 'warning' : color(x.estado)}>
                        {parado ? '▲' : glifo(x.estado, frame)}
                      </Text>
                      <Text mono bold>
                        {x.id}
                      </Text>
                      <Text mono dimColor>
                        {x.modelo} · {x.cli}
                      </Text>
                    </Box>
                    <Box gap="md" alignItems="center">
                      <Text mono dimColor tabular>
                        {tiempo(segundos(x, ahora))} · {fmtTok(tk.n, tk.real)} tok · {fmtEur(costeEur(x))}
                      </Text>
                      <Button key={`abrir-${x.id}`} label="abrir ▸" onPress={() => cambiar(x.id)} />
                    </Box>
                  </Box>
                  <Text mono dimColor wrap="truncate-end">
                    {'  ⎿ '}
                    {parado ? `sin actividad desde hace ${tiempo(Math.round((ahora - x.act_ms) / 1000))}` : que}
                  </Text>
                </Box>
              )
            })}
          </Box>
          <Box flexDirection="column">
            <Text mono bold>
              Resumen
            </Text>
            {kv('Duración', tiempo(durTotal), `${lista.length} subagentes`)}
            {kv('Acciones', String(acciones.length), `${cuenta.size} herramientas distintas`)}
            {kv('Más usada', mvp?.[0] ?? '—', mvp ? `${mvp[1]} veces` : 'sin acciones aún')}
            {kv('Ficheros', String(rutas.size), rutas.size === 0 ? 'solo lectura' : 'tocados')}
            {kv('Ejecuciones', String(ejecuciones), `${tests} de tests`)}
            {kv('Tokens', fmtTok(totalTok, !hayEstimado), hayEstimado ? 'parte estimados' : 'informados por el CLI')}
            {kv('Más largo', durMax ? tiempo(segundos(durMax, ahora)) : '—', durMax?.id ?? '')}
            {imagenes > 0 ? kv('Imágenes', String(imagenes)) : null}
            {atascados.length > 0 ? kv('Atascados', String(atascados.length), atascados.map(x => x.id).join(', ')) : null}
            {kv('Coste visible', fmtEur(totalEur), comparar(totalEur))}
            {kv('Coste sesión', fmtEur(dinero.sesion), comparar(dinero.sesion))}
            {kv('Coste proyecto', fmtEur(dinero.proyecto), comparar(dinero.proyecto))}
          </Box>
          {grafico}
          {ranking}
        </Box>,
      )
    }

    // ================= UN AGENTE =================
    const corriendo = t.estado === 'EN_CURSO' || t.estado === 'ABANDONADO'
    const verbo = VERBOS[Math.floor(frame / 40) % VERBOS.length] ?? 'Trabajando'
    // Estado global de los resultados: normal → expandido ("*") → comprimido ("-*") → normal. Cada paso borra las marcas sueltas.
    const modo = desplegados.includes('*') ? 'abierto' : desplegados.includes('-*') ? 'cerrado' : 'normal'
    const todos = modo === 'abierto'
    const cicloModo = () => {
      silencio = 6
      return update($, abiertos, () => (modo === 'normal' ? ['*'] : modo === 'abierto' ? ['-*'] : []))
    }
    // La flecha de un bloque: lo pliega si se ve y lo abre si está plegado, sea cual sea el modo global.
    const flecha = (clave: string, plegado: boolean) => {
      silencio = 6
      return update($, abiertos, l => {
        const sin = l.filter(x => x !== clave && x !== `-${clave}`)
        return plegado ? (modo === 'cerrado' ? [...sin, clave] : sin) : [...sin, `-${clave}`]
      })
    }
    const eventos = t.eventos
    const base = t.eventos.length - eventos.length
    const tok = tokensTotales(t)

    // Rutas cortas: se quita la carpeta de trabajo del agente (la suya, en las tres grafías que aparecen en los logs).
    const fw = t.cwd.replace(/\\/g, '/')
    const msys = fw.replace(/^([A-Za-z]):/, (_m, d: string) => `/${d.toLowerCase()}`)
    const corto = (txt: string) => {
      let o = txt
      for (const raiz of [t.cwd, fw, msys]) if (raiz !== '') o = o.split(`${raiz}\\`).join('').split(`${raiz}/`).join('')
      return o
    }

    // Varias ediciones seguidas del mismo fichero se juntan en una fila: «Update(llm.rs) ×3  +109 −57».
    type Item = { v: Evento; i: number; n: number; ms: number; d: string[] }
    const items: Item[] = []
    eventos.forEach((v, i) => {
      const ult = items[items.length - 1]
      const u = ult?.v
      if (ult && u && v.k === 'tool' && u.k === 'tool' && v.d && u.d && v.fin && u.fin && !v.e && !u.e && v.n === u.n && v.a === u.a) {
        ult.n++
        ult.ms += v.ms
        ult.d = [...ult.d, ...v.d]
      } else {
        items.push({ v, i, n: 1, ms: v.k === 'tool' ? v.ms : 0, d: v.k === 'tool' ? (v.d ?? []) : [] })
      }
    })

    // Solo los últimos 40 eventos se dibujan con todo su detalle. Los anteriores siguen a la vista, pero como una
    // línea cada uno dentro de un único texto: miles de nodos por dibujo eran lo que más pesaba.
    const VENTANA = 40
    const corte = eventos.length - VENTANA
    const verViejos = desplegados.includes('+viejos')
    const compactos = verViejos ? [] : items.filter(it => it.i < corte)
    const ricos = verViejos ? items : items.filter(it => it.i >= corte)
    const lineaCompacta = (it: Item): string => {
      const e = it.v
      if (e.k === 'texto') return `● ${(e.t.trim().split('\n')[0] ?? '').slice(0, 110)}`
      if (e.k === 'razon') return `∴ pensamiento · ${e.t.trim().split('\n').length} líneas`
      const a = (corto(e.a).split('\n')[0] ?? '').slice(0, 90)
      return `${e.e ? '✗' : '●'} ${e.n}(${a})${it.n > 1 ? ` ×${it.n}` : ''}${it.ms > 0 ? `  ${(it.ms / 1000).toFixed(1).replace('.', ',')}s` : ''}`
    }

    const bloques = ricos.map((it, orden) => {
      const v = it.v
      const kb = `${base + it.i}`
      // Todo sigue en pantalla, pero lo antiguo (más de 60 eventos atrás) va con los detalles plegados: dibujar miles de
      // líneas a la vez es lo que volvía lento el panel.
      const viejo = it.i < eventos.length - 60
      // La clave del pliegue sale del contenido, no de la posición: con el historial acotado, la posición se desplaza
      // cada vez que el agente añade un evento y el pliegue abierto saltaba a otro bloque o se cerraba.
      const clave =
        v.k === 'tool'
          ? `${t.id}:T:${v.id || `${v.n}${v.a.slice(0, 60)}${v.ms}`}`
          : `${t.id}:${v.k === 'razon' ? 'z' : 'x'}:${v.t.trim().slice(0, 40)}`
      if (v.k === 'texto') {
        const lineas = v.t.trim().split('\n')
        if (lineas.length === 1 && lineas[0] === '') return null
        const largo = lineas.length > (viejo ? 3 : 10)
        const plegado = largo && !(todos || desplegados.includes(clave))
        const vistas = plegado ? lineas.slice(0, viejo ? 3 : 8) : lineas
        return (
          <Box flexDirection="column" paddingTop={orden === 0 ? undefined : 'sm'}>
            {vistas.map((l, j) => fila(j === 0 ? '● ' : '  ', l))}
            {largo ? (
              <Button
                key={`t-${kb}`}
                plain
                dimColor
                label={plegado ? `  … +${lineas.length - vistas.length} líneas ▸` : '  ▾ menos'}
                onPress={() => alternar(clave)}
              />
            ) : null}
          </Box>
        )
      }

      if (v.k === 'razon') {
        const lineas = v.t.trim().split('\n')
        // Con el razonamiento abierto por defecto, la cabecera lo pliega (marca "-clave"); si no, lo abre ("clave").
        const porDefecto = (verRazon || todos) && modo !== 'cerrado' && !viejo
        const abiertaRazon = porDefecto ? !desplegados.includes(`-${clave}`) : desplegados.includes(clave) && !desplegados.includes(`-${clave}`)
        return (
          <Box flexDirection="column">
            <Button
              key={`z-${kb}`}
              plain
              dimColor
              label={`∴ Pensamiento · ${lineas.length} ${lineas.length === 1 ? 'línea' : 'líneas'} ${abiertaRazon ? '▾' : '▸'}`}
              onPress={() => flecha(clave, !abiertaRazon)}
            />
            {abiertaRazon ? lineas.map(l => fila('  ┃ ', l, { dim: true, italic: true })) : null}
          </Box>
        )
      }

      // herramienta: una cabecera de una línea y, debajo, un resumen de lo que hizo o devolvió
      // Un Read devuelve el fichero entero: no informa, así que va plegado salvo que lo abras.
      const oculto =
        desplegados.includes(`-${clave}`) ||
        ((modo === 'cerrado' || (v.n === 'Read' && modo !== 'abierto') || (viejo && modo !== 'abierto')) && !desplegados.includes(clave))
      const args = corto(v.a)
      const lineas = v.o === '' ? [] : corto(v.o).replace(/\s+$/, '').split('\n')
      const puntoColor = v.e ? 'error' : v.fin ? 'success' : 'claude'
      const punto = v.fin || frame % 12 < 6 ? '●' : '○'
      const imgs = [...new Set((v.o.match(IMAGEN) ?? []).map(m => m.trim()))].slice(0, 3)
      const cmd = args.split('\n')
      const cmdLargo = cmd.length > 1 || args.length > 90
      const dl = it.d
      const anadidas = dl.filter(l => l.startsWith('+')).length
      const quitadas = dl.filter(l => l.startsWith('-')).length
      // Los cambios y las salidas largas se ven al abrir; una salida corta (≤ 3 líneas) se ve siempre, sin botón.
      const corta = dl.length === 0 && v.fin && lineas.length > 0 && lineas.length <= 3 && v.o.length <= 300
      const hayDetalle = dl.length > 0 || (!corta && lineas.length > 0) || cmdLargo
      const plegado = oculto && hayDetalle
      const abierto = !plegado && (modo === 'abierto' || desplegados.includes(clave))
      const mostrar = abierto ? lineas.slice(0, LINEAS_EXPANDIDO) : lineas.slice(0, LINEAS_COLAPSADO)
      const resto = lineas.length - mostrar.length
      const dmostrar = abierto ? dl.slice(0, LINEAS_EXPANDIDO) : []
      const duracion = it.ms > 0 && v.fin ? `${(it.ms / 1000).toFixed(1).replace('.', ',')}s` : ''

      return (
        <Box flexDirection="column">
          <Box alignItems="center">
            <Text mono color={puntoColor}>
              {punto}{' '}
            </Text>
            <Text mono bold>
              {v.n}
            </Text>
            <Box flexShrink={1}>
              <Text mono wrap="truncate-end">
                ({cmd[0]?.trim()}{cmd.length > 1 ? ' …' : ''})
              </Text>
            </Box>
            <Text mono dimColor>
              {it.n > 1 ? ` ×${it.n}` : ''}
              {duracion !== '' ? `  ${duracion}` : ''}
            </Text>
            {hayDetalle ? (
              <Button key={`r-${kb}`} plain dimColor label={plegado ? ' ▸' : ' ▾'} onPress={() => flecha(clave, plegado)} />
            ) : null}
          </Box>
          {abierto && cmdLargo ? (
            <Box flexDirection="column">
              {cmd.slice(0, LINEAS_EXPANDIDO).map((l, j) => fila(j === 0 ? '  $ ' : '    ', l, { dim: true }))}
            </Box>
          ) : null}
          {dl.length > 0 ? (
            <Box flexDirection="column">
              <Box>
                <Text mono dimColor>
                  {'  ⎿ '}
                </Text>
                <Text mono color="diffAdded">
                  +{anadidas}
                </Text>
                <Text mono color="diffRemoved">
                  {' '}−{quitadas}
                </Text>
                {!v.fin ? (
                  <Text mono dimColor>
                    {' '}
                    aplicando…
                  </Text>
                ) : null}
              </Box>
              {dmostrar.map(l => (
                <Text
                  mono
                  wrap="wrap"
                  color={l.startsWith('+') ? 'diffAdded' : l.startsWith('-') ? 'diffRemoved' : undefined}
                  dimColor={!l.startsWith('+') && !l.startsWith('-')}
                >
                  {'    '}
                  {l}
                </Text>
              ))}
              {abierto && dl.length > dmostrar.length ? (
                <Text mono dimColor>
                  {'    '}… +{dl.length - dmostrar.length} líneas
                </Text>
              ) : null}
            </Box>
          ) : plegado && v.fin && lineas.length > 0 ? (
            <Text mono dimColor>
              {'  ⎿ '}
              {lineas.length} {lineas.length === 1 ? 'línea' : 'líneas'}
            </Text>
          ) : !v.fin ? (
            <Text mono dimColor>
              {'  ⎿ '}ejecutando…
            </Text>
          ) : lineas.length === 0 ? (
            <Text mono dimColor>
              {'  ⎿ '}
              {v.sc === true ? 'salida no capturada (lanza el subagente en modo JSON)' : '(sin salida)'}
            </Text>
          ) : (
            <Box flexDirection="column">
              {mostrar.map((l, j) => fila(j === 0 ? '  ⎿ ' : '    ', abierto || l.length <= 160 ? l : `${l.slice(0, 160)}…`, { dim: !v.e, c: v.e ? 'error' : undefined }))}
              {resto > 0 ? (
                <Button
                  key={`m-${kb}`}
                  plain
                  dimColor
                  label={`    … +${resto} ${resto === 1 ? 'línea' : 'líneas'} ▸`}
                  onPress={() => alternar(clave)}
                />
              ) : null}
            </Box>
          )}
          {imgs.map(m => (
            <Text mono dimColor>
              {'    '}🖼 {m}
            </Text>
          ))}
        </Box>
      )
    })

    return marco(
      <Box flexDirection="column" gap="sm">
        <Box justifyContent="space-between" alignItems="center">
          <Text mono bold color={color(t.estado)}>
            {glifo(t.estado, frame)} {t.id} · {t.estado}
          </Text>
          <Text mono dimColor>
            {t.modelo} · {t.cli} · {fmtEur(costeEur(t))}
          </Text>
        </Box>

        <Box gap="sm" flexWrap="wrap">
          {corriendo ? (
            <Button key="detener" label="■ detener" onPress={() => detener(t.id)} />
          ) : (
            <Button key="reintentar" label="↻ reintentar" onPress={() => reintentar(t.id)} />
          )}
          <Button
            key="razon"
            label={verRazon ? '∴ razonamiento: abierto' : '∴ razonamiento: plegado'}
            onPress={() => {
              silencio = 6
              void update($, razon, v => !v)
            }}
          />
          <Button
            key="seguir"
            label={siguiendo ? '⤓ siguiendo el final' : '⤒ quieto (pulsa para seguir)'}
            onPress={() => {
              silencio = 6
              pendiente = 3
              void update($, seguir, v => !v)
            }}
          />
          <Button
            key="todo"
            label={modo === 'normal' ? '▸ expandir resultados' : modo === 'abierto' ? '▾ comprimir resultados' : '↺ restaurar resultados'}
            onPress={cicloModo}
          />
        </Box>

        <Box flexDirection="column" paddingTop="sm">
          {t.prompt !== '' ? (
            <Box flexDirection="column" backgroundColor="userMessageBackground" paddingX="sm" marginBottom="sm">
              {t.prompt
                .split('\n')
                .slice(0, verTodo ? 60 : 4)
                .map((l, i) => fila(i === 0 ? '> ' : '  ', l))}
            </Box>
          ) : null}
          {base > 0 ? (
            <Text mono dimColor>
              ⋮ {base} eventos anteriores
            </Text>
          ) : null}
          {compactos.length > 0 ? (
            <Box flexDirection="column">
              <Button
                key="viejos"
                plain
                dimColor
                label={`▸ ${compactos.length} anteriores, en una línea cada uno · pulsa para ver el detalle`}
                onPress={() => alternar('+viejos')}
              />
              <Text mono dimColor wrap="wrap">
                {compactos.map(lineaCompacta).join('\n')}
              </Text>
            </Box>
          ) : verViejos && corte > 0 ? (
            <Button key="viejos" plain dimColor label="▾ volver a lo anterior en una línea" onPress={() => alternar('+viejos')} />
          ) : null}
          {bloques}
          <Box>
            <Text mono bold color={atascado(t, ahora) ? 'warning' : corriendo ? 'claude' : color(t.estado)}>
              {glifo(t.estado, frame)} {atascado(t, ahora) ? `Sin actividad desde hace ${tiempo(Math.round((ahora - t.act_ms) / 1000))}` : corriendo ? `${verbo}…` : t.estado}
            </Text>
            <Text mono dimColor>
              {' '}
              ({tiempo(segundos(t, ahora))} · ↓ {fmtTok(tok.n, tok.real)} tokens ·{' '}
              {t.eventos.filter(v => v.k === 'tool').length} acciones)
            </Text>
            {corriendo ? <Text mono>{frame % 14 < 7 ? ' ▍' : '  '}</Text> : null}
          </Box>
        </Box>
      </Box>,
    )
  })
}

const IMAGEN = /[\w@%+=:,.\\/~-]+\.(?:png|jpe?g|gif|webp|bmp)\b/gi
const ES_ESCRITURA = /^(Write|Update)$/
const ES_EJECUCION = /^Bash$/
const ES_TEST = /test|pytest|jest|vitest|cargo test|npm t/i



/** Bytes que ocupa un texto en UTF-8 (el log se lee por desplazamiento en bytes, no en caracteres). */
function bytesUtf8(t: string): number {
  let n = 0
  for (let i = 0; i < t.length; i++) {
    const c = t.charCodeAt(i)
    if (c < 0x80) n += 1
    else if (c < 0x800) n += 2
    else if (c >= 0xd800 && c <= 0xdbff) {
      n += 4 // par sustituto: un carácter de 4 bytes
      i++
    } else n += 3
  }
  return n
}

function fmtTok(n: number, real: boolean): string {
  const p = real ? '' : '~'
  return n >= 1_000_000 ? `${p}${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${p}${(n / 1000).toFixed(1)}k` : `${p}${n}`
}


function fmtEur(eur: number): string {
  return eur < 0.01 ? '<0,01 €' : `${eur.toFixed(2).replace('.', ',')} €`
}

// Precios orientativos en España; ajusta la lista a tu gusto.
const CARTA: [string, number][] = [
  ['un sobre de kétchup', 0.3],
  ['unas patatas pequeñas', 2.5],
  ['un McFlurry', 3.5],
  ['un Big Mac', 5.5],
  ['un menú Big Mac', 10.5],
]

function comparar(eur: number): string {
  if (eur <= 0) return 'gratis'
  const grande = [...CARTA].reverse().find(([, p]) => eur / p >= 0.5)
  if (grande) return `≈ ${(eur / grande[1]).toFixed(1).replace('.', ',')} × ${grande[0]}`
  const [nombre, precio] = CARTA[0]!
  return `≈ ${Math.max(1, Math.round((eur / precio) * 100))} % de ${nombre}`
}
