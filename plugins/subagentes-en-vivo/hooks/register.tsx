import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

import type { Plan, Reloj, Tarea } from '../types'

const PANE = 'subagentes'
const INDICE = '.subagentes/vivo.json'
const LINEAS_GUARDADAS = 400
const BYTES_COLA = 65536
const MS_FOTOGRAMA = 80
const MAX_PROMPT = 1500

// Cambia la etiqueta si cambian los campos de Tarea: rechaza lo que guardó una
// versión anterior, que sobrevive a una recarga.
const tareas = atom({ plugin: 'subagentes-en-vivo', key: 'tareas' } as const, [], {
  shape: 'tareas-4',
})
const plan = atom({ plugin: 'subagentes-en-vivo', key: 'plan' } as const, null as Plan | null, {
  shape: 'plan-1',
})
const foco = atom({ plugin: 'subagentes-en-vivo', key: 'foco' } as const, '')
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
}
type Indice = { lote: number; tareas: Fila[]; plan?: Plan }

const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007]*\u0007/g
// Hermes marca cada herramienta con "┊"; OpenCode con "| Herramienta" o "$ orden".
const ES_COMANDO = /^\s*(┊|\$ |\| |→ |⚙)/
const ES_PENSAMIENTO = /^\s*(💭|🧠|Reasoning|Thinking|<think)/i

function limpiar(texto: string): string[] {
  return texto
    .replace(ANSI, '')
    .replace(/\r/g, '\n')
    .split('\n')
    .map(l => l.trimEnd())
    .filter(l => l.length > 0)
    .map(l => (l.length > 2000 ? l.slice(0, 2000) + '…' : l))
}

const GIRO = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏']
const ONDA = ['▁', '▂', '▃', '▄', '▅', '▆', '▇', '█', '▇', '▆', '▅', '▄', '▃', '▂']

function icono(estado: string, frame = 0): string {
  if (estado === 'EN_COLA') return '·'
  if (estado === 'EN_CURSO') return GIRO[Math.floor(frame / 1) % GIRO.length] ?? '▶'
  if (estado === 'DONE') return '✓'
  if (estado === 'DONE_WITH_CONCERNS') return '!'
  return '✗'
}

const VERBOS = ['Trabajando', 'Leyendo el repo', 'Pensando', 'Escribiendo', 'Probando']

// Monocromo: el estado se lee por el glifo.  ● trabaja  ○ en cola  ✓ hecho  ! dudas  ▲ bloqueado  ✗ falló
function glifo(estado: string, frame = 0): string {
  if (estado === 'EN_COLA') return '○'
  if (estado === 'EN_CURSO') return GIRO[frame % GIRO.length] ?? '●'
  if (estado === 'DONE') return '✓'
  if (estado === 'DONE_WITH_CONCERNS') return '!'
  if (estado === 'NEEDS_CONTEXT' || estado === 'BLOCKED') return '▲'
  return '✗'
}

function color(estado: string): 'inactive' | 'claude' | 'success' | 'warning' | 'error' {
  if (estado === 'EN_COLA') return 'inactive'
  if (estado === 'EN_CURSO') return 'claude'
  if (estado === 'DONE') return 'success'
  if (estado === 'DONE_WITH_CONCERNS' || estado === 'NEEDS_CONTEXT') return 'warning'
  return 'error'
}

function tiempo(s: number): string {
  return s >= 60 ? `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s` : `${s}s`
}

function segundos(t: Tarea, ahora: number): number {
  if (t.inicio_ms === 0) return 0
  return Math.max(0, Math.round(((t.fin_ms ?? ahora) - t.inicio_ms) / 1000))
}

// Estimación: ~4 caracteres por token, sobre el encargo y todo lo que el agente ha escrito.
function tokens(t: Tarea): string {
  const n = Math.round((t.bytes + t.prompt.length) / 4)
  return n >= 1000 ? `~${(n / 1000).toFixed(1)}k` : `~${n}`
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

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'subagentes',
      description: 'Muestra en directo la conversación de los subagentes externos',
    })

    // Lee el índice y los logs.
    $.clock.every(500, async () => {
      let indice: Indice
      try {
        indice = JSON.parse(await $.fs.read(INDICE))
      } catch {
        return // todavía no hay ningún lote lanzado
      }

      const nuevas: Tarea[] = []
      for (const fila of indice.tareas) {
        let lineas: string[] = []
        let bytes = 0
        try {
          const { size } = await $.fs.stat(fila.log)
          bytes = size
          const desde = Math.max(0, size - BYTES_COLA)
          lineas = limpiar(await $.fs.read(fila.log, { offset: desde, length: size - desde }))
          // Cortar por bytes puede dejar a medias la primera línea.
          if (desde > 0) lineas = lineas.slice(1)
        } catch {
          lineas = []
        }
        // El encargo, como primer mensaje de la conversación. Se lee una vez.
        if (!prompts.has(fila.id) && fila.log) {
          try {
            const ruta = fila.log.replace(/salida\.log$/, 'prompt.md')
            prompts.set(fila.id, (await $.fs.read(ruta)).slice(0, MAX_PROMPT))
          } catch {
            // aún no existe
          }
        }
        nuevas.push({
          id: fila.id,
          modelo: fila.modelo,
          cli: fila.cli,
          estado: fila.estado,
          inicio_ms: fila.inicio_ms,
          fin_ms: fila.fin_ms,
          prompt: prompts.get(fila.id) ?? '',
          bytes,
          comandos: lineas.filter(l => ES_COMANDO.test(l)),
          lineas: lineas.slice(-LINEAS_GUARDADAS),
        })
      }

      const firma = JSON.stringify(nuevas)
      if (firma !== ultimo) {
        ultimo = firma
        await update($, tareas, () => nuevas)
      }

      await update($, plan, () => indice.plan ?? null)

      for (const t of nuevas) {
        const antes = estados.get(t.id)
        if (antes === 'EN_CURSO' && t.estado !== 'EN_CURSO') {
          $.ui.toast(`Subagente ${t.id} (${t.modelo}): ${t.estado}`)
        }
        estados.set(t.id, t.estado)
      }
      const vivos = nuevas.filter(t => t.estado === 'EN_CURSO').length
      animando = vivos > 0
      $.ui.status(
        vivos > 0 ? `Subagentes: ${vivos} en curso de ${nuevas.length}` : undefined,
      )

      // Un lote nuevo abre el panel solo, una vez.
      if (indice.lote !== lote) {
        lote = indice.lote
        if (vivos > 0) void $.ui.open({ id: PANE, title: 'Subagentes' })
      }
    })

    // Animación: solo redibuja mientras haya alguien trabajando.
    $.clock.every(MS_FOTOGRAMA, async () => {
      if (!animando) return
      const ahora = await $.clock.now()
      await update($, reloj, r => ({ frame: r.frame + 1, ahora }))
    })

    return next(e)
  })

  on('command.run', { command: 'subagentes' }, async $ => {
    await $.ui.open({ id: PANE, title: 'Subagentes' })

    return { text: 'Panel de subagentes abierto.' }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    const lista = await read($, tareas)
    const elegido = await read($, foco)
    const { frame, ahora } = await read($, reloj)
    const cuota = await read($, plan)

    if (lista.length === 0) {
      return (
        <Box flexDirection="column" padding="sm">
          <Text mono dimColor>
            subagentes · sin sesiones. Aparecen aquí cuando lanzar.py lance un lote.
          </Text>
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

    // Una sesión a la vez, como pestañas de terminal. Por defecto, la que trabaja.
    const t =
      lista.find(x => x.id === elegido.replace(/!$/, '')) ??
      lista.find(x => x.estado === 'EN_CURSO') ??
      lista[0]!
    const corriendo = t.estado === 'EN_CURSO'
    const verTodo = elegido.endsWith('!')
    const filas = Math.max(8, (e.viewport?.rows ?? 30) - 12)
    const visibles = verTodo ? t.lineas : t.lineas.slice(-filas)
    const oculto = t.lineas.length - visibles.length
    const verbo = VERBOS[Math.floor(frame / 40) % VERBOS.length] ?? 'Trabajando'

    // Una fila con sangría francesa: marca fija a la izquierda, texto que se parte a su lado.
    const fila = (marca: string, cuerpo: string, opts: { dim?: boolean; bold?: boolean; italic?: boolean } = {}) => (
      <Box>
        <Text mono dimColor={opts.dim}>
          {marca}
        </Text>
        <Box flexGrow={1} flexShrink={1}>
          <Text mono wrap="wrap" dimColor={opts.dim} bold={opts.bold} italic={opts.italic}>
            {cuerpo}
          </Text>
        </Box>
      </Box>
    )

    // Cada línea del log pasa a su forma de conversación.
    let nuevoParrafo = true
    const conversacion = visibles.map(l => {
      if (ES_COMANDO.test(l)) {
        nuevoParrafo = true
        return fila('  ⎿ ', l.replace(/^\s*┊\s*/, '').replace(/^\s*(\$ |\| |→ |⚙\s*)/, '$1'), { bold: true })
      }
      if (ES_PENSAMIENTO.test(l)) {
        nuevoParrafo = false
        return fila('  ∴ ', l.replace(ES_PENSAMIENTO, '').trim() || l, { dim: true, italic: true })
      }
      const marca = nuevoParrafo ? '● ' : '  '
      nuevoParrafo = false
      return fila(marca, l)
    })

    return (
      <Box flexDirection="column" padding="sm" gap="sm">
        {/* barra de título */}
        <Box justifyContent="space-between">
          <Text mono dimColor>
            subagentes — {t.id}
          </Text>
          <Text mono dimColor>
            {t.modelo} · {t.cli}
          </Text>
        </Box>

        {/* conversación */}
        <Box flexDirection="column">
          {t.prompt !== '' ? (
            <Box flexDirection="column" backgroundColor="userMessageBackground" paddingX="sm" marginBottom="sm">
              {t.prompt
                .split('\n')
                .slice(0, verTodo ? 60 : 5)
                .map((l, i) => fila(i === 0 ? '> ' : '  ', l))}
              {!verTodo && t.prompt.split('\n').length > 5 ? (
                <Text mono dimColor>
                  {'  '}… {t.prompt.split('\n').length - 5} líneas más
                </Text>
              ) : null}
            </Box>
          ) : null}

          {oculto > 0 ? (
            <Text mono dimColor>
              {'  '}⋮ {oculto} líneas anteriores
            </Text>
          ) : null}

          {conversacion}

          {corriendo ? (
            <Box marginTop="sm">
              <Text mono>
                {glifo(t.estado, frame)}{' '}
              </Text>
              <Text mono bold>
                {verbo}…
              </Text>
              <Text mono dimColor>
                {' '}
                ({tiempo(segundos(t, ahora))} · ↓ {tokens(t)} tokens · {t.comandos.length} acciones)
              </Text>
            </Box>
          ) : (
            <Box marginTop="sm">
              <Text mono bold>
                {glifo(t.estado, frame)} {t.estado}
              </Text>
              <Text mono dimColor>
                {' '}
                ({tiempo(segundos(t, ahora))} · {tokens(t)} tokens · {t.comandos.length} acciones)
              </Text>
            </Box>
          )}
        </Box>

        {/* compositor: solo de adorno, el agente no recibe nada desde aquí */}
        <Box borderStyle="round" borderDimColor paddingX="sm">
          <Text mono bold>
            ❯{' '}
          </Text>
          <Text mono>{corriendo && frame % 14 < 7 ? '▍' : ' '}</Text>
          <Text mono dimColor>
            {corriendo ? ' el subagente trabaja solo · esc no aplica' : ' sesión terminada'}
          </Text>
        </Box>

        {cuota !== null ? (
          <Text mono dimColor>
            MiniMax · 5 h {barra(cuota.p5)} {cuota.p5} · semana {barra(cuota.pw)} {cuota.pw} · reinicia en{' '}
            {reinicio(cuota.fin5_ms, ahora || cuota.ts)}
          </Text>
        ) : null}

        {/* barra de estado: el estado es glifo y peso, no color */}
        <Box justifyContent="space-between" alignItems="center" flexWrap="wrap">
          <Box gap="md" flexWrap="wrap">
            {lista.map(x => (
              <Button
                key={x.id}
                label={`${glifo(x.estado, frame)} ${x.id}`}
                onPress={() => update($, foco, () => x.id)}
              />
            ))}
          </Box>
          <Button
            key="historial"
            label={verTodo ? '▾ solo lo reciente' : '▸ historial completo'}
            onPress={() => update($, foco, () => (verTodo ? t.id : `${t.id}!`))}
          />
        </Box>
      </Box>
    )
  })
}
