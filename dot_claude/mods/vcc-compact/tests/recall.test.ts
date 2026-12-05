// Run with: claude plugin test <cartella della mod>
import { describe, expect, test } from 'claude-code/testing'
import { RECALL_TOOL, type Archive, type Entry, type Shelf } from '../hooks/archive'
import { answer, cap, MAX_HITS, MAX_OUTPUT_BYTES, PAIRED_RESULT_CHARS, pages, RANGE_PAGE, recall, request, search, SEARCH_PAGE, termsOf, type Request } from '../hooks/recall'

const said = (n: number, role: Entry['role'], text: string): Entry => ({ n, role, text })
const call = (n: number, id: string, tool: string, input: unknown, text = ''): Entry => ({ n, role: 'assistant', text, toolUses: [{ tool_use_id: id, tool, input }] })
const result = (n: number, id: string, text: string, isError = false): Entry => ({ n, role: 'user', text: '', toolResults: [{ tool_use_id: id, text, ...(isError ? { isError: true as const } : {}) }] })
const archive = (entries: Entry[]): Archive => ({ entries, first: entries[0]?.n ?? 0, last: entries.at(-1)?.n ?? 0 })
const bytes = (s: string) => new TextEncoder().encode(s).length
const numbers = (text: string) => [...text.matchAll(/^#(\d+) \[/gm)].map(m => Number(m[1]))
const ask = (input: unknown) => request(input) as Request

/** Una conversazione archiviata: una domanda, una lettura, un comando, una risposta. */
const talk = (): Entry[] => [
  said(1, 'user', 'sistema il login: la cache di redis scade troppo presto'),
  call(2, 't1', 'Read', { file_path: '/r/cache.ts' }, 'Guardo il file della cache.'),
  result(3, 't1', 'export const TTL = 60\nexport const PREFIX = "sessione:"\n// il TTL è in secondi'),
  call(4, 't2', 'Bash', { command: 'bun test cache', description: 'Esegue i test' }),
  result(5, 't2', 'cache.test.ts: 3 pass, 1 fail\nerror: expected 3600, received 60', true),
  said(6, 'assistant', 'Il TTL era di 60 secondi invece di 3600: l\'ho corretto.'),
]

describe('vcc-compact: la richiesta di vcc_recall', () => {
  test('un modo per chiamata: expand, altrimenti range, altrimenti query', () => {
    expect(request({ query: '  redis cache ' })).toEqual({ kind: 'search', query: 'redis cache', page: 1, ignored: [] })
    expect(request({ range: [10, 20], page: 2 })).toEqual({ kind: 'range', from: 10, to: 20, page: 2, ignored: [] })
    expect(request({ expand: [12, 15] })).toEqual({ kind: 'expand', numbers: [12, 15], page: 1, ignored: [] })
    expect(request({ query: 'x', range: [1, 2], expand: [3] })).toEqual({ kind: 'expand', numbers: [3], page: 1, ignored: ['range', 'query'] })
    expect(request({ query: 'x', range: [1, 2] })).toEqual({ kind: 'range', from: 1, to: 2, page: 1, ignored: ['query'] })
  })

  test('un parametro vuoto non conta come dato', () => {
    expect(request({ query: 'x', expand: [], range: null, page: null })).toEqual({ kind: 'search', query: 'x', page: 1, ignored: [] })
    expect(request({ query: '   ', range: [3, 4] })).toEqual({ kind: 'range', from: 3, to: 4, page: 1, ignored: [] })
  })

  test('ripara ciò che ha un senso solo: numeri scritti come testo, liste, intervalli rovesciati', () => {
    expect(ask({ expand: ['#12', ' 15 ', 12] })).toEqual({ kind: 'expand', numbers: [12, 15], page: 1, ignored: [] })
    expect(ask({ expand: '#12, #15' })).toEqual({ kind: 'expand', numbers: [12, 15], page: 1, ignored: [] })
    expect(ask({ expand: 7, page: '2' })).toEqual({ kind: 'expand', numbers: [7], page: 2, ignored: [] })
    for (const range of [[20, 10], '10-20', '#10..#20', '[10, 20]', '10 to 20']) {
      expect(ask({ range })).toEqual({ kind: 'range', from: 10, to: 20, page: 1, ignored: [] })
    }
    expect(ask({ range: 12 })).toEqual({ kind: 'range', from: 12, to: 12, page: 1, ignored: [] })
  })

  test('ciò che non si legge torna col motivo, e niente viene eseguito', () => {
    const why = (input: unknown) => {
      const r = request(input)
      return r.kind === 'unreadable' ? r.why : `eseguito: ${r.kind}`
    }
    expect(why({})).toBe('nothing was asked')
    expect(why(undefined)).toBe('nothing was asked')
    expect(why({ query: 'x', page: 0 })).toBe('page 0 is not a page number')
    expect(why({ expand: ['dodici'] })).toBe('expand ["dodici"] is not a list of #N numbers like [12, 15]')
    expect(why({ expand: [1.5] })).toBe('expand [1.5] is not a list of #N numbers like [12, 15]')
    expect(why({ range: [1, 2, 3] })).toBe('range [1,2,3] is not [from, to] with two #N numbers')
    expect(why({ range: 'tutto' })).toBe('range "tutto" is not [from, to] with two #N numbers')
    expect(answer(request({ range: 'tutto' }), archive(talk())).startsWith('vcc_recall did not run: range "tutto"')).toBe(true)
  })
})

describe('vcc-compact: la ricerca nell\'archivio', () => {
  test('le parole di una ricerca: minuscole, una volta sola, senza quelle che non distinguono', () => {
    expect(termsOf('The Redis cache of the Cache')).toEqual(['redis', 'cache'])
    expect(termsOf('la cache di redis')).toEqual(['cache', 'redis'])
    // se non resta altro, valgono anche quelle
    expect(termsOf('the of')).toEqual(['the', 'of'])
  })

  test('trova nel testo, negli argomenti delle chiamate tool e nei risultati, senza badare alle maiuscole', () => {
    const entries = talk()
    expect(search(entries, 'LOGIN').hits.map(h => h.entry.n)).toEqual([1])
    expect(search(entries, '/r/cache.ts').hits.map(h => h.entry.n)).toEqual([2])
    expect(search(entries, 'prefix').hits.map(h => h.entry.n)).toEqual([3])
    expect(search(entries, 'received').hits.map(h => h.entry.n)).toEqual([5])
    expect(search(entries, 'kubernetes').hits).toEqual([])
  })

  test('ordina col punteggio: prima la voce con la parola rara, poi le più brevi e le più recenti', () => {
    const entries = [
      said(1, 'user', 'la cache è lenta'),
      said(2, 'assistant', 'la cache è lenta perché redis non risponde: cache e redis vanno riavviati'),
      said(3, 'user', 'la cache è lenta'),
      said(4, 'assistant', 'la cache è lenta, e qui seguono molte altre parole che allungano la voce senza dire niente di più sul tema'),
    ]
    // con una parola sola restano tutte le voci che la portano: prima le brevi (a pari testo la più recente),
    // poi quella che la ripete ma è lunga, in fondo la lunga che la dice una volta
    expect(search(entries, 'cache').hits.map(h => h.entry.n)).toEqual([3, 1, 2, 4])
    expect(search(entries, 'cache').total).toBe(4)
    expect(search(entries, 'redis cache').hits[0]!.entry.n).toBe(2)
  })

  test('con più parole le voci molto sotto la migliore escono; con una sola restano tutte', () => {
    const noise = Array.from({ length: 30 }, (_, i) => said(i + 2, 'assistant', `passo ${i}: controllo la cache e poi una lunga serie di altre operazioni che con la domanda non hanno niente a che fare, una dopo l'altra, senza fine`))
    const entries = [said(1, 'user', 'zanzibar cache zanzibar cache'), ...noise]
    const both = search(entries, 'zanzibar cache')
    expect(both.hits[0]!.entry.n).toBe(1)
    expect(both.total < 31).toBe(true)
    expect(search(entries, 'cache').total).toBe(31)
  })

  test(`riporta al più ${MAX_HITS} voci e dice quante erano`, () => {
    const entries = Array.from({ length: 60 }, (_, i) => said(i + 1, 'user', `nota ${i} sul deploy`))
    const found = search(entries, 'deploy')
    expect(found.hits.length).toBe(MAX_HITS)
    expect(found.total).toBe(60)
    expect(answer(ask({ query: 'deploy' }), archive(entries)).split('\n')[0]).toBe(`Page 1/10, 50 matches for "deploy", the best 50 of 60: narrow the query for the rest:`)
  })

  test('le chiamate di vcc_recall e i loro risultati non si trovano: ripetono le ricerche di prima', () => {
    const entries = [
      said(1, 'user', 'dove abbiamo parlato di zanzibar?'),
      call(2, 'r1', RECALL_TOOL, { query: 'zanzibar' }),
      result(3, 'r1', '1 matches for "zanzibar":\n\n#1 [user] dove abbiamo parlato di zanzibar?'),
      said(4, 'assistant', 'Ne abbiamo parlato all\'inizio.'),
    ]
    expect(search(entries, 'zanzibar').hits.map(h => h.entry.n)).toEqual([1])
  })

  test('la risposta: quante voci, un frammento per voce, come proseguire', () => {
    expect(answer(ask({ query: 'ttl secondi' }), archive(talk()))).toBe([
      '2 matches for "ttl secondi":',
      '#3 [user] export const TTL = 60\nexport const PREFIX = "sessione:"\n// il TTL è in secondi',
      '#6 [assistant] Il TTL era di 60 secondi invece di 3600: l\'ho corretto.',
      '--- Around a match: range:[1, 6]; its full text: expand:[3] ---',
    ].join('\n\n'))
    expect(answer(ask({ query: 'kubernetes' }), archive(talk()))).toBe('No matches for "kubernetes" in the archive (it holds #1..#6). Messages after the last compaction are still in the conversation.')
  })

  test(`${SEARCH_PAGE} voci per pagina, e una pagina che non c'è lo dice`, () => {
    const a = archive(Array.from({ length: 12 }, (_, i) => said(i + 1, 'user', `nota ${i} sul deploy`)))
    const first = answer(ask({ query: 'deploy' }), a)
    expect(first.startsWith('Page 1/3, 12 matches for "deploy":')).toBe(true)
    expect(numbers(first)).toEqual([12, 11, 10, 9, 8])
    expect(first.endsWith('--- Around a match: range:[9, 15]; its full text: expand:[12]; more matches: page:2 ---')).toBe(true)
    const third = answer(ask({ query: 'deploy', page: 3 }), a)
    expect(numbers(third)).toEqual([2, 1])
    expect(third.includes('more matches')).toBe(false)
    expect(answer(ask({ query: 'deploy', page: 4 }), a)).toBe('Page 4 is outside 1-3 (12 matches for "deploy").')
  })

  test('il frammento mostra la riga che porta più parole, con due righe sopra e due sotto', () => {
    const file = Array.from({ length: 100 }, (_, i) => `riga ${String(i + 1).padStart(4, '0')}: codice K${i + 1}`).join('\n')
    const out = answer(ask({ query: 'riga 0050' }), archive([call(1, 't1', 'Read', { file_path: '/r/f.txt' }), result(2, 't1', file)]))
    expect(out.includes('#2 [user] ...(47 lines above)\nriga 0048: codice K48\nriga 0049: codice K49\nriga 0050: codice K50\nriga 0051: codice K51\nriga 0052: codice K52\n...(48 lines below)')).toBe(true)
  })

  test('tra due righe con le stesse parole il frammento mostra quella che le ripete di più', () => {
    // «1150» sta anche dentro un codice, più su: la riga cercata lo porta due volte, col numero che Read mette davanti
    const file = ['1\triga 0001: codice ABCD', '2\triga 0002: codice A1150B', '3\triga 0003: codice EFGH', '1150\triga 1150: codice ZZZZ'].join('\n')
    const out = answer(ask({ query: 'riga 1150' }), archive([result(1, 't1', file)]))
    expect(out.includes('#1 [user] ...(1 lines above)\n2\triga 0002: codice A1150B\n3\triga 0003: codice EFGH\n1150\triga 1150: codice ZZZZ\n\n---')).toBe(true)
  })

  test('una riga lunga del frammento è accorciata intorno alla parola trovata', () => {
    const long = `${'a'.repeat(2000)} zanzibar ${'b'.repeat(2000)}`
    const out = answer(ask({ query: 'zanzibar' }), archive([said(1, 'user', long)]))
    const line = out.split('\n\n')[1]!
    expect(line.includes('zanzibar')).toBe(true)
    expect(line.length < 320).toBe(true)
    expect(line.startsWith('#1 [user] …a') && line.endsWith('b…')).toBe(true)
  })
})

describe('vcc-compact: un intervallo dell\'archivio', () => {
  test('le voci in ordine e in breve: inizio del testo, una riga per chiamata, inizio di ogni risultato', () => {
    const out = answer(ask({ range: [2, 5] }), archive(talk()))
    expect(out).toBe([
      'Range #2..#5 (4 messages):',
      '#2 [assistant] Guardo il file della cache.\n* Read "/r/cache.ts"',
      '#3 [user] [result of Read] export const TTL = 60 export const PREFIX = "sessione:" // il TTL è in secondi',
      '#4 [assistant] * Bash "bun test cache"',
      '#5 [user] [error of Bash] cache.test.ts: 3 pass, 1 fail error: expected 3600, received 60',
      '--- Full text of one: expand:[N] ---',
    ].join('\n\n'))
  })

  test('un testo lungo è accorciato, e il resto si legge con expand', () => {
    const out = answer(ask({ range: [1, 2] }), archive([said(1, 'user', 'parola '.repeat(500)), result(2, 'x', 'riga\n'.repeat(5000))]))
    const [, first, second] = out.split('\n\n')
    expect(first!.length < 330 && first!.endsWith('…')).toBe(true)
    expect(second!.startsWith('#2 [user] [result] riga riga') && second!.length < 230).toBe(true)
  })

  test(`${RANGE_PAGE} voci per pagina, e la prossima pagina si chiede con lo stesso intervallo`, () => {
    const a = archive(Array.from({ length: 45 }, (_, i) => said(i + 1, 'user', `nota ${i + 1}`)))
    const first = answer(ask({ range: [1, 45] }), a)
    expect(first.startsWith('Range #1..#45, page 1/3 (45 messages):')).toBe(true)
    expect(numbers(first)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1))
    expect(first.endsWith('--- Full text of one: expand:[N]; the next 20: range:[1, 45] page:2 ---')).toBe(true)
    expect(numbers(answer(ask({ range: [1, 45], page: 3 }), a))).toEqual([41, 42, 43, 44, 45])
    expect(answer(ask({ range: [1, 45], page: 4 }), a)).toBe('Page 4 is outside 1-3 (#1..#45: 45 messages).')
  })

  test('un intervallo che esce dall\'archivio si ferma all\'ultima voce, e lo dice', () => {
    const a = archive(talk())
    expect(answer(ask({ range: [5, 40] }), a).startsWith('Range #5..#6 (2 messages; #6 is the last one archived):')).toBe(true)
    expect(answer(ask({ range: [30, 40] }), a)).toBe('No messages #30..#40 in the archive: it holds #1..#6. Messages after the last compaction are still in the conversation.')
  })
})

describe('vcc-compact: il testo intero di una voce', () => {
  test('una voce per intero: il testo, gli argomenti della chiamata, e il risultato che sta più avanti', () => {
    expect(answer(ask({ expand: [4] }), archive(talk()))).toBe([
      'Expanded #4:',
      '#4 [assistant] * Bash {"command":"bun test cache","description":"Esegue i test"}',
      '#5 [user] [error of Bash]\ncache.test.ts: 3 pass, 1 fail\nerror: expected 3600, received 60',
    ].join('\n\n'))
    expect(answer(ask({ expand: [3] }), archive(talk()))).toBe('Expanded #3:\n\n#3 [user] [result of Read]\nexport const TTL = 60\nexport const PREFIX = "sessione:"\n// il TTL è in secondi')
  })

  test('il risultato portato da una chiamata è accorciato, e dice dove leggerlo intero; chiesto anche lui, non è doppio', () => {
    const big = 'x'.repeat(PAIRED_RESULT_CHARS + 500)
    const a = archive([call(1, 't1', 'Read', { file_path: '/r/big.txt' }), result(2, 't1', big)])
    const one = answer(ask({ expand: [1] }), a)
    expect(one.endsWith(`${'x'.repeat(PAIRED_RESULT_CHARS)}\n...[first ${PAIRED_RESULT_CHARS} of ${big.length} characters; expand:[2] for all of it]`)).toBe(true)
    const both = answer(ask({ expand: [1, 2] }), a)
    expect(numbers(both)).toEqual([1, 2])
    expect(both.endsWith(`#2 [user] [result of Read]\n${big}`)).toBe(true)
  })

  test('i numeri che l\'archivio non ha sono detti, e gli altri arrivano lo stesso', () => {
    const a = archive(talk())
    const out = answer(ask({ expand: [6, 9, 12] }), a)
    expect(out.startsWith('Not in the archive: #9, #12 (it holds #1..#6; messages after the last compaction are still in the conversation).\n\nExpanded #6:\n\n#6 [assistant] Il TTL era')).toBe(true)
    expect(answer(ask({ expand: [9] }), a)).toBe('Not in the archive: #9 (it holds #1..#6; messages after the last compaction are still in the conversation).')
  })

  test('un testo più lungo di una risposta arriva a pagine, e le pagine insieme lo ridanno tutto', () => {
    const lines = Array.from({ length: 4000 }, (_, i) => `riga ${i}: ${'è'.repeat(20)} 🙂`)
    const a = archive([said(1, 'user', lines.join('\n'))])
    const first = answer(ask({ expand: [1] }), a)
    const count = Number(/^Expanded #1, page 1\/(\d+):/.exec(first)?.[1])
    expect(count >= 4).toBe(true)
    expect(first.endsWith('--- The text goes on: expand:[1] page:2 ---')).toBe(true)
    const bodies: string[] = []
    for (let page = 1; page <= count; page++) {
      const out = answer(ask({ expand: [1], page }), a)
      expect(bytes(out) <= MAX_OUTPUT_BYTES).toBe(true)
      const body = out.slice(out.indexOf(':\n\n') + 3)
      bodies.push(page < count ? body.slice(0, body.lastIndexOf('\n\n--- The text goes on')) : body)
    }
    expect(bodies.join('')).toBe(`#1 [user] ${lines.join('\n')}`)
    // ogni pagina finisce con una riga intera: nessun carattere è spezzato
    expect(bodies.slice(0, -1).every(b => b.endsWith('🙂\n'))).toBe(true)
    expect(answer(ask({ expand: [1], page: count + 1 }), a)).toBe(`Page ${count + 1} is outside 1-${count}.`)
  })
})

describe('vcc-compact: il tetto di una risposta di vcc_recall', () => {
  test('pages divide in pezzi che stanno nei byte dati, senza spezzare un carattere', () => {
    expect(pages('', 10)).toEqual([])
    expect(pages('abc', 10)).toEqual(['abc'])
    // senza una fine riga vicina taglia dove serve
    expect(pages('abcdefghijkl', 5)).toEqual(['abcde', 'fghij', 'kl'])
    // «è» sono due byte, una faccina quattro: non restano a metà
    expect(pages('èèèèè', 5)).toEqual(['èè', 'èè', 'è'])
    expect(pages('a🙂🙂b', 5)).toEqual(['a🙂', '🙂b'])
    // una fine riga nell'ultimo quinto del pezzo è il posto del taglio
    expect(pages('aaaaaaaa\nbbbbbb', 10)).toEqual(['aaaaaaaa\n', 'bbbbbb'])
  })

  test('cap lascia com\'è un testo che ci sta e taglia l\'altro, dicendolo in testa', () => {
    expect(cap('breve')).toBe('breve')
    const exact = 'a'.repeat(MAX_OUTPUT_BYTES)
    expect(cap(exact)).toBe(exact)
    for (const text of ['a'.repeat(MAX_OUTPUT_BYTES + 1), 'è'.repeat(MAX_OUTPUT_BYTES), '🙂'.repeat(MAX_OUTPUT_BYTES)]) {
      const out = cap(text)
      expect(bytes(out) <= MAX_OUTPUT_BYTES).toBe(true)
      expect(bytes(out) > MAX_OUTPUT_BYTES - 8).toBe(true)
      expect(out.startsWith('Warning: this answer was cut at 48 KB.') && out.endsWith('\n...[cut at 48 KB]')).toBe(true)
      expect(out.includes('�')).toBe(false)
    }
  })

  test('nessuna risposta supera il tetto, neanche un intervallo di voci piene di chiamate', () => {
    const crowded = Array.from({ length: 20 }, (_, i): Entry => ({
      n: i + 1,
      role: 'assistant',
      text: '',
      toolUses: Array.from({ length: 40 }, (_, k) => ({ tool_use_id: `t${i}-${k}`, tool: 'Read', input: { file_path: `/r/${'cartella/'.repeat(20)}${i}-${k}.ts` } })),
    }))
    const out = answer(ask({ range: [1, 20] }), archive(crowded))
    expect(bytes(out) <= MAX_OUTPUT_BYTES).toBe(true)
    expect(out.startsWith('Warning: this answer was cut at 48 KB.')).toBe(true)
  })

  test('un archivio vuoto e i parametri non usati sono detti', () => {
    expect(answer(ask({ query: 'x' }), archive([]))).toBe('The archive of this session is empty: vcc-compact has not compacted it, so nothing is missing from the conversation.')
    expect(answer(ask({ expand: [6], query: 'ttl' }), archive(talk())).startsWith('Ignored: query (expand runs alone: send the rest in another call).\n\nExpanded #6:')).toBe(true)
  })
})

describe('vcc-compact: vcc_recall legge l\'archivio', () => {
  /** Quattro segmenti da cento voci, e l'elenco dei file letti. */
  function shelf(): Shelf & { read_: string[] } {
    const files = new Map<string, string>()
    for (let s = 0; s < 4; s++) {
      const from = s * 100 + 1
      const lines = Array.from({ length: 100 }, (_, i) => JSON.stringify(said(from + i, 'user', `nota ${from + i} sul deploy`)))
      files.set(`/a/s/${String(from).padStart(8, '0')}-${String(from + 99).padStart(8, '0')}.jsonl`, `${lines.join('\n')}\n`)
    }
    const read_: string[] = []
    return {
      read_,
      list: async dir => [...files.keys()].filter(p => p.startsWith(`${dir}/`)).map(p => p.slice(dir.length + 1)),
      read: async path => {
        read_.push(path.slice(-23, -6))
        return files.get(path)!
      },
    }
  }

  test('un intervallo e un testo intero leggono i soli segmenti vicini; una ricerca li legge tutti', async () => {
    let s = shelf()
    expect((await recall(s, '/a/s', { range: [320, 325] })).startsWith('Range #320..#325 (6 messages):\n\n#320 [user] nota 320 sul deploy')).toBe(true)
    expect(s.read_).toEqual(['00000201-00000300', '00000301-00000400'])
    s = shelf()
    expect(await recall(s, '/a/s', { expand: [120] })).toBe('Expanded #120:\n\n#120 [user] nota 120 sul deploy')
    expect(s.read_).toEqual(['00000001-00000100', '00000101-00000200'])
    s = shelf()
    expect((await recall(s, '/a/s', { query: 'nota 377' })).includes('#377 [user] nota 377 sul deploy')).toBe(true)
    expect(s.read_.length).toBe(4)
  })

  test('i limiti dell\'archivio vengono dai nomi dei file, anche se la richiesta ne legge una parte', async () => {
    expect(await recall(shelf(), '/a/s', { range: [900, 950] })).toBe('No messages #900..#950 in the archive: it holds #1..#400. Messages after the last compaction are still in the conversation.')
    expect(await recall(shelf(), '/a/s', { expand: [401] })).toBe('Not in the archive: #401 (it holds #1..#400; messages after the last compaction are still in the conversation).')
  })

  test('una richiesta che non si legge non tocca il disco; una sessione senza archivio lo dice', async () => {
    const s = shelf()
    expect((await recall(s, '/a/s', { page: 2 })).startsWith('vcc_recall did not run: nothing was asked.')).toBe(true)
    expect(s.read_).toEqual([])
    expect((await recall(s, '/a/altra', { query: 'deploy' })).startsWith('The archive of this session is empty')).toBe(true)
  })
})
