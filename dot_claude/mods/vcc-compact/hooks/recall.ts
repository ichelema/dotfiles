/**
 * `vcc_recall`, il tool con cui il modello rilegge ciò che una compattazione ha tolto dal contesto: guarda
 * nell'archivio della mod (`archive.ts`) e ne riporta le voci coi loro `#N`, gli stessi che la trascrizione
 * del riassunto nomina. Un modo per chiamata: parole chiave (`query`), le voci da #a a #b in ordine
 * (`range`), il testo intero di alcune voci (`expand`). La richiesta e la risposta sono funzioni pure, che
 * prova `tests/recall.test.ts`; `recall` ci aggiunge la lettura dell'archivio.
 *
 * I modi, le pagine, l'ordinamento BM25, i frammenti e il tetto a una risposta vengono da pi-vcc
 * (https://github.com/sting8k/pi-vcc), licenza MIT, Copyright (c) 2026 sting8k. Qui cambia questo:
 * - il tetto è 48 KB e non 50: sopra i 50 000 caratteri il motore non consegna il risultato (`MAX_OUTPUT_BYTES`);
 * - il frammento di una ricerca mostra la riga che porta più parole, non la prima che ne porta una;
 * - le parole si cercano come testo, non come espressioni regolari: una espressione scritta dal modello può
 *   bloccare la ricerca, e pi-vcc la ferma con un limite di tempo che così non serve;
 * - un testo intero più lungo del tetto si legge a pagine, non resta tagliato;
 * - si guarda il solo archivio: ciò che è ancora nella conversazione il modello lo ha davanti;
 * - niente rami alternativi della sessione né elenco dei file toccati, che il riassunto porta già.
 */
import { RECALL_NAME, load, type Archive, type Entry, type Shelf } from './archive'
import { clip, oneLine, toolLine } from './summary'

/**
 * Il tetto di una risposta in byte UTF-8: una voce lunga non deve riempire il contesto. Sta sotto i 50 000
 * caratteri oltre i quali il motore non consegna il risultato di un tool: lo salva su file e al modello ne
 * mostra i primi 2 KB (misurato su Claude Code 2.1.336: 50 000 arrivano interi, 50 001 no).
 */
export const MAX_OUTPUT_BYTES = 48 * 1024
export const SEARCH_PAGE = 5
export const RANGE_PAGE = 20
/** Quante voci una ricerca riporta al più, su tutte le pagine. */
export const MAX_HITS = 50
/** Il risultato di un tool mostrato accanto alla sua chiamata, in caratteri: tutto intero sta al suo `#N`. */
export const PAIRED_RESULT_CHARS = 4000
/** Quante voci dopo una chiamata si guardano per trovarne il risultato. */
export const PAIR_REACH = 50
/** Il posto lasciato a intestazione e piè di pagina in una pagina di testo intero. */
const FRAME_BYTES = 1024
const BM25_K = 1.2
const BM25_B = 0.75
/** Con più parole, una voce sotto questa parte del punteggio migliore è rumore. */
const RELATIVE_FLOOR = 0.2
const TOOL_ARGS_CHARS = 2000
const SNIPPET_LINE_CHARS = 300

export const DESCRIPTION = [
  'Read back messages of this conversation that compaction removed from your context. The summary at the start of the conversation names them as (#N).',
  'Use it when you need the exact text of something the summary only mentions (a file\'s content, a command\'s output, what the user wrote), before saying it is no longer available.',
  '',
  'One of these per call:',
  '- query: keyword search, best matches first, 5 per page.',
  '- range: [from, to]: messages #from to #to in order, each one in short, 20 per page.',
  '- expand: [N, ...]: the full text of those messages; a tool call comes with its result.',
  'page: the next page of the same call.',
  '',
  'Only the messages removed by compaction are here: later ones are still in the conversation. One answer holds at most 48 KB: a longer text comes in pages.',
].join('\n')

export const INPUT_SCHEMA = {
  type: 'object',
  properties: {
    query: { type: 'string', description: 'Keywords to look for, like \'redis cache decision\'. Plain words, not a regular expression.' },
    range: { type: 'array', items: { type: 'integer' }, minItems: 2, maxItems: 2, description: '[from, to]: every message from #from to #to, in order.' },
    expand: { type: 'array', items: { type: 'integer' }, description: 'The #N numbers of the messages to read in full.' },
    page: { type: 'integer', minimum: 1, description: 'Page of the results, from 1 (the default).' },
  },
}

// ── richiesta ──

export type Request = (
  | { kind: 'search'; query: string }
  | { kind: 'range'; from: number; to: number }
  | { kind: 'expand'; numbers: number[] }
) & { page: number; /** I parametri dati che questo modo non usa. */ ignored: string[] }

/** Una richiesta che non si legge: ciò che il modello deve correggere. */
export type Unreadable = { kind: 'unreadable'; why: string }

/** 12, "12", "#12" sono 12; ogni altra cosa undefined. */
function toNumber(v: unknown): number | undefined {
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^\s*#?\d+\s*$/.test(v) ? Number(v.replace('#', '')) : NaN
  return Number.isInteger(n) && n >= 1 ? n : undefined
}

/** I numeri di una lista scritta in uno dei modi in cui un modello la scrive: [12, "#15"], 12, "#12, #15". */
function toNumbers(v: unknown, separator: RegExp): number[] | undefined {
  const parts = Array.isArray(v) ? v : typeof v === 'string' ? v.replace(/^\s*\[|\]\s*$/g, '').split(separator).filter(Boolean) : [v]
  const out = parts.map(toNumber)
  return out.length > 0 && out.every(n => n !== undefined) ? (out as number[]) : undefined
}

const isGiven = (v: unknown) => v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && v.length === 0)

/**
 * Ciò che una chiamata chiede. Un modo solo: `expand`, altrimenti `range`, altrimenti `query`. Gli errori
 * dal senso certo si riparano (un numero scritto "#12", un intervallo "10-20" o rovesciato); il resto torna
 * al modello col motivo.
 */
export function request(input: unknown): Request | Unreadable {
  const p = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>
  const unreadable = (why: string): Unreadable => ({ kind: 'unreadable', why })
  const page = isGiven(p.page) ? toNumber(p.page) : 1
  if (page === undefined) return unreadable(`page ${JSON.stringify(p.page)} is not a page number`)
  const given = ['expand', 'range', 'query'].filter(k => (k === 'query' ? typeof p.query === 'string' && p.query.trim() !== '' : isGiven(p[k])))
  const rest = (used: string) => ({ page, ignored: given.filter(k => k !== used) })
  if (given.includes('expand')) {
    const numbers = toNumbers(p.expand, /[\s,]+/)
    return numbers ? { kind: 'expand', numbers: [...new Set(numbers)], ...rest('expand') } : unreadable(`expand ${JSON.stringify(p.expand)} is not a list of #N numbers like [12, 15]`)
  }
  if (given.includes('range')) {
    const pair = toNumbers(p.range, /(?:\s|,|-|\.\.|\bto\b)+/)
    if (!pair || pair.length > 2) return unreadable(`range ${JSON.stringify(p.range)} is not [from, to] with two #N numbers`)
    const [a, b = a] = pair as [number, number?]
    return { kind: 'range', from: Math.min(a, b), to: Math.max(a, b), ...rest('range') }
  }
  if (given.includes('query')) return { kind: 'search', query: (p.query as string).trim(), ...rest('query') }
  return unreadable('nothing was asked')
}

// ── misura ──

/** Quanti caratteri di `text`, da `from`, stanno in `max` byte UTF-8, senza spezzare una coppia surrogata. */
function fit(text: string, from: number, max: number): number {
  let bytes = 0
  let i = from
  while (i < text.length) {
    const c = text.charCodeAt(i)
    const next = text.charCodeAt(i + 1)
    const isPair = c >= 0xd800 && c <= 0xdbff && next >= 0xdc00 && next <= 0xdfff
    const size = c < 0x80 ? 1 : c < 0x800 ? 2 : isPair ? 4 : 3
    if (bytes + size > max) break
    bytes += size
    i += isPair ? 2 : 1
  }
  return i - from
}

/** `text` in pezzi di al più `max` byte UTF-8: tagliati a fine riga dove ce n'è una vicina, mai dentro un carattere. */
export function pages(text: string, max: number): string[] {
  const out: string[] = []
  for (let from = 0; from < text.length;) {
    let length = fit(text, from, max)
    if (from + length < text.length) {
      const line = text.lastIndexOf('\n', from + length - 1)
      if (line >= from + length * 0.8) length = line + 1 - from
    }
    out.push(text.slice(from, from + length))
    from += length
  }
  return out
}

/** `text` se sta nel tetto; altrimenti il suo inizio, e in testa il motivo del taglio. */
export function cap(text: string, max = MAX_OUTPUT_BYTES): string {
  if (fit(text, 0, max) === text.length) return text
  const notice = 'Warning: this answer was cut at 48 KB. Ask for less at once: fewer expand numbers, a narrower range or query.\n\n'
  const end = '\n...[cut at 48 KB]'
  return `${notice}${text.slice(0, fit(text, 0, max - notice.length - end.length))}${end}`
}

// ── voci ──

const argsJson = (input: unknown) => (typeof input === 'string' ? input : JSON.stringify(input))
/** Il nome del tool di ogni chiamata, dal suo id: un risultato porta solo l'id. */
const toolNames = (entries: readonly Entry[]) => new Map(entries.flatMap(e => (e.toolUses ?? []).map(u => [u.tool_use_id, u.tool] as const)))
type Result = NonNullable<Entry['toolResults']>[number]
const resultTitle = (r: Result, tools: ReadonlyMap<string, string>) => `[${r.isError ? 'error' : 'result'}${tools.has(r.tool_use_id) ? ` of ${tools.get(r.tool_use_id)}` : ''}]`
const titled = (e: Entry, parts: string[]) => `#${e.n} [${e.role}]${e.truncated ? ' (cut to fit the archive)' : ''} ${parts.filter(Boolean).join('\n')}`

/** Una voce in breve: l'inizio del testo, una riga per chiamata tool e l'inizio di ogni risultato. */
function brief(e: Entry, tools: ReadonlyMap<string, string>): string {
  const start = (text: string, max: number) => clip(oneLine(text.slice(0, max * 4)), max)
  return titled(e, [
    start(e.text, 300),
    ...(e.toolUses ?? []).map(u => toolLine(u.tool, u.input)),
    ...(e.toolResults ?? []).map(r => `${resultTitle(r, tools)} ${start(r.text, 200)}`),
  ])
}

/** Una voce per intero: il testo, ogni chiamata tool coi suoi argomenti, ogni risultato. */
function whole(e: Entry, tools: ReadonlyMap<string, string>): string {
  return titled(e, [
    e.text.trim(),
    ...(e.toolUses ?? []).map(u => `* ${u.tool} ${argsJson(u.input)}`),
    ...(e.toolResults ?? []).map(r => `${resultTitle(r, tools)}\n${r.text}`),
  ])
}

// ── ricerca ──

const STOPWORDS = new Set([
  'the', 'a', 'an', 'is', 'are', 'was', 'were', 'be', 'been', 'being', 'have', 'has', 'had', 'do', 'does', 'did', 'will', 'would', 'could',
  'should', 'may', 'might', 'can', 'shall', 'of', 'in', 'to', 'for', 'with', 'on', 'at', 'from', 'by', 'as', 'into', 'through', 'during',
  'before', 'after', 'above', 'below', 'between', 'out', 'off', 'over', 'under', 'again', 'further', 'then', 'once', 'here', 'there', 'when',
  'where', 'why', 'how', 'all', 'both', 'each', 'few', 'more', 'most', 'other', 'some', 'such', 'no', 'nor', 'not', 'only', 'own', 'same',
  'so', 'than', 'too', 'very', 'just', 'about', 'it', 'its', 'that', 'this', 'what', 'which', 'who', 'whom', 'these', 'those',
  // le più comuni dell'italiano, la lingua di chi usa la mod
  'il', 'lo', 'la', 'gli', 'le', 'un', 'uno', 'una', 'di', 'da', 'con', 'su', 'per', 'tra', 'fra', 'che', 'non', 'del', 'dello', 'della',
  'dei', 'degli', 'delle', 'al', 'allo', 'alla', 'ai', 'agli', 'alle', 'nel', 'nello', 'nella', 'nei', 'nelle', 'come', 'cosa', 'sono', 'era',
])

/** Le parole di una ricerca: minuscole, una volta sola, senza quelle che non distinguono (se ne resta almeno una). */
export function termsOf(query: string): string[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  const meaningful = words.filter(w => w.length > 1 && !STOPWORDS.has(w))
  return [...new Set(meaningful.length ? meaningful : words)]
}

/**
 * Il testo di una voce per la ricerca: le sue parole, gli argomenti delle chiamate tool (il loro inizio) e i
 * risultati. Le chiamate di `vcc_recall` e i loro risultati (`own`) restano fuori: ripetono la ricerca di
 * prima e ciò che ha trovato, e ogni ricerca troverebbe le precedenti.
 */
function searchable(e: Entry, own: ReadonlySet<string>): string {
  const args = (input: unknown) => (typeof input === 'object' && input !== null ? Object.values(input).map(argsJson).join('\n') : argsJson(input))
  const calls = (e.toolUses ?? []).filter(u => !own.has(u.tool_use_id)).map(u => `${u.tool} ${args(u.input)}`).join('\n')
  const results = (e.toolResults ?? []).filter(r => !own.has(r.tool_use_id)).map(r => r.text)
  return [e.text, calls.slice(0, TOOL_ARGS_CHARS), ...results].filter(Boolean).join('\n')
}

/** Quante volte `term` compare in `text`. */
function occurrences(text: string, term: string): number {
  let n = 0
  for (let at = text.indexOf(term); at >= 0; at = text.indexOf(term, at + term.length)) n++
  return n
}

/**
 * Le righe intorno a quella che porta più parole della ricerca: due sopra, due sotto, le lunghe accorciate.
 * In un file di mille righe la prima che ne porta una sola dice poco. A parità vince la riga che le ripete
 * di più, poi la prima: cercando «riga 1150», la riga 1150 batte quella dove 1150 è dentro un codice.
 */
function snippet(text: string, terms: readonly string[]): string {
  const lines = text.split('\n')
  let row = -1
  let column = 0
  let most = 0
  let times = 0
  for (let i = 0; i < lines.length; i++) {
    const lower = lines[i]!.toLowerCase()
    const found = terms.map(t => lower.indexOf(t)).filter(at => at >= 0)
    if (!found.length || found.length < most) continue
    const repeated = terms.reduce((n, t) => n + occurrences(lower, t), 0)
    if (found.length > most || repeated > times) [row, column, most, times] = [i, Math.min(...found), found.length, repeated]
  }
  if (row < 0) return ''
  const from = Math.max(0, row - 2)
  const to = Math.min(lines.length, row + 3)
  const short = (line: string, at: number) => {
    if (line.length <= SNIPPET_LINE_CHARS) return line
    const start = Math.max(0, Math.min(at - SNIPPET_LINE_CHARS / 2, line.length - SNIPPET_LINE_CHARS))
    return `${start > 0 ? '…' : ''}${line.slice(start, start + SNIPPET_LINE_CHARS)}${start + SNIPPET_LINE_CHARS < line.length ? '…' : ''}`
  }
  return [
    ...(from > 0 ? [`...(${from} lines above)`] : []),
    ...lines.slice(from, to).map((line, i) => short(line, from + i === row ? column : 0)),
    ...(to < lines.length ? [`...(${lines.length - to} lines below)`] : []),
  ].join('\n')
}

export type Found = {
  /** Le voci trovate, dalla più pertinente, al più `MAX_HITS`. */
  hits: { entry: Entry; text: string }[]
  /** Quante erano prima di quel tetto. */
  total: number
  terms: string[]
}

/**
 * Le voci che portano almeno una parola di `query`, ordinate col punteggio BM25: conta di più una parola
 * rara nell'archivio, e una voce breve che la ripete. A pari punteggio vince la più recente.
 */
export function search(entries: readonly Entry[], query: string): Found {
  const terms = termsOf(query)
  const own = new Set(entries.flatMap(e => (e.toolUses ?? []).filter(u => u.tool.endsWith(RECALL_NAME)).map(u => u.tool_use_id)))
  const docs = entries.map(e => searchable(e, own))
  const frequencies = docs.map(d => {
    const lower = d.toLowerCase()
    return terms.map(t => occurrences(lower, t))
  })
  const lengths = docs.map(d => d.split(/\s+/).length)
  const average = lengths.reduce((a, b) => a + b, 0) / Math.max(lengths.length, 1)
  const containing = terms.map((_, k) => frequencies.filter(f => f[k]! > 0).length)
  const scored = entries.flatMap((entry, i) => {
    const f = frequencies[i]!
    if (!f.some(n => n > 0)) return []
    const score = f.reduce((sum, tf, k) => {
      if (!tf) return sum
      const idf = Math.log((entries.length - containing[k]! + 0.5) / (containing[k]! + 0.5) + 1)
      return sum + (idf * tf * (BM25_K + 1)) / (tf + BM25_K * (1 - BM25_B + (BM25_B * lengths[i]!) / average))
    }, 0)
    return [{ entry, text: docs[i]!, score }]
  })
  scored.sort((a, b) => b.score - a.score || b.entry.n - a.entry.n)
  const top = scored[0]?.score ?? 0
  const kept = terms.length >= 2 ? scored.filter(s => s.score >= top * RELATIVE_FLOOR) : scored
  return { hits: kept.slice(0, MAX_HITS).map(({ entry, text }) => ({ entry, text })), total: kept.length, terms }
}

// ── risposta ──

const holds = (a: Archive) => `it holds #${a.first}..#${a.last}`

function searched(r: Extract<Request, { kind: 'search' }>, a: Archive): string {
  const { hits, total, terms } = search(a.entries, r.query)
  if (!hits.length) return `No matches for "${r.query}" in the archive (${holds(a)}). Messages after the last compaction are still in the conversation.`
  const count = Math.ceil(hits.length / SEARCH_PAGE)
  const cut = total > hits.length ? `, the best ${hits.length} of ${total}: narrow the query for the rest` : ''
  if (r.page > count) return `Page ${r.page} is outside 1-${count} (${hits.length} matches for "${r.query}"${cut}).`
  const shown = hits.slice((r.page - 1) * SEARCH_PAGE, r.page * SEARCH_PAGE)
  const n = shown[0]!.entry.n
  return [
    `${count > 1 ? `Page ${r.page}/${count}, ` : ''}${hits.length} matches for "${r.query}"${cut}:`,
    ...shown.map(h => `#${h.entry.n} [${h.entry.role}] ${snippet(h.text, terms)}`),
    `--- Around a match: range:[${Math.max(1, n - 3)}, ${n + 3}]; its full text: expand:[${n}]${r.page < count ? `; more matches: page:${r.page + 1}` : ''} ---`,
  ].join('\n\n')
}

function ranged(r: Extract<Request, { kind: 'range' }>, a: Archive, tools: ReadonlyMap<string, string>): string {
  const from = Math.max(r.from, a.first)
  const to = Math.min(r.to, a.last)
  const inside = a.entries.filter(e => e.n >= from && e.n <= to)
  if (!inside.length) return `No messages #${r.from}..#${r.to} in the archive: ${holds(a)}. Messages after the last compaction are still in the conversation.`
  const count = Math.ceil(inside.length / RANGE_PAGE)
  if (r.page > count) return `Page ${r.page} is outside 1-${count} (#${from}..#${to}: ${inside.length} messages).`
  return [
    `Range #${from}..#${to}${count > 1 ? `, page ${r.page}/${count}` : ''} (${inside.length} messages${to < r.to ? `; #${a.last} is the last one archived` : ''}):`,
    ...inside.slice((r.page - 1) * RANGE_PAGE, r.page * RANGE_PAGE).map(e => brief(e, tools)),
    `--- Full text of one: expand:[N]${r.page < count ? `; the next ${RANGE_PAGE}: range:[${from}, ${to}] page:${r.page + 1}` : ''} ---`,
  ].join('\n\n')
}

/**
 * Il testo intero delle voci chieste. Una chiamata tool porta con sé il suo risultato, che sta in una voce
 * più avanti: il modello non deve sapere a quale `#N`. Più lungo di una pagina, il testo si legge a pagine.
 */
function expanded(r: Extract<Request, { kind: 'expand' }>, a: Archive, tools: ReadonlyMap<string, string>): string {
  const byNumber = new Map(a.entries.map((e, i) => [e.n, i] as const))
  const asked = new Set(r.numbers)
  const missing = r.numbers.filter(n => !byNumber.has(n))
  const blocks: string[] = []
  for (const n of r.numbers) {
    const at = byNumber.get(n)
    if (at === undefined) continue
    const entry = a.entries[at]!
    blocks.push(whole(entry, tools))
    const waiting = new Set((entry.toolUses ?? []).map(u => u.tool_use_id))
    for (let j = at + 1; j < a.entries.length && j <= at + PAIR_REACH && waiting.size; j++) {
      const later = a.entries[j]!
      for (const result of later.toolResults ?? []) {
        if (!waiting.delete(result.tool_use_id) || asked.has(later.n)) continue
        const text = result.text.length > PAIRED_RESULT_CHARS
          ? `${result.text.slice(0, PAIRED_RESULT_CHARS)}\n...[first ${PAIRED_RESULT_CHARS} of ${result.text.length} characters; expand:[${later.n}] for all of it]`
          : result.text
        blocks.push(`#${later.n} [${later.role}] ${resultTitle(result, tools)}\n${text}`)
      }
    }
  }
  const absent = missing.length ? `Not in the archive: ${missing.map(n => `#${n}`).join(', ')} (${holds(a)}; messages after the last compaction are still in the conversation).` : ''
  if (!blocks.length) return absent
  const parts = pages(blocks.join('\n\n'), MAX_OUTPUT_BYTES - FRAME_BYTES)
  if (r.page > parts.length) return `Page ${r.page} is outside 1-${parts.length}.`
  const numbers = r.numbers.filter(n => byNumber.has(n))
  return [
    absent,
    `Expanded ${numbers.map(n => `#${n}`).join(', ')}${parts.length > 1 ? `, page ${r.page}/${parts.length}` : ''}:`,
    parts[r.page - 1]!,
    r.page < parts.length ? `--- The text goes on: expand:[${numbers.join(', ')}] page:${r.page + 1} ---` : '',
  ].filter(Boolean).join('\n\n')
}

/** La risposta a una richiesta, dalle voci lette: mai più lunga di `MAX_OUTPUT_BYTES`. */
export function answer(r: Request | Unreadable, a: Archive): string {
  if (r.kind === 'unreadable') return `vcc_recall did not run: ${r.why}. Send one of: query (keywords), range: [from, to], expand: [N, ...].`
  if (!a.last) return 'The archive of this session is empty: vcc-compact has not compacted it, so nothing is missing from the conversation.'
  const tools = toolNames(a.entries)
  const body = r.kind === 'search' ? searched(r, a) : r.kind === 'range' ? ranged(r, a, tools) : expanded(r, a, tools)
  const used = r.kind === 'search' ? 'query' : r.kind
  return cap(`${r.ignored.length ? `Ignored: ${r.ignored.join(', ')} (${used} runs alone: send the rest in another call).\n\n` : ''}${body}`)
}

/**
 * La risposta a una chiamata del tool: legge dall'archivio in `dir` i soli segmenti che la richiesta tocca.
 * Una chiamata tool e il suo risultato stanno in voci vicine: si leggono anche quelle intorno, per dare a
 * una chiamata il suo risultato e a un risultato il nome del suo tool.
 */
export async function recall(shelf: Shelf, dir: string, input: unknown): Promise<string> {
  const r = request(input)
  if (r.kind === 'unreadable') return answer(r, { entries: [], first: 0, last: 0 })
  if (r.kind === 'range') return answer(r, await load(shelf, dir, r.from - PAIR_REACH, r.to))
  if (r.kind === 'expand') return answer(r, await load(shelf, dir, Math.min(...r.numbers) - PAIR_REACH, Math.max(...r.numbers) + PAIR_REACH))
  return answer(r, await load(shelf, dir))
}
