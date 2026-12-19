// Convierte el log de un subagente en eventos de conversación.
// Entiende JSONL de `hermes chat --format stream-json` y de `opencode run --format json`
// (este último según su documentación pública, sin probar aquí) y, si no es JSON, el texto
// que imprime el CLI normal.

import type { Evento } from '../types'

export type Parseado = {
  eventos: Evento[]
  /** Tokens reales si el CLI los informó; 0 si no. */
  entrada: number
  salida: number
  imagenes: string[]
}

const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007]*\u0007/g
const ES_COMANDO = /^\s*(┊|\$ |\| |→ |⚙)/
const ES_PENSAMIENTO = /^\s*(💭|🧠|Reasoning|Thinking|<think)/i
const IMAGEN = /[\w@%+=:,.\\/~ -]+\.(?:png|jpe?g|gif|webp|bmp)\b/gi
const MAX_SALIDA = 4000

function recortar(s: string): string {
  return s.length > MAX_SALIDA ? s.slice(0, MAX_SALIDA) + '\n…' : s
}

const VIEJO = ['old_string', 'oldString', 'old_text', 'oldText', 'old']
const NUEVO = ['new_string', 'newString', 'new_text', 'newText', 'new']
const MAX_DIFF = 200

function primero(o: Record<string, unknown>, claves: string[]): string | undefined {
  for (const k of claves) if (typeof o[k] === 'string') return o[k] as string
  return undefined
}

/** Líneas "+ / - / espacio" a partir de la entrada de un patch: texto viejo y nuevo, o un diff unificado. */
function diffDe(entrada: unknown): string[] | undefined {
  if (!entrada || typeof entrada !== 'object') return undefined
  const o = entrada as Record<string, unknown>
  const viejo = primero(o, VIEJO)
  const nuevo = primero(o, NUEVO)
  if (viejo !== undefined || nuevo !== undefined) {
    const l = [
      ...(viejo ? viejo.split('\n').map(x => '-' + x) : []),
      ...(nuevo ? nuevo.split('\n').map(x => '+' + x) : []),
    ]
    return l.slice(0, MAX_DIFF)
  }
  const u = primero(o, ['diff', 'patch', 'content_diff'])
  if (u) return u.split('\n').filter(x => /^[+\- @]/.test(x)).slice(0, MAX_DIFF)
  return undefined
}

// Un resumen de una línea de los argumentos de una herramienta.
function argumentos(entrada: unknown): string {
  if (entrada === null || entrada === undefined) return ''
  if (typeof entrada === 'string') return entrada
  if (typeof entrada === 'object') {
    const o = entrada as Record<string, unknown>
    for (const k of ['command', 'cmd', 'path', 'file_path', 'filePath', 'image_url', 'image', 'file', 'url', 'query', 'pattern']) {
      const v = o[k]
      if (typeof v === 'string' && v !== '') return v
    }
    const j = JSON.stringify(entrada)
    return j.length > 160 ? j.slice(0, 160) + '…' : j
  }
  return String(entrada)
}

function texto(v: unknown): string {
  if (typeof v === 'string') return v
  if (v === null || v === undefined) return ''
  return JSON.stringify(v)
}

const EMOJI = /^[\p{Extended_Pictographic}\uFE0F\u200D\s]+/u
const NOMBRES: Record<string, string> = {
  bash: 'Bash', terminal: 'Bash', shell: 'Bash', sh: 'Bash', run: 'Bash', exec: 'Bash',
  read: 'Read', view: 'Read', cat: 'Read',
  write: 'Write', create: 'Write', write_file: 'Write', read_file: 'Read', search_files: 'Search', patch_file: 'Update',
  patch: 'Update', edit: 'Update', multiedit: 'Update', apply: 'Update',
  grep: 'Search', glob: 'Search', find: 'Search', search: 'Search',
}

/** Nombre canónico, como lo pinta Claude Code: Bash, Read, Write, Update, Search. */
export function nombreNativo(n: string): string {
  return NOMBRES[n.toLowerCase()] ?? (n.charAt(0).toUpperCase() + n.slice(1))
}

/** Argumentos sin emojis del CLI ni el "$ " de las órdenes. */
export function limpiarArgs(a: string): string {
  return a.replace(EMOJI, '').replace(/^\$ /, '')
}

// Nombre de la herramienta en una línea de texto: "┊ 💻 $ ls" → bash, "┊ 📖 read x" → read.
function nombreDeLinea(l: string): string {
  const s = l.trim().replace(/^(┊|\||→|⚙)\s*/, '').replace(EMOJI, '')
  if (s.startsWith('$ ') || s === '$') return 'bash'
  return s.split(/\s+/)[0]?.replace(/[^\p{L}\p{N}_-]/gu, '') || 'acción'
}

/** Intérprete incremental: se le dan trozos del log (siempre líneas completas) y solo trabaja con lo nuevo. */
export function crearParser() {
  const eventos: Evento[] = []
  const pendientes = new Map<string, Extract<Evento, { k: 'tool' }>>()
  const abiertas: Extract<Evento, { k: 'tool' }>[] = [] // herramientas sin resultado todavía, las más antiguas primero
  let entrada = 0
  let salida = 0
  let pasosEntrada = 0
  let pasosSalida = 0
  const imagenes = new Set<string>()

  const abrirTexto = (clase: 'texto' | 'razon', delta: string) => {
    const ultimo = eventos[eventos.length - 1]
    if (ultimo && ultimo.k === clase) ultimo.t += delta
    else eventos.push({ k: clase, t: delta })
  }
  const abrirTool = (id: string, n: string, a: string, entrada?: unknown) => {
    const ev: Extract<Evento, { k: 'tool' }> = { k: 'tool', id, n: nombreNativo(n), a: limpiarArgs(a), o: '', e: false, ms: 0, fin: false }
    const d = diffDe(entrada)
    if (d) ev.d = d
    eventos.push(ev)
    if (id !== '') pendientes.set(id, ev)
    abiertas.push(ev)
  }
  const cerrarTool = (id: string, n: string, salida: string, error: boolean, ms: number) => {
    // Primero por id; si el CLI no lo repite igual, la herramienta abierta más antigua con ese mismo nombre
    // (el nombre se compara ya normalizado: tool_use dice "write_file" y se pinta "Write_file").
    let ev = id !== '' ? pendientes.get(id) : undefined
    if (!ev || ev.fin) {
      const nat = nombreNativo(n)
      ev = abiertas.find(x => x.n === nat) ?? (n === '' ? abiertas[0] : undefined)
    }
    if (!ev) {
      abrirTool(id, n, '…') // el comando quedó fuera de la ventana del log
      ev = eventos[eventos.length - 1] as Extract<Evento, { k: 'tool' }>
    }
    // Hermes entrega la herramienta de terminal como {"output": "...", "exit_code": n}: se muestra la salida, no el JSON.
    if (salida.startsWith('{')) {
      try {
        const j = JSON.parse(salida) as Record<string, unknown>
        // read_file → {"content": "1|…\n2|…"}, terminal → {"output": …}: se muestra el texto, no el JSON con \n escapados.
        const campo = ['output', 'content', 'stdout', 'text'].find(k => typeof j[k] === 'string')
        if (campo) {
          const code = Number(j.exit_code)
          salida = (j[campo] as string) + (Number.isFinite(code) && code !== 0 ? `\n(código de salida ${code})` : '')
          if (Number.isFinite(code) && code !== 0) error = true
        }
      } catch {
        // no era JSON: se deja tal cual
      }
    }
    ev.o = recortar(salida)
    ev.e = error
    ev.ms = ms
    ev.fin = true
    const pos = abiertas.indexOf(ev)
    if (pos >= 0) abiertas.splice(pos, 1)
    for (const m of ev.o.match(IMAGEN) ?? []) imagenes.add(m.trim())
  }

  const alimentar = (log: string) => {
  for (const cruda of log.replace(ANSI, '').split('\n')) {
    const linea = cruda.replace(/\r/g, '').trimEnd()
    if (linea === '') continue

    if (linea.startsWith('{')) {
      let j: Record<string, any> | undefined
      try {
        j = JSON.parse(linea)
      } catch {
        j = undefined
      }
      if (j && typeof j.type === 'string') {
        const p = (j.part ?? {}) as Record<string, any>
        switch (j.type) {
          // ---- Hermes
          case 'text':
            abrirTexto('texto', texto(j.text ?? p.text))
            break
          case 'tool_use':
            if (j.name !== undefined) abrirTool(texto(j.tool_call_id ?? j.id ?? j.call_id), texto(j.name), argumentos(j.input), j.input)
            else abrirTool(texto(p.callID), texto(p.tool), argumentos(p.state?.input), p.state?.input) // OpenCode
            break
          case 'tool_result':
            cerrarTool(texto(j.tool_call_id ?? j.id ?? j.call_id), texto(j.name ?? j.tool), texto(j.output), Boolean(j.is_error), Number(j.duration_ms) || 0)
            break
          case 'result': {
            const t = j.tokens
            if (t && typeof t === 'object') {
              entrada = Number(t.input) || 0
              salida = Number(t.output) || 0
              if (entrada === 0 && salida === 0) salida = Number(t.total) || 0
            }
            break
          }
          // ---- OpenCode
          case 'reasoning':
            abrirTexto('razon', texto(p.text ?? j.text))
            break
          case 'tool': {
            const est = (p.state ?? {}) as Record<string, any>
            const id = texto(p.callID)
            if (!pendientes.has(id)) abrirTool(id, texto(p.tool), argumentos(est.input), est.input)
            if (est.status === 'completed' || est.status === 'error') {
              const ms = est.time?.end && est.time?.start ? Number(est.time.end) - Number(est.time.start) : 0
              cerrarTool(id, texto(p.tool), texto(est.output ?? est.error), est.status === 'error', ms)
            }
            break
          }
          case 'step_finish': {
            const t = p.tokens
            if (t && typeof t === 'object') {
              pasosEntrada += Number(t.input) || 0
              pasosSalida += (Number(t.output) || 0) + (Number(t.reasoning) || 0)
            }
            break
          }
          default:
            break // system/init y demás: no son conversación
        }
        continue
      }
    }

    // ---- texto plano (CLI sin formato JSON)
    if (ES_COMANDO.test(linea)) {
      const nombre = nombreDeLinea(linea)
      const resto = linea.replace(/^\s*(┊|\||→|⚙)\s*/, '').replace(EMOJI, '')
      const a = nombre === 'bash' ? resto.replace(/^\$ ?/, '') : resto.replace(/^\S+\s*/, '')
      // Sin JSON no hay salida: sc marca que no se capturó, no que estuviera vacía.
      const ev: Extract<Evento, { k: 'tool' }> = { k: 'tool', id: '', n: nombreNativo(nombre), a, o: '', e: false, ms: 0, fin: true, sc: true }
      eventos.push(ev)
    } else if (ES_PENSAMIENTO.test(linea)) {
      abrirTexto('razon', linea.replace(ES_PENSAMIENTO, '').trim() + '\n')
    } else {
      abrirTexto('texto', linea + '\n')
    }
  }

  }

  // Los eventos se copian: los de abajo siguen cambiando cuando llega el resultado de una herramienta.
  const resultado = (): Parseado => ({
    eventos: eventos.map(e => ({ ...e })),
    entrada: entrada || pasosEntrada,
    salida: salida || pasosSalida,
    imagenes: [...imagenes],
  })

  return { alimentar, resultado }
}

export function parsear(log: string): Parseado {
  const p = crearParser()
  p.alimentar(log)
  return p.resultado()
}
