import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

import type { Tarea } from '../types'

const PANE = 'subagentes'
const INDICE = '.subagentes/vivo.json'
const LINEAS_GUARDADAS = 40
const BYTES_COLA = 8192

// Cambia la etiqueta si cambian los campos de Tarea: rechaza lo que guardó una
// versión anterior, que sobrevive a una recarga.
const tareas = atom({ plugin: 'subagentes-en-vivo', key: 'tareas' } as const, [], {
  shape: 'tareas-1',
})
const foco = atom({ plugin: 'subagentes-en-vivo', key: 'foco' } as const, '')

type Fila = {
  id: string
  modelo: string
  cli: string
  estado: string
  inicio_ms: number
  fin_ms: number | null
  log: string
}

const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007]*\u0007/g

function limpiar(texto: string): string[] {
  return texto
    .replace(ANSI, '')
    .replace(/\r/g, '\n')
    .split('\n')
    .map(l => l.trimEnd())
    .filter(l => l.length > 0)
    .map(l => (l.length > 400 ? l.slice(0, 400) + '…' : l))
}

function icono(estado: string): string {
  if (estado === 'EN_COLA') return '·'
  if (estado === 'EN_CURSO') return '▶'
  if (estado === 'DONE') return '✓'
  if (estado === 'DONE_WITH_CONCERNS') return '!'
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

export const register: Register = on => {
  let lote = 0
  let ultimo = ''
  const estados = new Map<string, string>()

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'subagentes',
      description: 'Muestra en directo lo que escriben los subagentes externos',
    })

    $.clock.every(1500, async () => {
      let indice: { lote: number; tareas: Fila[] }
      try {
        indice = JSON.parse(await $.fs.read(INDICE))
      } catch {
        return // todavía no hay ningún lote lanzado
      }
      const ahora = await $.clock.now()

      const nuevas: Tarea[] = []
      for (const fila of indice.tareas) {
        let lineas: string[] = []
        try {
          const { size } = await $.fs.stat(fila.log)
          const desde = Math.max(0, size - BYTES_COLA)
          lineas = limpiar(await $.fs.read(fila.log, { offset: desde, length: size - desde }))
          // Cortar por bytes puede dejar a medias la primera línea.
          if (desde > 0) lineas = lineas.slice(1)
        } catch {
          lineas = ['(esperando salida…)']
        }
        const fin = fila.fin_ms ?? ahora
        nuevas.push({
          id: fila.id,
          modelo: fila.modelo,
          cli: fila.cli,
          estado: fila.estado,
          segundos: Math.max(0, Math.round((fin - fila.inicio_ms) / 1000)),
          lineas: lineas.slice(-LINEAS_GUARDADAS),
        })
      }

      const firma = JSON.stringify(nuevas)
      if (firma !== ultimo) {
        ultimo = firma
        await update($, tareas, () => nuevas)
      }

      for (const t of nuevas) {
        const antes = estados.get(t.id)
        if (antes === 'EN_CURSO' && t.estado !== 'EN_CURSO') {
          $.ui.toast(`Subagente ${t.id} (${t.modelo}): ${t.estado}`)
        }
        estados.set(t.id, t.estado)
      }
      const vivos = nuevas.filter(t => t.estado === 'EN_CURSO').length
      $.ui.status(
        vivos > 0 ? `Subagentes: ${vivos} en curso de ${nuevas.length}` : undefined,
      )

      // Un lote nuevo abre el panel solo, una vez.
      if (indice.lote !== lote) {
        lote = indice.lote
        if (vivos > 0) void $.ui.open({ id: PANE, title: 'Subagentes' })
      }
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

    if (lista.length === 0) {
      return (
        <Text dimColor>
          Aún no hay subagentes. Aparecen aquí cuando lanzar.py lance un lote.
        </Text>
      )
    }

    // Reducido a un widget: solo una línea por subagente.
    if (e.props.placement === 'widget') {
      return (
        <Box flexDirection="column">
          {lista.map(t => (
            <Text color={color(t.estado)}>
              {icono(t.estado)} {t.id} {tiempo(t.segundos)}
            </Text>
          ))}
        </Box>
      )
    }

    const sitio = Math.max(4, (e.viewport?.rows ?? 30) - 6)
    const visibles = lista.filter(t => elegido === '' || t.id === elegido)
    const porTarea = elegido === '' ? Math.max(3, Math.floor(sitio / visibles.length) - 2) : sitio

    return (
      <Box flexDirection="column" gap="sm">
        <Box gap="sm">
          <Button key="todos" label="Todos" onPress={() => update($, foco, () => '')} />
          {lista.map(t => (
            <Button
              key={t.id}
              label={`${icono(t.estado)} ${t.id}`}
              onPress={() => update($, foco, () => t.id)}
            />
          ))}
        </Box>
        {visibles.map(t => (
          <Box flexDirection="column">
            <Text bold color={color(t.estado)}>
              {icono(t.estado)} {t.id} · {t.modelo} ({t.cli}) · {t.estado} · {tiempo(t.segundos)}
            </Text>
            {t.lineas.slice(-porTarea).map(linea => (
              <Text dimColor wrap="truncate-end">
                {linea}
              </Text>
            ))}
          </Box>
        ))}
      </Box>
    )
  })
}
