// Run with: claude plugin test <cartella della mod>
import { describe, expect, test } from 'claude-code/testing'
import type { SessionMessage } from 'claude-code'
import { number, RECALL_TOOL } from '../hooks/archive'
import { SUMMARY_MARK } from '../hooks/cut'
import { compose, empty, extract, lastRef, MAX_COMMITS, MAX_FILES, MAX_TOOLS_PER_STEP, MAX_TRANSCRIPT_CHARS, MAX_TRANSCRIPT_LINES, MAX_USER_MESSAGES, merge, parse, render, type Sections } from '../hooks/summary'

type Use = [id: string, tool: string, input: Record<string, unknown>]
const user = (text: string): SessionMessage => ({ role: 'user', text, toolUses: [] })
const bot = (text: string, ...uses: Use[]): SessionMessage => ({ role: 'assistant', text, toolUses: uses.map(([tool_use_id, tool, input]) => ({ tool_use_id, tool, input })) })
const result = (id: string, text = 'ok', isError = false): SessionMessage => ({ role: 'user', text: '', toolUses: [], toolResults: [{ tool_use_id: id, text, isError }] })
/** Una chiamata tool e il suo risultato. */
const call = (id: string, tool: string, input: Record<string, unknown>, out = 'ok', isError = false): SessionMessage[] => [bot('', [id, tool, input]), result(id, out, isError)]
const bash = (id: string, command: string, out = '', isError = false) => call(id, 'Bash', { command }, out, isError)
/** Le sezioni di una testa, numerata da `first`, coi tetti. */
const of = (messages: SessionMessage[], first = 1, refs = true) => extract(number(messages, first), refs)
const capped = (messages: SessionMessage[]) => merge(empty(), of(messages))
const dupes = (list: string[]) => list.filter((x, i) => list.indexOf(x) !== i)

describe('vcc-compact: i file toccati', () => {
  test('un file sta in una categoria sola: creato, modificato o letto', () => {
    const s = of([
      ...call('t1', 'Read', { file_path: '/r/a.ts' }),
      ...call('t2', 'Edit', { file_path: '/r/a.ts', old_string: 'x', new_string: 'y' }),
      ...call('t3', 'Write', { file_path: '/r/b.ts', content: '' }, 'File created successfully at: /r/b.ts'),
      ...call('t4', 'Edit', { file_path: '/r/b.ts' }),
      ...call('t5', 'Write', { file_path: '/r/c.ts', content: '' }, 'The file /r/c.ts has been updated successfully.'),
      ...call('t6', 'Read', { file_path: '/r/d.ts' }),
      ...call('t7', 'NotebookEdit', { notebook_path: '/r/e.ipynb' }),
      ...call('t8', 'Read', { file_path: '/r/c.ts' }),
    ])
    expect(s.created.items).toEqual(['/r/b.ts'])
    expect(s.modified.items).toEqual(['/r/a.ts', '/r/e.ipynb', '/r/c.ts'])
    expect(s.read.items).toEqual(['/r/d.ts'])
  })

  test('una chiamata fallita non conta, e nemmeno un tool che non tocca file', () => {
    const s = of([
      ...call('t1', 'Read', { file_path: '/r/manca.ts' }, 'File does not exist.', true),
      ...call('t2', 'Edit', { file_path: '/r/a.ts' }, 'String to replace not found', true),
      ...call('t3', 'Grep', { pattern: 'x', path: '/r' }),
    ])
    expect([s.read.items, s.modified.items, s.created.items]).toEqual([[], [], []])
  })

  test('tetto di 10 per categoria: restano i più recenti, e la riga dice quanti ne sono usciti', () => {
    const s = capped(Array.from({ length: 13 }, (_, i) => call(`t${i}`, 'Read', { file_path: `/r/f${i}.ts` })).flat())
    expect(s.read.items.length).toBe(MAX_FILES)
    expect(s.read.items[0]).toBe('/r/f3.ts')
    expect(s.read.items.at(-1)).toBe('/r/f12.ts')
    expect(s.read.earlier).toBe(3)
    expect(render(s).split('\n')[1]!.startsWith('- Read: (+3 earlier) /r/f3.ts, /r/f4.ts')).toBe(true)
  })
})

describe('vcc-compact: i commit', () => {
  test('legge l\'oggetto da -m, da un heredoc e da -F -, anche con git -C, e l\'hash dall\'uscita', () => {
    const s = of([
      ...bash('t1', 'git add a.ts && git commit -m "feat: uno"', '[master 1a2b3c4] feat: uno\n 1 file changed'),
      ...bash('t2', 'git commit -m "$(cat <<\'EOF\'\nfix: due\n\ncorpo del messaggio\nEOF\n)"', '[master 2b3c4d5] fix: due'),
      ...bash('t3', 'git -C /repo commit -F - <<\'EOF\'\nchore: tre\n\ncorpo\nEOF', '[main 3c4d5e6] chore: tre'),
      ...bash('t4', 'git -C /repo commit -q -m \'docs: quattro\' && git -C /repo push -q'),
      ...bash('t5', 'git -C /repo commit -am "refactor: cinque" && git push', 'To github.com:x/y\n   3c4d5e6..5e6f7a8  master -> master'),
    ])
    expect(s.commits).toEqual(['1a2b3c4: feat: uno', '2b3c4d5: fix: due', '3c4d5e6: chore: tre', 'docs: quattro', '5e6f7a8: refactor: cinque'])
  })

  test('un commit fallito, uno solo nominato e uno senza messaggio non entrano; due in un comando prendono ciascuno il suo hash', () => {
    const s = of([
      ...bash('t1', 'git commit -m "feat: rifiutato"', 'pre-commit hook failed: 1234567 errors', true),
      ...bash('t2', 'git commit -m "feat: a" -- a.ts; git commit -m "feat: b" -- b.ts', '[master aaaaaa1] feat: a\n[master bbbbbb2] feat: b'),
      ...bash('t3', 'echo "poi faccio git commit -m \\"finto\\""', 'poi faccio'),
      ...bash('t4', 'git commit --amend --no-edit', '[master ccccccc3] feat: b'),
    ])
    expect(s.commits).toEqual(['aaaaaa1: feat: a', 'bbbbbb2: feat: b'])
  })

  test('tetto di 8: restano gli ultimi', () => {
    const s = capped(Array.from({ length: 11 }, (_, i) => bash(`t${i}`, `git commit -m "commit ${i}"`, `[master abcdef${i % 10}] commit ${i}`)).flat())
    expect(s.commits.length).toBe(MAX_COMMITS)
    expect(s.commits[0]).toBe('abcdef3: commit 3')
    expect(s.commits.at(-1)).toBe('abcdef0: commit 10')
  })
})

describe('vcc-compact: i messaggi della persona', () => {
  test('tiene le sue parole su una riga: non gli involucri, i comandi locali, le interruzioni, una parola sola che non risponde a niente', () => {
    const s = of([
      user('<system-reminder>\ncontesto di un hook\n</system-reminder>\nsistema   il bug\ndel login'),
      user('<command-name>/compact</command-name>\n<command-message>compact</command-message>\n<command-args></command-args>'),
      user('<local-command-stdout>Compacted</local-command-stdout>'),
      user('[Request interrupted by user]'),
      user('ok'),
      user('procedi'),
      result('t9'),
      user('unaparolasolamalunghissimaditrentacaratteri'),
      bot('risposta del modello'),
    ])
    expect(s.userMessages).toEqual(['sistema il bug del login', 'unaparolasolamalunghissimaditrentacaratteri'])
  })

  test('un messaggio lungo è tagliato a 300 caratteri su una parola, senza spezzare un carattere doppio', () => {
    const [long, emoji] = of([user('parola '.repeat(100)), user(`${'x'.repeat(299)}🙂 fine`)]).userMessages
    expect(long!.length <= 301 && long!.endsWith('parola…')).toBe(true)
    expect(emoji).toBe(`${'x'.repeat(299)}…`)
  })

  test('tetto di 25: restano gli ultimi', () => {
    const s = capped(Array.from({ length: 30 }, (_, i) => user(`richiesta numero ${i}`)))
    expect(s.userMessages.length).toBe(MAX_USER_MESSAGES)
    expect(s.userMessages[0]).toBe('richiesta numero 5')
    expect(s.userMessages.at(-1)).toBe('richiesta numero 29')
  })

  test('un comando slash che va al modello è un messaggio della persona: com\'è scritto a mano, senza le sue istruzioni', () => {
    const s = of([
      user('<command-message>trinity:workflow:2_work-issue</command-message>\n<command-name>/trinity:workflow:2_work-issue</command-name>\n<command-args>ICH-227</command-args>\nISTRUZIONI DEL COMANDO: leggi la issue.'),
      bot('fatto'),
      user('<command-message>prova</command-message>\n<command-name>/prova</command-name>'),
      bot('fatto'),
    ])
    expect(s.userMessages).toEqual(['/trinity:workflow:2_work-issue ICH-227', '/prova'])
    expect(s.transcript.items.filter(l => l.startsWith('[user]'))).toEqual(['[user] /trinity:workflow:2_work-issue ICH-227 (#1)', '[user] /prova (#3)'])
    expect(render(s).includes('ISTRUZIONI')).toBe(false)
  })

  test('la scelta a una domanda del modello è un messaggio della persona, con la domanda a cui risponde', () => {
    const long = `${'Contesto della domanda. '.repeat(12)}Quale strada uso per il fix?`
    const ask = (id: string, ...questions: string[]) => bot('', [id, 'AskUserQuestion', { questions: questions.map(question => ({ question, header: 'Scelta', options: [], multiSelect: false })) }])
    const s = of([
      user('riprendi il lavoro'),
      ask('q1', long, 'Confermi il testo nuovo dei criteri?'),
      result('q1', `Your questions have been answered: "${long}"="Controlli prima", "Confermi il testo nuovo dei criteri?"="Confermo il testo (Recommended)" selected preview: ## Criteri di accettazione. You can now continue with these answers in mind.`),
      bot('Strada scelta: i controlli prima.'),
      // una domanda rifiutata non ha risposta; un risultato scritto in un altro modo resta com'è
      ask('q2', 'Procedo?'),
      result('q2', 'The user doesn\'t want to proceed with this tool use.', true),
      ask('q3', 'Quale ramo?'),
      result('q3', 'User picked: master'),
    ])
    const [, first, ...rest] = s.userMessages
    expect(first!.startsWith('chose «Controlli prima» when asked «…') && first!.endsWith(' Quale strada uso per il fix?»') && first!.length < 220).toBe(true)
    expect(rest).toEqual(['chose «Confermo il testo (Recommended)» when asked «Confermi il testo nuovo dei criteri?»', 'answered: User picked: master'])
    expect(s.transcript.items.filter(l => l.startsWith('[user]'))).toEqual([
      '[user] riprendi il lavoro (#1)',
      `[user] ${first} (#3)`,
      '[user] chose «Confermo il testo (Recommended)» when asked «Confermi il testo nuovo dei criteri?» (#3)',
      '[user] answered: User picked: master (#8)',
    ])
    expect(render(s).includes('AskUserQuestion')).toBe(false)
    expect(lastRef(s)).toBe(8)
  })

  test('una risposta di una parola resta con la domanda a cui risponde, o con la fine della risposta del modello', () => {
    const s = of([
      bot('Causa trovata: i comandi slash non contano come turni. Non ho modificato nulla. Vuoi che corregga il conteggio dei turni?'),
      user('si'),
      bot('Corretto. Ora lancio i test e porto la mod in chezmoi.'),
      user('procedi'),
      bot(`${'parola '.repeat(60)}fine del discorso`),
      user('ok'),
    ])
    const [yes, go, ok] = s.userMessages
    expect([yes, go]).toEqual(['si (answering: «Vuoi che corregga il conteggio dei turni?»)', 'procedi (answering: «Corretto. Ora lancio i test e porto la mod in chezmoi.»)'])
    expect(ok!.startsWith('ok (answering: «…parola ') && ok!.endsWith(' fine del discorso»)') && ok!.length < 200).toBe(true)
    expect(s.userMessages.length).toBe(3)
    // nella trascrizione la domanda sta già nella riga del modello che precede
    expect(s.transcript.items.filter(l => l.startsWith('[user]'))).toEqual(['[user] si (#2)', '[user] procedi (#4)', '[user] ok (#6)'])
  })
})

describe('vcc-compact: la trascrizione breve', () => {
  test('una riga per evento, col numero del messaggio da cui viene', () => {
    const s = of([
      user('leggi cut.ts e\ncorreggi il taglio'),
      bot('Guardo il file.', ['t1', 'Read', { file_path: '/r/hooks/cut.ts' }]),
      result('t1', 'contenuto del file'),
      bot('', ['t2', 'Grep', { pattern: 'chooseCut', path: '/r' }], ['t3', 'Bash', { command: 'cd /r && bun test | tail -5', description: 'prova' }]),
      result('t2'),
      result('t3'),
      bot('', ['t4', 'TodoWrite', { todos: [] }], ['t5', 'mcp__hindsight__recall', { query: 'taglio della coda' }], ['t6', 'Agent', { description: 'cerca i chiamanti', prompt: 'lungo' }]),
      bot('Fatto: il taglio ora cade su un prompt.'),
    ], 7)
    expect(s.transcript.items).toEqual([
      '[user] leggi cut.ts e correggi il taglio (#7)',
      '[assistant] Guardo il file. (#8)',
      '* Read "/r/hooks/cut.ts" (#8)',
      '* Grep "chooseCut" (#10)',
      '* Bash "bun test" (#10)',
      '* mcp__hindsight__recall "taglio della coda" (#13)',
      '* Agent "cerca i chiamanti" (#13)',
      '[assistant] Fatto: il taglio ora cade su un prompt. (#14)',
    ])
    expect(lastRef(s)).toBe(14)
  })

  test('la stessa chiamata ripetuta di fila è una riga sola con tutti i numeri', () => {
    const s = of([user('prova finché passa'), ...bash('t1', 'bun test'), ...bash('t2', 'bun test'), ...bash('t3', 'bun test'), ...bash('t4', 'bun run build')])
    expect(s.transcript.items.slice(1)).toEqual(['* Bash "bun test" (#2, #4, #6) x3', '* Bash "bun run build" (#8)'])
    expect(lastRef(s)).toBe(8)
  })

  test('di un passo restano le ultime 8 chiamate tool', () => {
    const s = of([user('leggi tutti i file'), ...Array.from({ length: 11 }, (_, i) => call(`t${i}`, 'Read', { file_path: `/r/f${i}.ts` })).flat(), bot('letti'), user('ora gli altri'), ...call('u1', 'Read', { file_path: '/r/z.ts' })])
    const tools = s.transcript.items.filter(l => l.startsWith('* '))
    expect(tools.length).toBe(MAX_TOOLS_PER_STEP + 2)
    expect(tools[0]).toBe('* (3 earlier tool calls omitted)')
    expect(tools[1]).toBe('* Read "/r/f3.ts" (#8)')
    expect(tools.at(-1)).toBe('* Read "/r/z.ts" (#26)')
  })

  test('un comando bash lungo resta su una riga: senza il corpo dell\'heredoc e le righe di contorno', () => {
    const s = of(bash('t1', 'set -euo pipefail\ncd /repo\ncat > note.txt <<EOF\nriga uno\nriga due\nEOF\ngit status --short | head -20'))
    expect(s.transcript.items).toEqual(['* Bash "cat > note.txt <<EOF; git status --short" (#1)'])
  })

  test('una risposta lunga tiene l\'inizio e la fine; quella che chiude il turno di più', () => {
    const long = Array.from({ length: 400 }, (_, i) => `parola${i}`).join(' ')
    const [mid, last] = of([bot(long, ['t1', 'Read', { file_path: '/r/a.ts' }]), result('t1'), bot(long)]).transcript.items.filter(l => l.startsWith('[assistant]'))
    expect(mid!.startsWith('[assistant] parola0 ') && mid!.includes('… ') && mid!.endsWith('parola399 (#1)')).toBe(true)
    expect(mid!.length < 450 && last!.length > mid!.length && last!.length < 650).toBe(true)
  })

  test('senza archivio le righe non nominano numeri', () => {
    const s = of([user('prova due volte'), ...bash('t1', 'bun test'), ...bash('t2', 'bun test')], 1, false)
    expect(s.transcript.items).toEqual(['[user] prova due volte', '* Bash "bun test" x2'])
    expect(lastRef(s)).toBe(0)
  })

  test('tetto di 120 righe e di caratteri: restano le ultime, e si sa quante ne sono uscite', () => {
    const many = capped(Array.from({ length: 200 }, (_, i) => user(`richiesta numero ${i}`)))
    expect(many.transcript.items.length).toBe(MAX_TRANSCRIPT_LINES)
    expect(many.transcript.earlier).toBe(80)
    expect(many.transcript.items.at(-1)).toBe('[user] richiesta numero 199 (#200)')
    expect(render(many).includes('[Transcript]\n...(80 earlier lines omitted)\n[user] richiesta numero 80 (#81)')).toBe(true)
    const heavy = capped(Array.from({ length: 100 }, (_, i) => user(`${i} ${'lunga '.repeat(60)}`)))
    expect(heavy.transcript.items.join('\n').length <= MAX_TRANSCRIPT_CHARS).toBe(true)
    expect(heavy.transcript.items.length + heavy.transcript.earlier).toBe(100)
    expect(heavy.transcript.items.length < 100).toBe(true)
  })
})

describe('vcc-compact: la fusione col riassunto di prima', () => {
  const first = [
    user('aggiungi il taglio a token'),
    ...call('a1', 'Read', { file_path: '/r/hooks/cut.ts' }),
    ...call('a2', 'Read', { file_path: '/r/README.md' }),
    ...call('a3', 'Write', { file_path: '/r/tests/cut.test.ts' }, 'File created successfully at: /r/tests/cut.test.ts'),
    ...bash('a4', 'git -C /r commit -q -m "feat: taglio a token"'),
    bot('Fatto.'),
  ]
  const second = [
    user('ora sistema il caso limite'),
    ...call('b1', 'Edit', { file_path: '/r/hooks/cut.ts' }),
    ...call('b2', 'Edit', { file_path: '/r/tests/cut.test.ts' }),
    ...call('b3', 'Read', { file_path: '/r/README.md' }),
    ...bash('b4', 'git -C /r log --oneline -1', '9f8e7d6 feat: taglio a token'),
    ...bash('b5', 'git -C /r commit -m "feat: taglio a token"', '[master 9f8e7d6] feat: taglio a token'),
    user('aggiungi il taglio a token'),
    bot('Già fatto.'),
  ]

  test('nessun doppione: un file sale di categoria, un commit prende il suo hash, un messaggio ripetuto va in fondo', () => {
    const one = merge(empty(), of(first))
    expect([one.read.items, one.created.items, one.commits]).toEqual([['/r/hooks/cut.ts', '/r/README.md'], ['/r/tests/cut.test.ts'], ['feat: taglio a token']])
    const two = merge(parse(compose('racconto', one, '/archivio')), of(second, lastRef(one) + 1))
    expect(two.modified.items).toEqual(['/r/hooks/cut.ts'])
    expect(two.created.items).toEqual(['/r/tests/cut.test.ts'])
    expect(two.read.items).toEqual(['/r/README.md'])
    expect(two.commits).toEqual(['9f8e7d6: feat: taglio a token'])
    expect(two.userMessages).toEqual(['ora sistema il caso limite', 'aggiungi il taglio a token'])
    expect(dupes([...two.modified.items, ...two.created.items, ...two.read.items])).toEqual([])
    expect(dupes(two.transcript.items)).toEqual([])
    expect(two.transcript.items[0]).toBe('[user] aggiungi il taglio a token (#1)')
    expect(two.transcript.items.at(-1)).toBe(`[assistant] Già fatto. (#${first.length + second.length})`)
  })

  test('i tetti valgono sull\'insieme, e il conto di ciò che è uscito continua', () => {
    const reads = (from: number, n: number) => Array.from({ length: n }, (_, i) => call(`t${from + i}`, 'Read', { file_path: `/r/f${from + i}.ts` })).flat()
    const asks = (from: number, n: number) => Array.from({ length: n }, (_, i) => user(`richiesta numero ${from + i}`))
    // 13 letture in un passo: l'avviso e le ultime 8; poi 130 righe della persona
    const one = merge(empty(), of([...reads(0, 13), ...asks(0, 130)]))
    expect([one.read.earlier, one.transcript.earlier]).toEqual([3, 1 + MAX_TOOLS_PER_STEP + 130 - MAX_TRANSCRIPT_LINES])
    const two = merge(parse(compose('racconto', one)), of([...reads(10, 5), ...asks(130, 60)], 500))
    expect(two.read.items).toEqual(['/r/f5.ts', '/r/f6.ts', '/r/f7.ts', '/r/f8.ts', '/r/f9.ts', '/r/f10.ts', '/r/f11.ts', '/r/f12.ts', '/r/f13.ts', '/r/f14.ts'])
    expect(two.read.earlier).toBe(5)
    expect(two.userMessages.length).toBe(MAX_USER_MESSAGES)
    expect(two.userMessages.at(-1)).toBe('richiesta numero 189')
    expect(two.transcript.items.length).toBe(MAX_TRANSCRIPT_LINES)
    expect(two.transcript.earlier).toBe(one.transcript.earlier + one.transcript.items.length + 5 + 60 - MAX_TRANSCRIPT_LINES)
    expect(dupes(two.read.items)).toEqual([])
  })
})

describe('vcc-compact: il testo del riassunto', () => {
  const sections = (): Sections => merge(empty(), of([
    user('sistema il login'),
    ...call('t1', 'Read', { file_path: '/r/a.ts' }),
    ...call('t2', 'Edit', { file_path: '/r/b.ts' }),
    ...bash('t3', 'git commit -m "fix: login"', '[master 1a2b3c4] fix: login'),
    bot('Fatto.'),
  ]))

  test('compose mette la riga della mod, le sezioni e in fondo il racconto; parse le rilegge uguali', () => {
    const s = sections()
    const text = compose('  This session is being continued from a previous conversation.\n\nSummary:\n1. …  ', s, '/home/u/.claude/vcc-compact/abc')
    expect(text.startsWith(`${SUMMARY_MARK} Summary of the earlier part`)).toBe(true)
    expect(text.split('\n')[0]!.includes('/home/u/.claude/vcc-compact/abc')).toBe(true)
    // con un archivio la riga nomina il tool che lo rilegge
    expect(text.split('\n')[0]!.includes(`with the tool ${RECALL_TOOL} (`)).toBe(true)
    expect(text.includes('\n\n[Files And Changes]\n- Modified: /r/b.ts\n- Read: /r/a.ts\n\n[Commits]\n- 1a2b3c4: fix: login\n\n[User Messages]\n- sistema il login\n\n[Transcript]\n[user] sistema il login (#1)\n')).toBe(true)
    expect(text.endsWith('\n[assistant] Fatto. (#8)\n\n---\n\nThis session is being continued from a previous conversation.\n\nSummary:\n1. …')).toBe(true)
    expect(parse(text)).toEqual(s)
    expect(compose('racconto', s).split('\n')[0]!.includes('archived')).toBe(false)
    expect(compose('racconto', s).includes('vcc_recall')).toBe(false)
  })

  test('parse trova le sezioni anche se il racconto ha i suoi separatori e i suoi titoli', () => {
    const s = sections()
    const tricky = 'Prima parte.\n\n---\n\n[Commits]\n- 0000000: finto\n\n---\n\n[Transcript]\n[user] finto (#999)\n\nFine del racconto.'
    expect(parse(compose(tricky, s, '/a'))).toEqual(s)
    // senza sezioni il primo separatore è del racconto: ciò che lo precede non è della mod
    expect(parse(compose(tricky, empty()))).toEqual(empty())
  })

  test('parse dà sezioni vuote per il riassunto del motore e per un testo qualunque', () => {
    expect(parse('This session is being continued from a previous conversation.\n\n---\n\n[Commits]\n- 1a2b3c4: fix')).toEqual(empty())
    expect(parse('')).toEqual(empty())
    expect(parse(`${SUMMARY_MARK} riassunto senza sezioni`)).toEqual(empty())
  })

  test('i file di regole stanno tra le sezioni, col loro testo prima del racconto; parse e merge ne tengono l\'elenco', () => {
    const s = { ...sections(), binding: ['/r/regole.md', '/r/piano.md'] }
    // il testo di un file può avere i suoi separatori e i suoi titoli
    const text = compose('racconto', s, '/a', [{ path: '/r/regole.md', text: '# Regole\n1. Prima la spec.\n\n---\n\n[Commits]\n- finto\n' }])
    expect(text.includes('\n\n[Binding Files]\nFiles whose rules and instructions still apply. The current text of each follows these sections, unless its line says otherwise.\n- /r/regole.md\n- /r/piano.md (not attached: read it again in full before you act on it)\n\n[Commits]\n')).toBe(true)
    expect(text.endsWith('\n[assistant] Fatto. (#8)\n\n---\n\n[Binding File] /r/regole.md\n# Regole\n1. Prima la spec.\n\n---\n\n[Commits]\n- finto\n\n---\n\nracconto')).toBe(true)
    expect(parse(text)).toEqual(s)
    // alla compattazione dopo: prima i file nominati adesso, poi quelli di prima, senza doppioni
    expect(merge(parse(text), { ...empty(), binding: ['/r/piano.md', '/r/nuovo.md'] }).binding).toEqual(['/r/piano.md', '/r/nuovo.md', '/r/regole.md'])
    // senza file di regole il testo è quello di sempre
    expect(compose('racconto', sections(), '/a', [])).toBe(compose('racconto', sections(), '/a'))
    expect(render(sections()).includes('Binding')).toBe(false)
  })

  test('senza sezioni compose non mette il separatore', () => {
    expect(compose('racconto', empty())).toBe(`${SUMMARY_MARK} Summary of the earlier part of this conversation, which is no longer in the context.\n\nracconto`)
  })
})
