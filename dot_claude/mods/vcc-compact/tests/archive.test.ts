// Run with: claude plugin test <cartella della mod>
import { describe, expect, test } from 'claude-code/testing'
import type { SessionMessage } from 'claude-code'
import { KEEP_DAYS, keepDays, lastNumber, load, MAX_SEGMENT_BYTES, number, OPENED, pack, segments, store, sweep, type Disk, type Entry, type Sweeper } from '../hooks/archive'
import { SUMMARY_MARK } from '../hooks/cut'

const user = (text: string): SessionMessage => ({ role: 'user', text, toolUses: [] })
const bot = (text: string, id?: string): SessionMessage => ({
  role: 'assistant',
  text,
  toolUses: id ? [{ tool_use_id: id, tool: 'Bash', input: { command: `echo ${id}` }, text: 'uscita ripetuta sulla chiamata' }] : [],
})
const result = (id: string, text = 'ok', isError = false): SessionMessage => ({ role: 'user', text: '', toolUses: [], toolResults: [{ tool_use_id: id, text, isError }] })
const bytes = (s: string) => new TextEncoder().encode(s).length
const parse = (text: string) => text.trimEnd().split('\n').map(l => JSON.parse(l) as Entry)

/** Un disco in memoria: i file per percorso. */
function memory(): Disk & { files: Map<string, string> } {
  const files = new Map<string, string>()
  return {
    files,
    list: async dir => [...files.keys()].filter(p => p.startsWith(`${dir}/`)).map(p => p.slice(dir.length + 1)),
    write: async (path, text) => {
      files.set(path, text)
    },
  }
}

describe('vcc-compact: l\'archivio', () => {
  test('number numera i messaggi, salta i riassunti e tiene il testo dei risultati solo sul loro messaggio', () => {
    const entries = number([
      user(`${SUMMARY_MARK} riassunto di prima`),
      user('This session is being continued from a previous conversation that ran out of context.'),
      user('prompt 1'),
      bot('guardo', 't1'),
      result('t1', 'uscita'),
      result('t2', 'errore', true),
    ], 7)
    expect(entries.map(e => e.n)).toEqual([7, 8, 9, 10])
    expect(entries[0]).toEqual({ n: 7, role: 'user', text: 'prompt 1' })
    expect(entries[1]).toEqual({ n: 8, role: 'assistant', text: 'guardo', toolUses: [{ tool_use_id: 't1', tool: 'Bash', input: { command: 'echo t1' } }] })
    expect(entries[2]).toEqual({ n: 9, role: 'user', text: '', toolResults: [{ tool_use_id: 't1', text: 'uscita' }] })
    expect(entries[3]!.toolResults).toEqual([{ tool_use_id: 't2', text: 'errore', isError: true }])
  })

  test('pack scrive una riga JSON per messaggio in un file che porta nel nome il primo e l\'ultimo numero', () => {
    const [s, ...rest] = pack(number([user('prompt 1'), bot('risposta'), user('prompt 2')], 41))
    expect(rest).toEqual([])
    expect(s!.name).toBe('00000041-00000043.jsonl')
    expect(s!.text.endsWith('\n')).toBe(true)
    expect(parse(s!.text).map(e => [e.n, e.text])).toEqual([[41, 'prompt 1'], [42, 'risposta'], [43, 'prompt 2']])
  })

  test('pack divide in segmenti che stanno nella misura in byte, coi numeri continui', () => {
    const messages = Array.from({ length: 40 }, (_, i) => user(`messaggio ${i}: ${'è日🙂'.repeat(60)}`))
    const segments = pack(number(messages, 1), 2000)
    expect(segments.length > 5).toBe(true)
    for (const s of segments) {
      expect(bytes(s.text) <= 2000, s.name).toBe(true)
      expect(s.name).toBe(`${String(s.from).padStart(8, '0')}-${String(s.to).padStart(8, '0')}.jsonl`)
      expect(parse(s.text).map(e => e.n)).toEqual(Array.from({ length: s.to - s.from + 1 }, (_, i) => s.from + i))
    }
    expect(segments.map(s => s.from)).toEqual(segments.map((_, i) => (i ? segments[i - 1]!.to + 1 : 1)))
    expect(segments.at(-1)!.to).toBe(40)
  })

  test('un messaggio più grande di un segmento è accorciato e segnato, non perso', () => {
    const big: SessionMessage = { role: 'assistant', text: 'x'.repeat(3000), toolUses: [{ tool_use_id: 't1', tool: 'Write', input: { content: 'y'.repeat(9000) } }] }
    const segments = pack(number([user('prima'), big, user('dopo')], 1), 2000)
    for (const s of segments) expect(bytes(s.text) <= 2000, s.name).toBe(true)
    const entries = segments.flatMap(s => parse(s.text))
    expect(entries.map(e => e.n)).toEqual([1, 2, 3])
    expect(entries[1]!.truncated).toBe(true)
    expect(entries[1]!.text.startsWith('x')).toBe(true)
    expect(typeof entries[1]!.toolUses![0]!.input).toBe('string')
    expect(entries[0]!.truncated).toBe(undefined)
  })

  test('una testa di 9 MB finisce in segmenti sotto i 4 MiB di una scrittura', () => {
    const messages = Array.from({ length: 300 }, (_, i) => result(`t${i}`, 'r'.repeat(30_000)))
    const segments = pack(number(messages, 1))
    expect(segments.length >= 3).toBe(true)
    for (const s of segments) expect(bytes(s.text) <= MAX_SEGMENT_BYTES && MAX_SEGMENT_BYTES < 4 * 1024 * 1024, s.name).toBe(true)
    expect(segments.reduce((n, s) => n + (s.to - s.from + 1), 0)).toBe(300)
  })

  test('lastNumber legge dai nomi dove riparte la numerazione', () => {
    expect(lastNumber([])).toBe(0)
    expect(lastNumber(['00000001-00000012.jsonl', '00000013-00000140.jsonl', 'note.txt', '13-140.jsonl'])).toBe(140)
  })

  test('due compattazioni di fila: i numeri della seconda continuano quelli della prima', async () => {
    const disk = memory()
    const first = await store(disk, '/a/s1', [user('prompt 1'), bot('', 't1'), result('t1'), bot('fatto'), user('prompt 2')])
    expect(first).toEqual({ from: 1, to: 5 })
    const second = await store(disk, '/a/s1', [user(`${SUMMARY_MARK} riassunto`), bot('risposta 2'), user('prompt 3'), bot('risposta 3')])
    expect(second).toEqual({ from: 6, to: 8 })
    expect([...disk.files.keys()]).toEqual(['/a/s1/00000001-00000005.jsonl', '/a/s1/00000006-00000008.jsonl'])
    expect([...disk.files.values()].flatMap(parse).map(e => e.n)).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
    // un'altra sessione ha la sua numerazione
    expect(await store(disk, '/a/s2', [user('prompt 1')])).toEqual({ from: 1, to: 1 })
  })

  test('in una cartella nuova la numerazione riparte da dopo l\'ultimo numero che il riassunto di prima nomina', async () => {
    const disk = memory()
    expect(await store(disk, '/a/copia', [user('prompt 9'), bot('risposta 9')], 40)).toEqual({ from: 41, to: 42 })
    // poi conta l'archivio, che è più avanti
    expect(await store(disk, '/a/copia', [user('prompt 10')], 40)).toEqual({ from: 43, to: 43 })
  })

  test('una testa di soli riassunti non scrive niente', async () => {
    const disk = memory()
    expect(await store(disk, '/a/s1', [user(`${SUMMARY_MARK} riassunto`)])).toBe(undefined)
    expect(disk.files.size).toBe(0)
  })
  test('segments legge dai nomi i numeri di ogni file, in ordine, e ignora gli altri file', () => {
    expect(segments(['00000011-00000020.jsonl', 'note.txt', '00000001-00000010.jsonl', '1-2.jsonl'])).toEqual([
      { name: '00000001-00000010.jsonl', from: 1, to: 10 },
      { name: '00000011-00000020.jsonl', from: 11, to: 20 },
    ])
  })

  test('load rilegge ciò che store ha scritto: le voci chieste, dai soli segmenti che le portano', async () => {
    const disk = memory()
    await store(disk, '/a/s1', [user('prompt 1'), bot('guardo', 't1'), result('t1', 'uscita')])
    await store(disk, '/a/s1', [bot('risposta 1'), user('prompt 2')])
    const read: string[] = []
    const shelf = { list: disk.list, read: async (path: string) => (read.push(path), disk.files.get(path)!) }
    const all = await load(shelf, '/a/s1')
    expect(all.entries).toEqual(number([user('prompt 1'), bot('guardo', 't1'), result('t1', 'uscita'), bot('risposta 1'), user('prompt 2')], 1))
    expect([all.first, all.last]).toEqual([1, 5])
    read.length = 0
    const part = await load(shelf, '/a/s1', 2, 3)
    expect(part.entries.map(e => e.n)).toEqual([2, 3])
    // i limiti sono quelli di tutto l'archivio, non della parte letta
    expect([part.first, part.last]).toEqual([1, 5])
    expect(read).toEqual(['/a/s1/00000001-00000003.jsonl'])
    expect(await load(shelf, '/a/vuota')).toEqual({ entries: [], first: 0, last: 0 })
  })

  test('load salta una riga che non si legge', async () => {
    const good = JSON.stringify({ n: 1, role: 'user', text: 'prompt 1' })
    const shelf = { list: async () => ['00000001-00000002.jsonl'], read: async () => `${good}\n{"n":2,"role":"assist` }
    expect((await load(shelf, '/a/s1')).entries).toEqual([{ n: 1, role: 'user', text: 'prompt 1' }])
  })
})

describe('vcc-compact: la pulizia degli archivi', () => {
  const DAY = 24 * 60 * 60 * 1000
  const NOW = 1000 * DAY
  /** Un disco in memoria: per ogni percorso, quanti giorni fa è stato scritto. */
  function old(files: Record<string, number>): Sweeper & { left: () => string[] } {
    const at = new Map(Object.entries(files))
    const dirs = new Set([...at.keys()].map(p => p.slice(0, p.lastIndexOf('/'))))
    return {
      left: () => [...at.keys(), ...[...dirs].map(d => `${d}/`)].sort(),
      entries: async dir => [
        ...[...dirs].filter(d => d.slice(0, d.lastIndexOf('/')) === dir).map(d => ({ name: d.slice(dir.length + 1), kind: 'dir' as const, mtimeMs: 0 })),
        ...[...at].filter(([p]) => p.slice(0, p.lastIndexOf('/')) === dir).map(([p, days]) => ({ name: p.slice(dir.length + 1), kind: 'file' as const, mtimeMs: NOW - days * DAY })),
      ],
      remove: async path => {
        if (at.delete(path)) return
        if (!dirs.has(path) || [...at.keys()].some(p => p.startsWith(`${path}/`))) throw new Error(`non si toglie: ${path}`)
        dirs.delete(path)
      },
    }
  }

  test('toglie gli archivi fermi da più giorni del tetto, e solo quelli', async () => {
    const disk = old({
      '/a/vecchia/00000001-00000009.jsonl': 90,
      '/a/vecchia/00000010-00000020.jsonl': 61,
      '/a/recente/00000001-00000009.jsonl': 59,
      // una compattazione vecchia, ma la sessione è stata riaperta da poco
      '/a/riaperta/00000001-00000009.jsonl': 200,
      [`/a/riaperta/${OPENED}`]: 3,
      [`/a/chiusa/${OPENED}`]: 100,
      '/a/chiusa/00000001-00000002.jsonl': 300,
    })
    expect(await sweep(disk, '/a', NOW, 60)).toEqual(['vecchia', 'chiusa'])
    expect(disk.left()).toEqual(['/a/recente/', '/a/recente/00000001-00000009.jsonl', '/a/riaperta/', '/a/riaperta/00000001-00000009.jsonl', `/a/riaperta/${OPENED}`])
  })

  test('una cartella che porta altro oltre ai file dell\'archivio non è della mod, e resta', async () => {
    const disk = old({ '/a/mista/00000001-00000009.jsonl': 400, '/a/mista/appunti.txt': 400, '/a/sotto/dentro/00000001-00000002.jsonl': 400, '/a/sciolto.jsonl': 400 })
    expect(await sweep(disk, '/a', NOW, 60)).toEqual([])
    expect(disk.left().length).toBe(7)
  })

  test('i giorni vengono dall\'impostazione del motore, quando è un numero da 1 in su', () => {
    expect(keepDays(60)).toBe(60)
    expect(keepDays(1)).toBe(1)
    for (const setting of [undefined, null, 0, -5, '60', Number.NaN, Infinity]) expect(keepDays(setting)).toBe(KEEP_DAYS)
  })
})
