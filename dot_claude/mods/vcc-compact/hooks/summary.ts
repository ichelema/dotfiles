/**
 * Ciò che il riassunto porta senza chiedere a un modello: i file toccati, i commit, i messaggi della
 * persona (anche i comandi slash, le scelte alle domande del modello e le risposte brevi, con ciò a cui
 * rispondono) e una trascrizione breve, una riga per evento, coi numeri `#N` dell'archivio. Si estraggono dai
 * messaggi che escono dal contesto (`extract`), si fondono con le sezioni del riassunto di prima (`parse`,
 * `merge`) e finiscono nel testo del riassunto, prima del racconto (`compose`). Fa eccezione l'elenco dei
 * file di regole: non si estrae, lo nomina chi scrive il racconto (`bindingOf` in `handoff.ts`). Solo
 * funzioni pure: le prova `tests/summary.test.ts`.
 *
 * Sezioni, tetti e lettura dei commit vengono da pi-vcc (https://github.com/sting8k/pi-vcc), licenza MIT,
 * Copyright (c) 2026 sting8k. Qui cambia questo:
 * - i percorsi restano interi: tolto il prefisso comune, due compattazioni con prefissi diversi
 *   elencherebbero lo stesso file due volte;
 * - un file sta in una sola categoria, la più forte tra creato, modificato e letto;
 * - una chiamata tool fallita non conta: né il file né il commit;
 * - la trascrizione ha una riga per evento, accorciata a caratteri e non a parole.
 */
import { RECALL_TOOL, type Entry } from './archive'
import { SUMMARY_MARK, typedCommand } from './cut'

/** Una lista col tetto: le voci tenute, dalla più vecchia, e quante ne sono uscite prima di loro. */
export type Capped = { earlier: number; items: string[] }
export type FileKind = 'modified' | 'created' | 'read'
export type Sections = Record<FileKind, Capped> & {
  /** I file di regole da seguire ancora, il più importante per primo: il loro testo torna a ogni compattazione (`compose`). */
  binding: string[]
  /** `hash: oggetto`, o il solo oggetto quando l'uscita di git non dice l'hash. */
  commits: string[]
  userMessages: string[]
  transcript: Capped
}

export const MAX_FILES = 10
export const MAX_COMMITS = 8
/** Tra i messaggi della persona contano anche i comandi slash e le risposte alle domande del modello: in 25 sessioni vere erano più di metà. */
export const MAX_USER_MESSAGES = 25
export const MAX_TRANSCRIPT_LINES = 120
/** La trascrizione ha anche un tetto in caratteri: 120 righe lunghe peserebbero più del riassunto. */
export const MAX_TRANSCRIPT_CHARS = 16_000
export const MAX_TOOLS_PER_STEP = 8
/** Di quanti file di regole torna il testo nel riassunto. */
export const MAX_BINDING_FILES = 3
/** Il tetto dei loro testi insieme: circa 10 000 token veri, ai 2,5 caratteri per token misurati sulla prosa. */
export const MAX_BINDING_CHARS = 24_000
/** Un file di regole e il suo testo di adesso. */
export type BoundFile = { path: string; text: string }
/** In coda alla riga di un file di regole il cui testo non torna: non si legge più, non sta nei tetti. */
const NOT_ATTACHED = ' (not attached: read it again in full before you act on it)'
const USER_MESSAGE_CHARS = 300
/** Quanto resta della domanda a cui la persona risponde, e della scelta che fa. */
const ASKED_CHARS = 160
const CHOICE_CHARS = 120
const TOOL_ARG_CHARS = 240

/** Ciò che separa le sezioni dal racconto: dentro le sezioni non compare mai. */
const SEP = '\n\n---\n\n'
const KINDS = ['modified', 'created', 'read'] as const
const FILE_TITLE = { modified: 'Modified', created: 'Created', read: 'Read' } as const
const WEIGHT = { read: 0, modified: 1, created: 2 } as const

export const empty = (): Sections => ({
  modified: { earlier: 0, items: [] },
  created: { earlier: 0, items: [] },
  read: { earlier: 0, items: [] },
  binding: [],
  commits: [],
  userMessages: [],
  transcript: { earlier: 0, items: [] },
})

// ── testo ──

const isHigh = (c: number) => c >= 0xd800 && c <= 0xdbff
const isLow = (c: number) => c >= 0xdc00 && c <= 0xdfff
export const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim()

/** `text` fino a `max` caratteri, tagliato dove finisce una parola e chiuso da «…». Non spezza una coppia surrogata. */
export function clip(text: string, max: number): string {
  if (text.length <= max) return text
  const space = text.lastIndexOf(' ', max)
  let end = space > max * 0.6 ? space : max
  if (isHigh(text.charCodeAt(end - 1))) end--
  return `${text.slice(0, end).trimEnd()}…`
}

/** Da dove comincia la fine di `text` lunga al più `max` caratteri: all'inizio di una parola, mai dentro una coppia surrogata. */
function tailStart(text: string, max: number): number {
  const from = text.length - max
  const space = text.indexOf(' ', from)
  if (space >= 0 && space < from + max * 0.4) return space + 1
  return isLow(text.charCodeAt(from)) ? from + 1 : from
}

/** L'inizio e la fine di `text`, quando è più lungo di `head + tail` caratteri. */
function headTail(text: string, head: number, tail: number): string {
  if (text.length <= head + tail) return text
  return `${clip(text, head)} ${text.slice(tailStart(text, tail))}`
}

/** La fine di `text`, al più `max` caratteri, aperta da «…». */
const ending = (text: string, max: number) => (text.length <= max ? text : `…${text.slice(tailStart(text, max))}`)

const WRAPPERS = /<(system-reminder|ide_opened_file|ide_selection|command-message|context-window-usage)[^>]*>[\s\S]*?<\/\1>/g

/**
 * Le parole della persona in un messaggio user, senza gli involucri che il motore ci aggiunge; '' quando
 * non ce ne sono: le righe di un comando locale (`<command-name>…`), un'uscita, un'interruzione. Un comando
 * slash che va al modello è un suo messaggio: resta com'è scritto a mano (`/nome argomenti`), senza le
 * istruzioni che porta.
 */
function ownWords(e: Entry): string {
  if (e.role !== 'user') return ''
  const command = typedCommand(e.text)
  if (command !== undefined) return command
  const t = e.text.replace(WRAPPERS, '').trim()
  return t.startsWith('<') || t.startsWith('[Request interrupted') ? '' : t
}

// ── risposte ──

/** Il tool con cui il modello fa alla persona una domanda a scelta: la risposta è nel suo risultato. */
const ASK_TOOL = 'AskUserQuestion'

/** Le domande a scelta di `entries`, per id della chiamata. */
function questionsOf(entries: readonly Entry[]): Map<string, unknown> {
  const asked = new Map<string, unknown>()
  for (const e of entries) for (const u of e.toolUses ?? []) if (u.tool === ASK_TOOL) asked.set(u.tool_use_id, u.input)
  return asked
}

/**
 * Le scelte con cui un risultato risponde alle domande di una chiamata, una riga per domanda. Il motore
 * scrive `"domanda"="risposta"` per ognuna (visto su Claude Code 2.1.337); un risultato scritto in un altro
 * modo resta com'è, accorciato.
 */
function choices(input: unknown, result: string): string[] {
  const questions = record(input).questions
  const lines = (Array.isArray(questions) ? questions : []).flatMap(q => {
    const question: unknown = record(q).question
    if (typeof question !== 'string') return []
    const at = result.indexOf(`"${question}"="`)
    const from = at + question.length + 4
    const to = at < 0 ? -1 : result.indexOf('"', from)
    return to < 0 ? [] : [`chose «${clip(oneLine(result.slice(from, to)), CHOICE_CHARS)}» when asked «${ending(oneLine(question), ASKED_CHARS)}»`]
  })
  return lines.length ? lines : [`answered: ${clip(oneLine(result), USER_MESSAGE_CHARS)}`]
}

/** Le scelte con cui un messaggio user risponde alle domande `asked` del modello; una domanda rifiutata non ne ha. */
function chosen(e: Entry, asked: ReadonlyMap<string, unknown>): string[] {
  return (e.toolResults ?? []).flatMap(r => (asked.has(r.tool_use_id) && !r.isError ? choices(asked.get(r.tool_use_id), r.text) : []))
}

/** Ciò a cui risponde una risposta breve («si», «procedi»): l'ultima domanda della risposta del modello che la precede, o la sua fine. */
function askedBy(reply: string): string {
  const t = oneLine(reply)
  const end = t.lastIndexOf('?')
  if (end < 0) return ending(t, ASKED_CHARS)
  const start = Math.max(t.lastIndexOf('. ', end), t.lastIndexOf('? ', end - 1), t.lastIndexOf('! ', end))
  return ending(t.slice(start < 0 ? 0 : start + 2, end + 1), ASKED_CHARS)
}

// ── file ──

/** Segna `path` come toccato adesso: va in fondo, nella categoria più forte tra quella che aveva e `kind`. */
function touch(where: Map<string, FileKind>, path: string, kind: FileKind): void {
  const old = where.get(path)
  where.delete(path)
  where.set(path, old !== undefined && WEIGHT[old] > WEIGHT[kind] ? old : kind)
}

/** Cosa fa a un file una chiamata tool; `result` è il testo del suo risultato. */
function fileKind(tool: string, result: string | undefined): FileKind | undefined {
  const name = tool.toLowerCase()
  if (name === 'read') return 'read'
  // Write dice nel risultato se il file c'era già; se il testo cambia, il file risulta modificato
  if (name === 'write') return /^File created/.test(result ?? '') ? 'created' : 'modified'
  return name === 'edit' || name === 'multiedit' || name === 'notebookedit' ? 'modified' : undefined
}

const record = (input: unknown) => (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>

// ── commit ──

type Commit = { hash?: string; subject: string }

const GIT_COMMIT = String.raw`git(?:\s+-[Cc]\s+\S+)*\s+commit`
const HEREDOC_NAME = String.raw`<<-?\s*(?:'([^']+)'|"([^"]+)"|([A-Za-z_]\w*))`
const COMMIT_START = new RegExp(String.raw`\b${GIT_COMMIT}\b`, 'g')
/** `-m "…"`, `-m '…'`, `-am "…"`. */
const MESSAGE_ARG = new RegExp(GIT_COMMIT + String.raw`[^\n]*?\s-[A-Za-z]*m\s+(?:"((?:[^"\\]|\\.)*)"|\$?'((?:[^'\\]|\\.)*)')`)
/** `-m "$(cat <<'EOF'` e a capo: l'oggetto è la prima riga del corpo. */
const MESSAGE_CAT = new RegExp(`^${GIT_COMMIT}` + String.raw`[^\n"'&;|]*?\s-[A-Za-z]*m\s+"\$\(cat\s+` + HEREDOC_NAME + String.raw`\r?\n`)
/** `-F - <<'EOF'` e a capo. Un file dopo `-F` non si legge dalla conversazione. */
const MESSAGE_STDIN = new RegExp(GIT_COMMIT + String.raw`[^\n]*?(?:\s-[A-Za-z]*F|\s--file)(?:\s+|=)-(?=\s)[^\n]*?` + HEREDOC_NAME + String.raw`[^\n]*\r?\n`)
/** `[ramo hash] oggetto` (git commit) o `hash [(ref)] oggetto` (git log --oneline). */
const HASH_LINE = /(?:\[\S+\s+([0-9a-f]{7,12})\]|^\s*([0-9a-f]{7,12})(?:\s+\([^)]*\))?)\s+(.*)/
const COMMIT_HASH = /^[0-9a-f]{7,12}: /

const unquote = (s: string) => s.replace(/\\(["'])/g, '$1').trim()

function firstBodyLine(rest: string, delimiter: string): string {
  for (const line of rest.split('\n')) {
    const t = line.trim()
    if (t === delimiter) break
    if (t) return unquote(t)
  }
  return ''
}

/** I `git commit` di un comando. Un secondo comincia solo a un confine di comando: «git commit» scritto in un messaggio non lo divide. */
function commitSegments(command: string): string[] {
  const starts: number[] = []
  for (const m of command.matchAll(COMMIT_START)) {
    if (!starts.length || /(?:^|[;&|(\n])\s*$/.test(command.slice(0, m.index))) starts.push(m.index)
  }
  return starts.map((at, k) => command.slice(at, starts[k + 1]))
}

/** L'oggetto del `git commit` di `segment`, o '' quando non si legge. */
function subjectOf(segment: string): string {
  const m = MESSAGE_ARG.exec(segment)
  if (!m) {
    const h = MESSAGE_STDIN.exec(segment)
    return h ? firstBodyLine(segment.slice(h.index + h[0].length), h[1] ?? h[2] ?? h[3] ?? '') : ''
  }
  const text = m[1] ?? m[2] ?? ''
  if (!/^\$\(cat\s+<</.test(text)) return unquote(text).split('\n')[0]!.trim()
  const rest = segment.slice(m.index)
  const h = MESSAGE_CAT.exec(rest)
  return h ? firstBodyLine(rest.slice(h[0].length), h[1] ?? h[2] ?? h[3] ?? '') : ''
}

/**
 * L'hash di un commit dall'uscita del comando: la riga che ne porta l'oggetto. Per un commit solo vale
 * anche `[ramo hash]` o l'intervallo `a..b` di un push; con più commit un'uscita non si divide con certezza.
 */
function hashOf(result: string, subject: string, alone: boolean): string | undefined {
  for (const line of result.split('\n')) {
    const m = HASH_LINE.exec(line)
    if (m && m[3]!.trim() === subject) return m[1] ?? m[2]
  }
  if (!alone) return undefined
  return /\[\S+\s+([0-9a-f]{7,12})\]/.exec(result)?.[1] ?? /\b[0-9a-f]{7,12}\.\.([0-9a-f]{7,12})\b/.exec(result)?.[1]
}

function addCommits(commits: Commit[], command: string, result: string): void {
  const segments = commitSegments(command)
  for (const segment of segments) {
    const subject = subjectOf(segment)
    if (!subject) continue
    const hash = hashOf(result, subject, segments.length === 1)
    // lo stesso oggetto visto senza hash (`-q` non lo stampa) e con l'hash è un commit solo
    const same = commits.find(c => c.subject === subject && (!c.hash || !hash || c.hash === hash))
    if (!same) commits.push({ ...(hash ? { hash } : {}), subject })
    else if (hash) same.hash = hash
  }
}

/** Una riga per commit, nell'ordine in cui compaiono: la riga con l'hash prende il posto di quella senza. */
function dedupCommits(lines: readonly string[]): string[] {
  const bare = (l: string) => l.replace(COMMIT_HASH, '')
  const out: string[] = []
  for (const line of lines) {
    if (out.includes(line)) continue
    if (COMMIT_HASH.test(line)) {
      const hashless = out.indexOf(bare(line))
      if (hashless >= 0) out[hashless] = line
      else out.push(line)
    } else if (!out.some(o => bare(o) === line)) out.push(line)
  }
  return out
}

// ── trascrizione ──

/** I tool che nella trascrizione non dicono niente: liste di cose da fare, ricerca di tool; e la domanda a scelta, che sta nella riga della sua risposta. */
const NOISE_TOOLS = new Set(['TodoWrite', 'TodoRead', 'ToolSearch', 'TaskCreate', 'TaskUpdate', 'TaskList', 'TaskGet', ASK_TOOL])
/** L'argomento che racconta una chiamata tool: il primo di questi che c'è. */
const ARG_KEYS = ['file_path', 'notebook_path', 'pattern', 'query', 'url', 'skill', 'description', 'subject', 'path', 'prompt']
const HEREDOC_OPEN = /(?<![\w)])<<-?\s*["']?([A-Za-z_]\w*)["']?/
const TRIVIAL_LINE = /^(?:set\s+[-+]|cd\s+\S+$|export\s+\w+=|(?:source|\.)\s+\S+|pwd$|true$|:$|#)/
const PIPE_TAIL = /\s*\|\s*(?:head|tail|sort|wc|column|tr|cut|awk|uniq|python3|node|bun)(?:\s[^|]*)?$/

/** Un comando bash su una riga: senza i corpi degli heredoc, le righe di contorno, `cd x &&` e le pipe che solo formattano. */
function compressBash(raw: string): string {
  const all = raw.split('\n')
  const kept: string[] = []
  for (let i = 0; i < all.length; i++) {
    kept.push(all[i]!)
    const end = HEREDOC_OPEN.exec(all[i]!)?.[1]
    // senza il suo terminatore più sotto, `<<` non apre un heredoc: le righe dopo restano
    const close = end === undefined ? -1 : all.findIndex((l, j) => j > i && l.trim() === end)
    if (close > i) i = close
  }
  const lines = kept.map(l => l.trim()).filter(Boolean)
  const tidy = (line: string) => {
    let c = line.replace(/^cd\s+\S+\s*&&\s*/, '')
    for (let k = 0; k < 3; k++) c = c.replace(PIPE_TAIL, '')
    return c.trim()
  }
  const meaningful = lines.filter(l => !TRIVIAL_LINE.test(l)).map(tidy).filter(Boolean)
  return (meaningful.length ? meaningful : lines.slice(0, 1)).join('; ')
}

/** Una chiamata tool su una riga: `* Tool "argomento"`, con l'argomento che la racconta. */
export function toolLine(tool: string, input: unknown): string {
  const args = record(input)
  const arg = tool === 'Bash' && typeof args.command === 'string'
    ? compressBash(args.command)
    : ARG_KEYS.map(k => args[k]).find((v): v is string => typeof v === 'string' && v !== '')
  return arg ? `* ${tool} "${clip(oneLine(arg), TOOL_ARG_CHARS)}"` : `* ${tool}`
}

type Line = { kind: 'user' | 'assistant' | 'tool'; text: string; refs: number[] }

/**
 * Una riga per evento: `[user] …`, `[assistant] …`, `* Tool "argomento"`, ognuna col `(#N)` del messaggio
 * da cui viene. I risultati dei tool non compaiono: stanno nell'archivio. Fa eccezione la risposta a una
 * domanda a scelta (`asked`): è una decisione della persona, e ha la sua riga `[user]`.
 */
function transcript(entries: readonly Entry[], refs: boolean, asked: ReadonlyMap<string, unknown>): string[] {
  const lines: Line[] = []
  entries.forEach((e, i) => {
    if (e.role === 'user') {
      const t = oneLine(ownWords(e))
      for (const said of [...(t ? [clip(t, USER_MESSAGE_CHARS)] : []), ...chosen(e, asked)]) lines.push({ kind: 'user', text: `[user] ${said}`, refs: [e.n] })
      return
    }
    const t = oneLine(e.text)
    if (t) {
      const next = entries[i + 1]
      // la risposta che chiude un turno dice com'è finito: ne resta di più
      const closing = !e.toolUses?.length && (!next || (next.role === 'user' && !next.toolResults?.length))
      lines.push({ kind: 'assistant', text: `[assistant] ${closing ? headTail(t, 300, 300) : headTail(t, 150, 250)}`, refs: [e.n] })
    }
    for (const u of e.toolUses ?? []) {
      if (NOISE_TOOLS.has(u.tool)) continue
      const text = toolLine(u.tool, u.input)
      const last = lines.at(-1)
      // la stessa chiamata ripetuta di fila è una riga sola
      if (last?.kind === 'tool' && last.text === text) last.refs.push(e.n)
      else lines.push({ kind: 'tool', text, refs: [e.n] })
    }
  })
  const show = (l: Line) => `${l.text}${refs ? ` (${[...new Set(l.refs)].map(n => `#${n}`).join(', ')})` : ''}${l.refs.length > 1 ? ` x${l.refs.length}` : ''}`
  const out: string[] = []
  let step: Line[] = []
  // di un passo del modello (da un messaggio della persona al successivo) restano le ultime chiamate tool
  const flush = () => {
    const drop = step.filter(l => l.kind === 'tool').length - MAX_TOOLS_PER_STEP
    let dropped = 0
    for (const l of step) {
      if (l.kind === 'tool' && dropped < drop) {
        if (++dropped === drop) out.push(`* (${drop} earlier tool calls omitted)`)
      } else out.push(show(l))
    }
    step = []
  }
  for (const l of lines) {
    if (l.kind !== 'user') step.push(l)
    else {
      flush()
      out.push(show(l))
    }
  }
  flush()
  return out
}

/** Le ultime righe che stanno nei due tetti, righe e caratteri; `earlier` conta quelle uscite. */
function capTranscript(lines: readonly string[], earlier: number): Capped {
  let from = Math.max(0, lines.length - MAX_TRANSCRIPT_LINES)
  let size = lines.slice(from).reduce((n, l) => n + l.length + 1, 0)
  for (; size > MAX_TRANSCRIPT_CHARS && from < lines.length - 1; from++) size -= lines[from]!.length + 1
  return { earlier: earlier + from, items: lines.slice(from) }
}

/** L'ultimo `#N` che la trascrizione nomina: la numerazione dell'archivio riparte da dopo. 0 se non ne nomina. */
export function lastRef(s: Sections): number {
  let max = 0
  for (const line of s.transcript.items) {
    for (const m of (/\((#\d+(?:, #\d+)*)\)(?: x\d+)?$/.exec(line)?.[1] ?? '').matchAll(/\d+/g)) max = Math.max(max, Number(m[0]))
  }
  return max
}

// ── sezioni ──

/** Le sezioni dei soli `entries`, senza tetti: li mette `merge`. Con `refs` falso la trascrizione non nomina i `#N`. */
export function extract(entries: readonly Entry[], refs = true): Sections {
  const results = new Map<string, { text: string; isError?: true }>()
  for (const e of entries) for (const r of e.toolResults ?? []) results.set(r.tool_use_id, r)
  const where = new Map<string, FileKind>()
  const commits: Commit[] = []
  const asked = questionsOf(entries)
  const s = empty()
  // l'ultima risposta del modello: ciò a cui risponde una risposta breve della persona
  let reply = ''
  for (const e of entries) {
    if (e.role === 'assistant' && e.text.trim()) reply = e.text
    const words = oneLine(ownWords(e))
    if (words.includes(' ') || words.length >= 20 || (words && typedCommand(e.text) !== undefined)) s.userMessages.push(clip(words, USER_MESSAGE_CHARS))
    // una parola sola («si», «procedi») dice qualcosa solo con ciò a cui risponde
    else if (words && reply) s.userMessages.push(`${words} (answering: «${askedBy(reply)}»)`)
    s.userMessages.push(...chosen(e, asked))
    for (const u of e.toolUses ?? []) {
      const r = results.get(u.tool_use_id)
      if (r?.isError) continue
      const args = record(u.input)
      const kind = fileKind(u.tool, r?.text)
      const path = args.file_path ?? args.notebook_path ?? args.path
      if (kind && typeof path === 'string' && path) touch(where, path, kind)
      if (u.tool === 'Bash' && typeof args.command === 'string') addCommits(commits, args.command, r?.text ?? '')
    }
  }
  for (const [path, kind] of where) s[kind].items.push(path)
  s.commits = commits.map(c => (c.hash ? `${c.hash}: ${c.subject}` : c.subject))
  s.transcript.items = transcript(entries, refs, asked)
  return s
}

/** Le sezioni di prima e quelle nuove in una: senza doppioni, le voci più recenti in fondo, dentro i tetti. */
export function merge(before: Sections, fresh: Sections): Sections {
  const out = empty()
  const where = new Map<string, FileKind>()
  for (const s of [before, fresh]) for (const k of KINDS) for (const path of s[k].items) touch(where, path, k)
  for (const k of KINDS) {
    const all = [...where].filter(([, kind]) => kind === k).map(([path]) => path)
    const over = Math.max(0, all.length - MAX_FILES)
    out[k] = { earlier: before[k].earlier + fresh[k].earlier + over, items: all.slice(over) }
  }
  // un file di regole resta finché dura la sessione: quelli nominati adesso vengono prima
  out.binding = [...new Set([...fresh.binding, ...before.binding])]
  out.commits = dedupCommits([...before.commits, ...fresh.commits]).slice(-MAX_COMMITS)
  // un messaggio ripetuto conta come nuovo: va in fondo
  const said = [...before.userMessages, ...fresh.userMessages]
  out.userMessages = said.filter((m, i) => said.lastIndexOf(m) === i).slice(-MAX_USER_MESSAGES)
  out.transcript = capTranscript([...before.transcript.items, ...fresh.transcript.items], before.transcript.earlier + fresh.transcript.earlier)
  return out
}

/**
 * Le sezioni come testo: `[Titolo]` e le sue righe, una riga vuota tra una sezione e l'altra e nessuna dentro.
 * `attached` sono i file di regole il cui testo segue le sezioni: gli altri lo dicono nella loro riga.
 */
export function render(s: Sections, attached: readonly string[] = []): string {
  const files = KINDS.filter(k => s[k].items.length).map(k => `- ${FILE_TITLE[k]}: ${s[k].earlier ? `(+${s[k].earlier} earlier) ` : ''}${s[k].items.join(', ')}`)
  const lines = s.transcript.items.length ? [...(s.transcript.earlier ? [`...(${s.transcript.earlier} earlier lines omitted)`] : []), ...s.transcript.items] : []
  const binding = s.binding.length
    ? ['Files whose rules and instructions still apply. The current text of each follows these sections, unless its line says otherwise.', ...s.binding.map(p => `- ${p}${attached.includes(p) ? '' : NOT_ATTACHED}`)]
    : []
  const sections: [string, string[]][] = [
    ['Files And Changes', files],
    ['Binding Files', binding],
    ['Commits', s.commits.map(c => `- ${c}`)],
    ['User Messages', s.userMessages.map(m => `- ${m}`)],
    ['Transcript', lines],
  ]
  return sections.filter(([, body]) => body.length).map(([title, body]) => `[${title}]\n${body.join('\n')}`).join('\n\n')
}

/**
 * Il testo del riassunto: la riga della mod, le sezioni e il racconto (`narrative`). Il racconto sta in
 * fondo: finisce con ciò che era in corso e con come proseguire, ed è ciò che si legge subito prima dei
 * messaggi rimasti. `archive` è la cartella dove stanno i messaggi che i `#N` nominano; senza, la riga non
 * cita né lei né il tool che li rilegge.
 *
 * `files` sono i file di regole (`s.binding`) di cui torna il testo, tra le sezioni e il racconto: usciti
 * dal contesto, di loro restava ciò che il racconto ne diceva (visto: 5 punti su 25 regole, e «lette per
 * intero»), e il modello li rileggeva solo se gli veniva in mente.
 */
export function compose(narrative: string, s: Sections, archive?: string, files: readonly BoundFile[] = []): string {
  const note = `${SUMMARY_MARK} Summary of the earlier part of this conversation, which is no longer in the context.`
    + (archive ? ` Those messages are archived with their numbers: a (#N) below names the message a line comes from. When you need the exact text of something this summary only mentions, read it back with the tool ${RECALL_TOOL} (query: keywords; range: [from, to]; expand: [N] for the full text). The archive is in ${archive}.` : '')
  const body = render(s, files.map(f => f.path))
  const texts = files.map(f => `[Binding File] ${f.path}\n${f.text.trim()}`)
  return [note, ...(body ? [body, '---'] : []), ...(texts.length ? [...texts, '---'] : []), narrative.trim()].filter(Boolean).join('\n\n')
}

/**
 * Le sezioni di un riassunto scritto da `compose`; vuote per ogni altro testo. Le sezioni stanno tra la
 * riga della mod e il primo separatore: il racconto che segue può contenerne altri, le sezioni no.
 */
export function parse(text: string): Sections {
  const s = empty()
  const t = text.trimStart()
  const from = t.indexOf('\n\n')
  const to = t.indexOf(SEP)
  if (!t.startsWith(SUMMARY_MARK) || from < 0 || to < from + 2) return s
  const items = (lines: string[]) => lines.filter(l => l.startsWith('- ')).map(l => l.slice(2))
  for (const section of t.slice(from + 2, to).split('\n\n')) {
    const [title, ...lines] = section.split('\n')
    if (title === '[Files And Changes]') {
      for (const line of lines) {
        const m = /^- (Modified|Created|Read): (?:\(\+(\d+) earlier\) )?(.*)$/.exec(line)
        if (m) s[m[1]!.toLowerCase() as FileKind] = { earlier: Number(m[2] ?? 0), items: m[3]!.split(', ').filter(Boolean) }
      }
    } else if (title === '[Binding Files]') s.binding = items(lines).map(l => (l.endsWith(NOT_ATTACHED) ? l.slice(0, -NOT_ATTACHED.length) : l))
    else if (title === '[Commits]') s.commits = items(lines)
    else if (title === '[User Messages]') s.userMessages = items(lines)
    else if (title === '[Transcript]') {
      const omitted = /^\.\.\.\((\d+) earlier lines omitted\)$/.exec(lines[0] ?? '')
      s.transcript = { earlier: Number(omitted?.[1] ?? 0), items: lines.filter(l => /^(?:\[user\] |\[assistant\] |\* )/.test(l)) }
    } else break
  }
  return s
}
