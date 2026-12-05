/**
 * L'archivio di ciò che una compattazione toglie dal contesto: i messaggi della testa, numerati `#N`, in
 * file della mod sotto `<config>/vcc-compact/<sessione>/`. La storia di prima di una compattazione non si
 * legge con le API delle mod (`$.session.messages` parte dall'ultima compattazione) e il formato del
 * transcript non è documentato: la mod tiene quindi la sua copia, in un formato suo.
 *
 * Un file per segmento, `<primo>-<ultimo>.jsonl` con i numeri su 8 cifre: l'elenco della cartella dice da
 * solo dove riparte la numerazione e quale file porta un dato `#N`, senza un indice da tenere allineato.
 * `$.fs.write` scrive al massimo 4 MiB e non accoda: una testa più grande si divide in più segmenti.
 *
 * `store` scrive, `load` rilegge: lo usa il tool `vcc_recall` (`recall.ts`). `sweep` toglie gli archivi
 * delle sessioni ferme da troppo tempo, come il motore fa coi loro transcript.
 */
import type { SessionMessage } from 'claude-code'
import { isSummary } from './cut'

/** Un messaggio archiviato. Il testo di un risultato tool sta solo sul messaggio che lo porta, non sulla chiamata. */
export type Entry = {
  n: number
  role: 'user' | 'assistant'
  text: string
  toolUses?: { tool_use_id: string; tool: string; input: unknown }[]
  toolResults?: { tool_use_id: string; text: string; isError?: true }[]
  /** Un campo è stato accorciato per stare nel segmento. */
  truncated?: true
}

/** Un file dell'archivio: il nome dice i numeri che porta, il testo è una riga JSON per messaggio. */
export type Segment = { name: string; from: number; to: number; text: string }

/** Il tool che legge l'archivio (`recall.ts`): il nome con cui la mod lo registra, e quello con cui il modello lo chiama. */
export const RECALL_NAME = 'vcc_recall'
export const RECALL_TOOL = `mcp__vcc-compact__${RECALL_NAME}` as const

/** La misura massima di un segmento in byte, sotto i 4 MiB che `$.fs.write` accetta. */
export const MAX_SEGMENT_BYTES = 3 * 1024 * 1024

/** Il file che una sessione riscrive quando si apre: dice che il suo archivio serve ancora. */
export const OPENED = 'last-opened'
/** Per quanti giorni resta un archivio che nessuno tocca, quando le impostazioni non lo dicono. */
export const KEEP_DAYS = 30
const DAY_MS = 24 * 60 * 60 * 1000

const NAME = /^(\d{8})-(\d{8})\.jsonl$/
const pad = (n: number) => String(n).padStart(8, '0')
const encoder = new TextEncoder()
const bytes = (s: string) => encoder.encode(s).length

/** I segmenti di una cartella dai nomi dei suoi file, in ordine di numero. */
export function segments(names: readonly string[]): Omit<Segment, 'text'>[] {
  return names
    .flatMap(name => {
      const m = NAME.exec(name)
      return m ? [{ name, from: Number(m[1]), to: Number(m[2]) }] : []
    })
    .sort((a, b) => a.from - b.from)
}

/** L'ultimo numero già archiviato, dai nomi dei file della cartella; 0 se non ce ne sono. */
export function lastNumber(names: readonly string[]): number {
  return segments(names).reduce((max, s) => Math.max(max, s.to), 0)
}

/**
 * I messaggi come voci dell'archivio, numerati da `first`. Un riassunto di prima non entra: ripete ciò che
 * l'archivio ha già.
 */
export function number(messages: readonly SessionMessage[], first: number): Entry[] {
  let n = first
  return messages.flatMap((m): Entry[] => {
    if (isSummary(m)) return []
    return [{
      n: n++,
      role: m.role,
      text: m.text,
      ...(m.toolUses.length ? { toolUses: m.toolUses.map(u => ({ tool_use_id: u.tool_use_id, tool: u.tool, input: u.input })) } : {}),
      ...(m.toolResults?.length ? { toolResults: m.toolResults.map(r => ({ tool_use_id: r.tool_use_id, text: r.text, ...(r.isError ? { isError: true as const } : {}) })) } : {}),
    }]
  })
}

/** La riga di una voce, che sta in `max` byte: se serve, dimezza il campo più lungo finché ci sta. */
function line(entry: Entry, max: number): string {
  let out = JSON.stringify(entry)
  if (bytes(out) <= max) return out
  const e: Entry = { ...entry, truncated: true, toolUses: entry.toolUses?.map(u => ({ ...u, input: JSON.stringify(u.input) })), toolResults: entry.toolResults?.map(r => ({ ...r })) }
  for (;;) {
    out = JSON.stringify(e)
    if (bytes(out) <= max) return out
    // i campi di testo della voce, ognuno col modo di riscriverlo
    const fields: { text: string; set: (s: string) => void }[] = [
      { text: e.text, set: s => (e.text = s) },
      ...(e.toolUses ?? []).map(u => ({ text: u.input as string, set: (s: string) => (u.input = s) })),
      ...(e.toolResults ?? []).map(r => ({ text: r.text, set: (s: string) => (r.text = s) })),
    ]
    const longest = fields.reduce((a, b) => (b.text.length > a.text.length ? b : a))
    if (!longest.text) return out
    longest.set(longest.text.slice(0, Math.floor(longest.text.length / 2)))
  }
}

/** Le voci divise in segmenti che stanno ciascuno in `max` byte. */
export function pack(entries: readonly Entry[], max = MAX_SEGMENT_BYTES): Segment[] {
  const out: Segment[] = []
  let lines: string[] = []
  let size = 0
  let from = 0
  let to = 0
  const close = () => {
    if (lines.length) out.push({ name: `${pad(from)}-${pad(to)}.jsonl`, from, to, text: `${lines.join('\n')}\n` })
    lines = []
    size = 0
  }
  for (const e of entries) {
    const l = line(e, max - 1)
    const b = bytes(l) + 1
    if (size + b > max) close()
    if (!lines.length) from = e.n
    lines.push(l)
    size += b
    to = e.n
  }
  close()
  return out
}

/** Ciò che l'archivio chiede al disco: i nomi dei file di una cartella (vuoto se non c'è) e la scrittura di un file. */
export type Disk = {
  list: (dir: string) => Promise<string[]>
  write: (path: string, text: string) => Promise<void>
}

/**
 * Archivia `messages` nella cartella `dir`, continuando la numerazione dei segmenti che ci sono già.
 * Risponde coi numeri assegnati, o undefined se non c'era niente da archiviare.
 *
 * `after` è l'ultimo `#N` che il riassunto di prima nomina. In una sessione nata come copia di un'altra
 * (`--fork-session`) la cartella è nuova ma il riassunto porta i numeri dell'origine: ripartire da 1 darebbe
 * lo stesso numero a due messaggi diversi.
 */
export async function store(disk: Disk, dir: string, messages: readonly SessionMessage[], after = 0): Promise<{ from: number; to: number } | undefined> {
  const entries = number(messages, Math.max(lastNumber(await disk.list(dir)), after) + 1)
  if (!entries.length) return undefined
  for (const s of pack(entries)) await disk.write(`${dir}/${s.name}`, s.text)
  return { from: entries[0]!.n, to: entries.at(-1)!.n }
}

/** Ciò che la lettura dell'archivio chiede al disco: i nomi dei file di una cartella e il testo di un file. */
export type Shelf = {
  list: Disk['list']
  read: (path: string) => Promise<string>
}

/** Un pezzo dell'archivio: le voci lette, e il primo e l'ultimo numero che l'archivio porta (0 se è vuoto). */
export type Archive = { entries: Entry[]; first: number; last: number }

/**
 * Le voci archiviate in `dir` coi numeri da `from` a `to`. Legge i soli segmenti che ne portano: il nome
 * di un file dice i suoi numeri. Una riga che non si legge (una scrittura interrotta) è saltata.
 */
export async function load(shelf: Shelf, dir: string, from = 1, to = Infinity): Promise<Archive> {
  const all = segments(await shelf.list(dir))
  const entries: Entry[] = []
  for (const s of all) {
    if (s.to < from || s.from > to) continue
    for (const line of (await shelf.read(`${dir}/${s.name}`)).split('\n')) {
      if (!line) continue
      try {
        const e = JSON.parse(line) as Entry
        if (e.n >= from && e.n <= to) entries.push(e)
      } catch {}
    }
  }
  return { entries, first: all[0]?.from ?? 0, last: all.at(-1)?.to ?? 0 }
}

/** Ciò che la pulizia chiede al disco: le voci di una cartella coi loro tempi, e la rimozione di un file o di una cartella vuota. */
export type Sweeper = {
  entries: (dir: string) => Promise<{ name: string; kind: 'file' | 'dir' | 'other'; mtimeMs: number }[]>
  remove: (path: string) => Promise<void>
}

/** I giorni da tenere un archivio fermo, dall'impostazione `cleanupPeriodDays` del motore: quanto i transcript. */
export function keepDays(setting: unknown): number {
  return typeof setting === 'number' && Number.isFinite(setting) && setting >= 1 ? setting : KEEP_DAYS
}

/**
 * Toglie da `root` gli archivi delle sessioni ferme da più di `days` giorni: l'ultima scrittura in una
 * cartella è una compattazione o l'apertura della sessione (`OPENED`). Passato quel tempo il motore ha tolto
 * anche il transcript, e la sessione non si riprende più. Una cartella che porta altro oltre ai file
 * dell'archivio non è della mod, e resta. Risponde coi nomi delle sessioni tolte.
 */
export async function sweep(disk: Sweeper, root: string, now: number, days: number): Promise<string[]> {
  const removed: string[] = []
  for (const session of await disk.entries(root)) {
    if (session.kind !== 'dir') continue
    const dir = `${root}/${session.name}`
    const files = await disk.entries(dir)
    if (!files.length || !files.every(f => f.kind === 'file' && (NAME.test(f.name) || f.name === OPENED))) continue
    if (now - Math.max(...files.map(f => f.mtimeMs)) <= days * DAY_MS) continue
    for (const f of files) await disk.remove(`${dir}/${f.name}`)
    await disk.remove(dir)
    removed.push(session.name)
  }
  return removed
}
