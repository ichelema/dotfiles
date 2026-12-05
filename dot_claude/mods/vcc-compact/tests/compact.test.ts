// Run with: claude plugin test <cartella della mod>
import { describe, expect, test } from 'claude-code/testing'
import type { SessionCompactInput, SessionCompactResult, SessionMessage } from 'claude-code'
import { number } from '../hooks/archive'
import { compact, RESUME_NOTE, type Deps } from '../hooks/compact'
import { SUMMARY_MARK } from '../hooks/cut'
import { bindingOf, OUTLINE } from '../hooks/handoff'
import { MAX_BINDING_CHARS, parse } from '../hooks/summary'

let n = 0
const handle = () => `h${++n}`
type Use = [id: string, tool: string, input: Record<string, unknown>]
const user = (text: string): SessionMessage => ({ role: 'user', text, toolUses: [], handle: handle() })
const bot = (text: string, ...uses: Use[]): SessionMessage => ({ role: 'assistant', text, toolUses: uses.map(([tool_use_id, tool, input]) => ({ tool_use_id, tool, input })), handle: handle() })
const result = (id: string, text = 'ok'): SessionMessage => ({ role: 'user', text: '', toolUses: [], toolResults: [{ tool_use_id: id, text, isError: false }], handle: handle() })
/** Un turno finito: il prompt, una lettura, la risposta. */
const turn = (i: number): SessionMessage[] => [user(`richiesta numero ${i}`), bot('', [`t${i}`, 'Read', { file_path: `/r/f${i}.ts` }]), result(`t${i}`), bot(`risposta ${i}`)]
const three = () => [1, 2, 3].flatMap(turn)
/** Un turno in corso: il prompt e `steps` letture, ognuna con un risultato di `tokens` token stimati. */
const running = (steps: number, tokens: number): SessionMessage[] => [
  user('prompt lungo del turno in corso'),
  ...Array.from({ length: steps }, (_, i) => [bot('', [`s${i}`, 'Read', { file_path: `/r/s${i}.ts` }]), result(`s${i}`, 'x'.repeat(tokens * 4))]).flat(),
]

const HANDOFF = '1. GOAL: finire il lavoro.\n5. NEXT STEP: lanciare i test.'
const CORE = 'This session is being continued from a previous conversation.\n\nSummary:\n1. Primary Request and Intent: …'
const NOTE_ONLY = `${SUMMARY_MARK} Summary of the earlier part of this conversation, which is no longer in the context.`

/** Dipendenze finte, che ricordano come sono state usate. L'archivio numera come una cartella vera. */
function fake(over: Partial<Deps> = {}) {
  const seen = { prompts: [] as string[], archived: [] as SessionMessage[][], notes: [] as string[], logs: [] as string[], api: 0, real: 0 }
  let last = 0
  const deps: Deps = {
    handoff: async prompt => {
      seen.prompts.push(prompt)
      return HANDOFF
    },
    archive: async (gone, after) => {
      seen.archived.push([...gone])
      const entries = number(gone, Math.max(last, after) + 1)
      last = entries.at(-1)?.n ?? last
      return { dir: '/cfg/vcc-compact/s1', entries }
    },
    note: async text => {
      seen.notes.push(text)
    },
    api: async () => {
      seen.api++
      return []
    },
    real: async () => {
      seen.real++
      return undefined
    },
    read: async path => {
      throw new Error(`nessun file finto per ${path}`)
    },
    log: text => {
      seen.logs.push(text)
    },
    ...over,
  }
  return { deps, seen }
}

/** Il motore finto: riassume ciò che riceve e, come quello vero, tiene col suo handle l'ultima risposta. */
function engine(answer?: SessionCompactResult) {
  const calls: SessionCompactInput[] = []
  const next = async (e: SessionCompactInput): Promise<SessionCompactResult> => {
    calls.push(e)
    const last = e.messages.at(-1)
    return answer ?? { messages: [{ role: 'user', text: CORE, toolUses: [], handle: 'core' }, ...(last?.role === 'assistant' ? [last] : [])], tokensBefore: 900, tokensAfter: 100 }
  }
  return { next, calls }
}
const done = (r: SessionCompactResult) => {
  if (r.skip !== undefined) throw new Error(`rifiutata: ${r.skip}`)
  return r
}
const silent = async () => undefined

describe('vcc-compact: il racconto del riassunto', () => {
  test('quando la copia della sessione risponde, il racconto è il suo passaggio di consegne e il motore non riassume', async () => {
    const all = three()
    const { deps, seen } = fake()
    const { next, calls } = engine()
    const r = done(await compact(deps, { trigger: 'manual', instructions: 'keep:1 tieni il piano', messages: all }, next))
    expect(calls.length).toBe(0)
    const [summary, reply, ...tail] = r.messages
    expect(summary!.text.startsWith(`${SUMMARY_MARK} Summary of the earlier part`)).toBe(true)
    expect(summary!.text.endsWith(`\n\n---\n\n${HANDOFF}`)).toBe(true)
    expect(summary!.text.split('\n')[0]!.includes('/cfg/vcc-compact/s1')).toBe(true)
    expect([summary!.role, summary!.handle]).toEqual(['user', undefined])
    // l'ultima risposta della testa resta dopo il riassunto, ricostruita, e non è archiviata finché resta
    expect(reply).toEqual({ role: 'assistant', text: 'risposta 2', toolUses: [] })
    expect(seen.archived).toEqual([all.slice(0, 7)])
    expect(tail.map(m => m.text)).toEqual(['richiesta numero 3', '', '', 'risposta 3'])
    expect(tail.every(m => m.handle === undefined)).toBe(true)
    const s = parse(summary!.text)
    expect(s.userMessages).toEqual(['richiesta numero 1', 'richiesta numero 2'])
    expect(s.read.items).toEqual(['/r/f1.ts', '/r/f2.ts'])
    expect(s.transcript.items.at(-1)).toBe('* Read "/r/f2.ts" (#6)')
    expect([r.tokensBefore, r.tokensAfter]).toEqual([undefined, undefined])
    expect(seen.notes).toEqual([])
  })

  test('la domanda porta la scaletta, dice cosa resta dopo e cosa la persona vuole evidenziato', async () => {
    const { deps, seen } = fake()
    await compact(deps, { trigger: 'manual', instructions: 'keep:1 tieni il piano', messages: three() }, engine().next)
    const [prompt, ...more] = seen.prompts
    expect(more).toEqual([])
    expect(OUTLINE.every(line => prompt!.includes(line))).toBe(true)
    expect(prompt!.includes('end with a line "BINDING FILES:" and under it one line per file')).toBe(true)
    expect(prompt!.includes('begins «richiesta numero 3» onward stays, word for word')).toBe(true)
    expect(prompt!.endsWith('When compacting, the user asked to stress: tieni il piano')).toBe(true)
    const all = fake()
    await compact(all.deps, { trigger: 'manual', instructions: 'keep:0', messages: three() }, engine().next)
    expect(all.seen.prompts[0]!.includes('at most your last reply stays after the handoff')).toBe(true)
    expect(all.seen.prompts[0]!.includes('asked to stress')).toBe(false)
  })

  test('quando la copia non risponde riassume il motore: la sola testa, con ciò che va evidenziato', async () => {
    const all = three()
    const { deps, seen } = fake({ handoff: silent })
    const { next, calls } = engine()
    const r = done(await compact(deps, { trigger: 'manual', instructions: 'keep:1 tieni il piano', messages: all }, next))
    expect(calls.map(c => [c.trigger, c.instructions, c.messages])).toEqual([['manual', 'tieni il piano', all.slice(0, 8)]])
    const [summary, reply, ...tail] = r.messages
    expect(summary!.text.startsWith(SUMMARY_MARK) && summary!.text.endsWith(`\n\n---\n\n${CORE}`)).toBe(true)
    expect(summary!.handle).toBe(undefined)
    expect(reply).toEqual({ role: 'assistant', text: 'risposta 2', toolUses: [] })
    expect(seen.archived).toEqual([all.slice(0, 7)])
    expect(tail.map(m => m.text)).toEqual(['richiesta numero 3', '', '', 'risposta 3'])
    expect(parse(summary!.text).userMessages).toEqual(['richiesta numero 1', 'richiesta numero 2'])
    // la misura dopo il riassunto del motore non conta la coda: non torna
    expect([r.tokensBefore, r.tokensAfter]).toEqual([900, undefined])
    const plain = engine()
    await compact(fake({ handoff: silent }).deps, { trigger: 'manual', instructions: 'keep:1', messages: three() }, plain.next)
    expect('instructions' in plain.calls[0]!).toBe(false)
  })

  test('una copia che fallisce o risponde vuoto vale come una che non risponde', async () => {
    const broken = fake({
      handoff: async () => {
        throw new Error('rete')
      },
    })
    const first = engine()
    const r = done(await compact(broken.deps, { trigger: 'manual', instructions: 'keep:1', messages: three() }, first.next))
    expect(first.calls.length).toBe(1)
    expect(r.messages[0]!.text.endsWith(CORE)).toBe(true)
    expect(broken.seen.logs.some(l => l.includes('passaggio di consegne non scritto') && l.includes('rete'))).toBe(true)
    const second = engine()
    const blank = done(await compact(fake({ handoff: async () => '  \n ' }).deps, { trigger: 'manual', instructions: 'keep:1', messages: three() }, second.next))
    expect(second.calls.length).toBe(1)
    expect(blank.messages[0]!.text.endsWith(CORE)).toBe(true)
  })

  test('se anche il motore rifiuta, la compattazione è rifiutata e niente è archiviato', async () => {
    const { deps, seen } = fake({ handoff: silent })
    const r = await compact(deps, { trigger: 'manual', instructions: 'keep:1', messages: three() }, engine({ skip: 'bloccata da un hook' }).next)
    expect(r.skip).toBe('bloccata da un hook')
    expect(seen.archived).toEqual([])
  })

  test('ciò che non è della mod non chiede il passaggio di consegne', async () => {
    const { deps, seen } = fake()
    const { next, calls } = engine()
    const sub: SessionCompactInput = { trigger: 'auto', agentId: 'a1', messages: three() }
    await compact(deps, sub, next)
    expect(calls).toEqual([sub])
    expect((await compact(deps, { trigger: 'precompute', messages: three() }, next)).skip !== undefined).toBe(true)
    // senza keep tre turni piccoli stanno tutti nella coda: niente da compattare
    expect((await compact(deps, { trigger: 'manual', messages: three() }, next)).skip !== undefined).toBe(true)
    expect([calls.length, seen.prompts.length, seen.archived.length]).toEqual([1, 0, 0])
  })
})

describe('vcc-compact: i comandi slash della coda', () => {
  const COMMAND = '<command-message>lavora</command-message>\n<command-name>/lavora</command-name>\n<command-args>ICH-1</command-args>'
  const withCommand = () => [...turn(1), user(COMMAND), bot('fatto')]
  const commandOf = (r: SessionCompactResult) => done(r).messages.find(m => m.text.startsWith('<command-message>'))!.text

  test('un comando slash che resta in coda riprende le sue istruzioni dalla forma API', async () => {
    const { deps, seen } = fake({
      api: async () => [
        { role: 'user', content: [{ type: 'text', text: 'richiesta numero 1' }] },
        { role: 'assistant', content: [{ type: 'text', text: 'risposta 1' }] },
        { role: 'user', content: [{ type: 'text', text: `${COMMAND}\n` }, { type: 'text', text: 'ISTRUZIONI DEL COMANDO' }] },
        { role: 'assistant', content: [{ type: 'text', text: 'fatto' }] },
      ],
    })
    const r = await compact(deps, { trigger: 'manual', instructions: 'keep:1', messages: withCommand() }, engine().next)
    expect(commandOf(r)).toBe(`${COMMAND}\nISTRUZIONI DEL COMANDO`)
    expect(seen.logs).toEqual([])
  })

  test('senza comandi in coda la forma API non si legge', async () => {
    const { deps, seen } = fake()
    await compact(deps, { trigger: 'manual', instructions: 'keep:1', messages: three() }, engine().next)
    expect(seen.api).toBe(0)
    await compact(deps, { trigger: 'manual', instructions: 'keep:1', messages: withCommand() }, engine().next)
    expect(seen.api).toBe(1)
  })

  test('se la forma API non si legge il comando resta com\'è e la compattazione va avanti', async () => {
    const { deps, seen } = fake({
      api: async () => {
        throw new Error('negata')
      },
    })
    const r = await compact(deps, { trigger: 'manual', instructions: 'keep:1', messages: withCommand() }, engine().next)
    expect(commandOf(r)).toBe(COMMAND)
    expect(seen.logs).toEqual(['istruzioni dei comandi slash non rilette: Error: negata'])
  })
})

describe('vcc-compact: la stima dei token', () => {
  /** Dieci turni da 2000 token stimati: a stima stanno tutti nella coda. */
  const ten = () => Array.from({ length: 10 }, (_, i) => [user(`richiesta numero ${i + 1}`), bot('x'.repeat(8000))]).flat()
  /** Una forma API di 250 token stimati prima dell'ultima risposta, e il conteggio vero che ne vale il doppio. */
  const doubled = (over: Partial<Deps> = {}) => {
    let reads = 0
    const f = fake({
      real: async () => 500,
      api: async () => {
        reads++
        return [{ role: 'user', content: [{ type: 'text', text: 'x'.repeat(1000) }] }, { role: 'assistant', content: [{ type: 'text', text: 'ok' }] }]
      },
      ...over,
    })
    return { ...f, reads: () => reads }
  }
  const firstKept = (r: SessionCompactResult) => done(r).messages.find(m => m.text.startsWith('richiesta'))?.text

  test('senza keep il taglio conta i token veri: ciò che a stima stava nella coda esce', async () => {
    expect((await compact(fake().deps, { trigger: 'manual', messages: ten() }, engine().next)).skip !== undefined).toBe(true)
    const { deps, seen, reads } = doubled()
    const r = await compact(deps, { trigger: 'manual', messages: ten() }, engine().next)
    expect(firstKept(r)).toBe('richiesta numero 5')
    expect([reads(), seen.logs]).toEqual([1, []])
  })

  test('con keep:N, e per ciò che la mod non compatta, il conteggio non si legge', async () => {
    const { deps, seen } = fake()
    const { next } = engine()
    await compact(deps, { trigger: 'manual', instructions: 'keep:1', messages: three() }, next)
    await compact(deps, { trigger: 'auto', agentId: 'a1', messages: three() }, next)
    await compact(deps, { trigger: 'precompute', messages: three() }, next)
    expect([seen.real, seen.api]).toEqual([0, 0])
    // senza conteggio la forma API non serve
    await compact(deps, { trigger: 'manual', messages: three() }, next)
    expect([seen.real, seen.api]).toEqual([1, 0])
  })

  test('se il conteggio non si legge il taglio usa la stima com\'è', async () => {
    const { deps, seen } = doubled({
      real: async () => {
        throw new Error('negato')
      },
    })
    expect((await compact(deps, { trigger: 'manual', messages: ten() }, engine().next)).skip !== undefined).toBe(true)
    expect(seen.logs).toEqual(['stima dei token non calibrata: Error: negato'])
  })

  test('la forma API si legge una volta sola quando serve alla scala e a un comando della coda', async () => {
    const COMMAND = '<command-message>lavora</command-message>\n<command-name>/lavora</command-name>'
    const { deps, reads } = doubled()
    const r = await compact(deps, { trigger: 'manual', messages: [...ten(), user(COMMAND), bot('fatto')] }, engine().next)
    expect(done(r).messages.some(m => m.text === COMMAND)).toBe(true)
    expect(reads()).toBe(1)
  })
})

describe('vcc-compact: i file di regole', () => {
  const RULES = '# Regole\n1. Prima la spec, poi il fix.\n2. Mai toccare master.'
  /** Un passaggio di consegne che chiude con l'elenco dei file di regole. */
  const naming = (...lines: string[]) => async () => `${HANDOFF}\n\nBINDING FILES:\n${lines.join('\n')}`
  /** Il disco finto: i file che ci sono, e quelli che la mod ha letto. */
  const disk = (files: Record<string, string>) => {
    const opened: string[] = []
    const read = async (path: string) => {
      opened.push(path)
      if (!(path in files)) throw new Error('ENOENT')
      return files[path]!
    }
    return { read, opened }
  }
  const blocks = (text: string) => text.split('\n').filter(l => l.startsWith('[Binding File] ')).map(l => l.slice(15))

  test('un file di regole letto nella testa torna nel riassunto col testo che ha adesso, e l\'elenco esce dal racconto', async () => {
    const { deps, seen } = fake({ handoff: naming('- /r/f1.ts'), read: disk({ '/r/f1.ts': `${RULES}\n` }).read })
    const r = done(await compact(deps, { trigger: 'manual', instructions: 'keep:1', messages: three() }, engine().next))
    const text = r.messages[0]!.text
    expect(parse(text).binding).toEqual(['/r/f1.ts'])
    expect(text.includes('\n- /r/f1.ts\n\n[User Messages]\n')).toBe(true)
    expect(text.endsWith(`\n\n---\n\n[Binding File] /r/f1.ts\n${RULES}\n\n---\n\n${HANDOFF}`)).toBe(true)
    expect(text.includes('BINDING FILES')).toBe(false)
    expect(seen.logs).toEqual([])
  })

  test('vale solo un file che la testa ha letto: non uno della coda, non uno che il modello nomina soltanto, non una lettura negata', async () => {
    const { read, opened } = disk({ '/r/f2.ts': RULES, '/r/f3.ts': RULES, '/etc/passwd': 'root', '/r/segreto.ts': 'chiave' })
    const denied: SessionMessage[] = [
      user('richiesta numero 0'),
      bot('', ['d1', 'Read', { file_path: '/r/segreto.ts' }]),
      { ...result('d1'), toolResults: [{ tool_use_id: 'd1', text: 'Permission to use Read has been denied.', isError: true }] },
      bot('lettura negata'),
    ]
    const { deps } = fake({ handoff: naming('- /r/f3.ts', '- /etc/passwd', '- /r/segreto.ts', '- `/r/f2.ts` (le convenzioni)'), read })
    const r = done(await compact(deps, { trigger: 'manual', instructions: 'keep:1', messages: [...denied, ...three()] }, engine().next))
    expect(parse(r.messages[0]!.text).binding).toEqual(['/r/f2.ts'])
    expect(opened).toEqual(['/r/f2.ts'])
  })

  test('un file che non si legge, o che non sta nei tetti, resta nell\'elenco con la riga che dice di rileggerlo', async () => {
    // sette turni: la testa ne ha letti sei. f2 manca dal disco, f3 è più grande del tetto, f6 è il quarto che ci starebbe
    const { read } = disk({ '/r/f1.ts': RULES, '/r/f3.ts': 'x'.repeat(MAX_BINDING_CHARS), '/r/f4.ts': 'quarto', '/r/f5.ts': 'quinto', '/r/f6.ts': 'sesto' })
    const { deps, seen } = fake({ handoff: naming(...[1, 2, 3, 4, 5, 6].map(i => `- /r/f${i}.ts`)), read })
    const r = done(await compact(deps, { trigger: 'manual', instructions: 'keep:1', messages: [1, 2, 3, 4, 5, 6, 7].flatMap(turn) }, engine().next))
    const text = r.messages[0]!.text
    expect(parse(text).binding).toEqual([1, 2, 3, 4, 5, 6].map(i => `/r/f${i}.ts`))
    expect(blocks(text)).toEqual(['/r/f1.ts', '/r/f4.ts', '/r/f5.ts'])
    for (const i of [2, 3, 6]) expect(text.includes(`\n- /r/f${i}.ts (not attached: read it again in full before you act on it)\n`), `f${i}`).toBe(true)
    for (const i of [1, 4, 5]) expect(text.includes(`\n- /r/f${i}.ts\n`), `f${i}`).toBe(true)
    expect(seen.logs).toEqual(['file di regole non riletto (/r/f2.ts): Error: ENOENT'])
  })

  test('alla compattazione dopo i file di regole restano, anche se nessuno li nomina più, col testo di quel momento', async () => {
    const files = { '/r/f1.ts': RULES }
    const first = done(await compact(fake({ handoff: naming('- /r/f1.ts'), read: disk(files).read }).deps, { trigger: 'manual', instructions: 'keep:1', messages: three() }, engine().next))
    const after = [...first.messages.map(m => ({ ...m, handle: handle() })), ...turn(4)]
    files['/r/f1.ts'] = `${RULES}\n3. Una regola nuova.`
    // racconta il motore, che un elenco non lo scrive
    const second = done(await compact(fake({ handoff: silent, read: disk(files).read }).deps, { trigger: 'manual', instructions: 'keep:1', messages: after }, engine().next))
    const text = second.messages[0]!.text
    expect(parse(text).binding).toEqual(['/r/f1.ts'])
    expect(blocks(text)).toEqual(['/r/f1.ts'])
    expect(text.includes('\n3. Una regola nuova.\n\n---\n\n')).toBe(true)
    expect(text.endsWith(CORE)).toBe(true)
  })

  test('bindingOf toglie l\'elenco dal racconto comunque sia scritto, e tiene solo i file noti', () => {
    const known = ['/r/regole.md', '/r/regole.md.bak', '/r/con spazi/piano.md']
    expect(bindingOf(`${HANDOFF}\n\n## BINDING FILES\n\n1. \`/r/con spazi/piano.md\`: il piano\n* /r/regole.md.bak\n- /altro/file.md\n\nCoda del racconto.`, known))
      .toEqual({ narrative: `${HANDOFF}\n\nCoda del racconto.`, paths: ['/r/con spazi/piano.md', '/r/regole.md.bak'] })
    expect(bindingOf(HANDOFF, known)).toEqual({ narrative: HANDOFF, paths: [] })
    expect(bindingOf(`${HANDOFF}\nBINDING FILES: nothing`, known)).toEqual({ narrative: HANDOFF, paths: [] })
    expect(bindingOf(`${HANDOFF}\n**BINDING FILES:** /r/regole.md`, known)).toEqual({ narrative: HANDOFF, paths: ['/r/regole.md'] })
    // un elenco scritto prima della fine non si porta via le sezioni numerate che lo seguono
    expect(bindingOf('1. GOAL: x\nBINDING FILES:\n- /r/regole.md\n10. VERIFY: bun test /r', known)).toEqual({ narrative: '1. GOAL: x\n10. VERIFY: bun test /r', paths: ['/r/regole.md'] })
  })
})

describe('vcc-compact: la compattazione a metà turno', () => {
  test('lascia al modello la nota di ripresa, chiunque scriva il racconto', async () => {
    for (const handoff of [undefined, silent]) {
      const { deps, seen } = fake(handoff ? { handoff } : {})
      const { next, calls } = engine()
      const r = done(await compact(deps, { trigger: 'auto', messages: running(40, 1000) }, next))
      expect(calls.length).toBe(handoff ? 1 : 0)
      expect(seen.notes).toEqual([RESUME_NOTE])
      expect(r.messages[0]!.text.startsWith(SUMMARY_MARK)).toBe(true)
      // la testa finisce con un risultato: dopo il riassunto viene subito la coda, che riprende da una chiamata
      expect([r.messages[1]!.role, r.messages[1]!.toolUses.length]).toEqual(['assistant', 1])
      expect(r.messages.at(-1)!.toolResults?.length).toBe(1)
    }
  })

  const COMMAND = '<command-message>lavora</command-message>\n<command-name>/lavora</command-name>\n<command-args>ICH-1</command-args>'

  test('a metà di un turno aperto da un comando slash il comando resta davanti alla coda, con le sue istruzioni', async () => {
    const { deps, seen } = fake({
      api: async () => [
        { role: 'user', content: [{ type: 'text', text: `${COMMAND}\n` }, { type: 'text', text: 'ISTRUZIONI DEL COMANDO' }] },
        { role: 'assistant', content: [{ type: 'text', text: 'ok' }] },
      ],
    })
    const r = done(await compact(deps, { trigger: 'auto', messages: [...turn(1), user(COMMAND), ...running(40, 1000).slice(1)] }, engine().next))
    expect(r.messages[0]!.text.startsWith(SUMMARY_MARK)).toBe(true)
    expect(r.messages[1]).toEqual({ role: 'user', text: `${COMMAND}\nISTRUZIONI DEL COMANDO`, toolUses: [] })
    expect([r.messages[2]!.role, r.messages[2]!.toolUses.length]).toEqual(['assistant', 1])
    // il comando non è uscito dal contesto: non è archiviato, e chi scrive il racconto sa che resta
    expect(seen.archived[0]!.some(m => m.text === COMMAND)).toBe(false)
    expect(seen.prompts[0]!.includes('The command that opened that turn, «/lavora ICH-1», stays as well, with its full instructions: do not copy them out.')).toBe(true)
    expect(seen.notes).toEqual([RESUME_NOTE])

    // alla compattazione dopo, ancora dentro lo stesso turno, il comando resta una volta sola con le istruzioni che ha già
    const more = Array.from({ length: 40 }, (_, i) => [bot('', [`n${i}`, 'Read', { file_path: `/r/n${i}.ts` }]), result(`n${i}`, 'x'.repeat(4000))]).flat()
    const second = fake({ api: async () => [] })
    const again = done(await compact(second.deps, { trigger: 'auto', messages: [...r.messages.map(m => ({ ...m, handle: handle() })), ...more] }, engine().next))
    expect(again.messages[1]!.text).toBe(`${COMMAND}\nISTRUZIONI DEL COMANDO`)
    expect(again.messages.filter(m => m.text.includes('<command-message>')).length).toBe(1)
    expect(second.seen.archived[0]!.some(m => m.text.includes('<command-message>'))).toBe(false)
  })

  test('il comando prende il suo posto dalla coda; se non c\'è posto nemmeno togliendo passi, non resta', async () => {
    const steps = running(40, 1000).slice(1)
    const typed = done(await compact(fake().deps, { trigger: 'auto', messages: [user('prompt lungo del turno in corso'), ...steps] }, engine().next))
    const size = (list: readonly SessionMessage[]) => list.reduce((sum, m) => sum + m.text.length + (m.toolResults ?? []).reduce((s, r) => s + r.text.length, 0), 0)
    const withText = (chars: number) => fake({
      api: async () => [{ role: 'user', content: [{ type: 'text', text: COMMAND }, { type: 'text', text: 'i'.repeat(chars) }] }, { role: 'assistant', content: [{ type: 'text', text: 'ok' }] }],
    })
    // 8 KB di istruzioni: restano col comando, e ciò che resta dopo il riassunto non pesa più che senza comando
    const fits = withText(8000)
    const kept = done(await compact(fits.deps, { trigger: 'auto', messages: [user(COMMAND), ...steps] }, engine().next))
    expect(kept.messages[1]!.text.length).toBe(COMMAND.length + 1 + 8000)
    expect(size(kept.messages.slice(1)) <= size(typed.messages.slice(1))).toBe(true)
    expect(kept.messages.length < typed.messages.length).toBe(true)
    // 80 KB, più della coda intera: la compattazione è quella di un turno aperto da un prompt
    const over = withText(80_000)
    const lost = done(await compact(over.deps, { trigger: 'auto', messages: [user(COMMAND), ...steps] }, engine().next))
    expect(lost.messages.some(m => m.text.includes('<command-message>'))).toBe(false)
    expect(lost.messages.length).toBe(typed.messages.length)
    expect(over.seen.prompts[0]!.includes('The command that opened that turn')).toBe(false)
    expect(over.seen.archived[0]!.some(m => m.text === COMMAND)).toBe(true)
  })

  test('la domanda dice quante chiamate del turno in corso restano', async () => {
    const { deps, seen } = fake()
    const r = done(await compact(deps, { trigger: 'auto', messages: running(40, 1000) }, engine().next))
    const calls = r.messages.slice(1).reduce((sum, m) => sum + m.toolUses.length, 0)
    expect(calls > 1 && calls < 40).toBe(true)
    expect(seen.prompts[0]!.includes(`The last ${calls} tool calls of the turn in progress stay with their results`)).toBe(true)
  })

  test('se l\'ultimo passo è troppo grande per restare esce tutto, e racconta il motore, che lo vede', async () => {
    const all = running(2, 15_000)
    const { deps, seen } = fake()
    const { next, calls } = engine()
    const r = done(await compact(deps, { trigger: 'auto', messages: all }, next))
    expect(seen.prompts).toEqual([])
    expect(calls.map(c => c.messages)).toEqual([all])
    expect(r.messages.length).toBe(1)
    expect(r.messages[0]!.text.startsWith(SUMMARY_MARK) && r.messages[0]!.text.endsWith(CORE)).toBe(true)
    expect(parse(r.messages[0]!.text).read.items).toEqual(['/r/s0.ts', '/r/s1.ts'])
    expect(seen.archived).toEqual([all])
    expect(seen.notes).toEqual([])
    // il motore vero tiene da sé l'ultimo passo dopo il suo riassunto: resta, non è archiviato, e da lì si riprende
    const again = fake()
    const core: SessionMessage = { role: 'user', text: CORE, toolUses: [], handle: 'core' }
    const kept = done(await compact(again.deps, { trigger: 'auto', messages: all }, engine({ messages: [core, ...all.slice(-2)] }).next))
    expect(kept.messages.slice(1).map(m => [m.role, m.toolUses.length, m.toolResults?.length ?? 0])).toEqual([['assistant', 1, 0], ['user', 0, 1]])
    expect(again.seen.archived).toEqual([all.slice(0, -2)])
    expect(parse(kept.messages[0]!.text).read.items).toEqual(['/r/s0.ts'])
    expect(again.seen.notes).toEqual([RESUME_NOTE])
  })

  test('una nota che non si lascia non ferma la compattazione', async () => {
    const { deps, seen } = fake({
      note: async () => {
        throw new Error('rifiutata')
      },
    })
    const r = done(await compact(deps, { trigger: 'auto', messages: running(40, 1000) }, engine().next))
    expect(r.messages[0]!.text.endsWith(HANDOFF)).toBe(true)
    expect(seen.logs.some(l => l.includes('nota di ripresa non lasciata'))).toBe(true)
  })
})

describe('vcc-compact: quando qualcosa non si scrive', () => {
  test('senza archivio il riassunto resta, e non nomina né la cartella né i numeri', async () => {
    const { deps } = fake({ archive: silent })
    const r = done(await compact(deps, { trigger: 'manual', instructions: 'keep:1', messages: three() }, engine().next))
    const text = r.messages[0]!.text
    expect(text.split('\n')[0]).toBe(NOTE_ONLY)
    expect(parse(text).transcript.items).toEqual(['[user] richiesta numero 1', '* Read "/r/f1.ts"', '[assistant] risposta 1', '[user] richiesta numero 2', '* Read "/r/f2.ts"'])
    expect(text.endsWith(HANDOFF)).toBe(true)
  })

  test('se le sezioni non si scrivono resta il racconto: il passaggio di consegne, o il riassunto del motore com\'è', async () => {
    const archive = async () => {
      throw new Error('disco')
    }
    const ours = fake({ archive })
    const r = done(await compact(ours.deps, { trigger: 'manual', instructions: 'keep:1', messages: three() }, engine().next))
    expect(r.messages[0]).toEqual({ role: 'user', text: `${NOTE_ONLY}\n\n${HANDOFF}`, toolUses: [] })
    expect(r.messages.slice(1).map(m => m.text)).toEqual(['risposta 2', 'richiesta numero 3', '', '', 'risposta 3'])
    expect(ours.seen.logs.some(l => l.includes('sezioni del riassunto non scritte') && l.includes('disco'))).toBe(true)
    const core = done(await compact(fake({ archive, handoff: silent }).deps, { trigger: 'manual', instructions: 'keep:1', messages: three() }, engine().next))
    expect(core.messages[0]).toEqual({ role: 'user', text: CORE, toolUses: [], handle: 'core' })
    expect(core.messages.slice(1).map(m => m.text)).toEqual(['risposta 2', 'richiesta numero 3', '', '', 'risposta 3'])
  })
})

describe('vcc-compact: due compattazioni di fila', () => {
  test('la seconda fonde le sezioni con quelle della prima, continua i numeri e tiene un racconto solo', async () => {
    const { deps, seen } = fake()
    const first = done(await compact(deps, { trigger: 'manual', instructions: 'keep:1', messages: three() }, engine().next))
    // la conversazione com'è dopo: il motore rimette un handle a ogni messaggio, poi arriva un quarto turno
    const after = [...first.messages.map(m => ({ ...m, handle: handle() })), ...turn(4)]
    const second = done(await compact(deps, { trigger: 'manual', instructions: 'keep:1', messages: after }, engine().next))
    expect(second.messages.map(m => m.text).slice(1)).toEqual(['risposta 3', 'richiesta numero 4', '', '', 'risposta 4'])
    // escono la risposta rimasta dopo il primo riassunto e il terzo turno, meno la sua risposta, che resta
    expect(seen.archived[1]!.map(m => m.text)).toEqual([first.messages[0]!.text, 'risposta 2', 'richiesta numero 3', '', ''])
    const text = second.messages[0]!.text
    const s = parse(text)
    expect(s.userMessages).toEqual(['richiesta numero 1', 'richiesta numero 2', 'richiesta numero 3'])
    expect(s.read.items).toEqual(['/r/f1.ts', '/r/f2.ts', '/r/f3.ts'])
    expect(s.transcript.items).toEqual([
      '[user] richiesta numero 1 (#1)',
      '* Read "/r/f1.ts" (#2)',
      '[assistant] risposta 1 (#4)',
      '[user] richiesta numero 2 (#5)',
      '* Read "/r/f2.ts" (#6)',
      '[assistant] risposta 2 (#8)',
      '[user] richiesta numero 3 (#9)',
      '* Read "/r/f3.ts" (#10)',
    ])
    expect(text.split(SUMMARY_MARK).length).toBe(2)
    expect(text.split(HANDOFF).length).toBe(2)
  })
})
