// Run with: claude plugin test <cartella della mod>
import { describe, expect, test } from 'claude-code/testing'
import type { SessionMessage } from 'claude-code'
import { chooseCut, isPrompt, isSummary, MAX_TAIL_TOKENS, parseRequest, plan, rebuild, scaleOf, SUMMARY_MARK, TAIL_TOKENS, tokensOf, typedCommand, withInstructions, type ApiRow } from '../hooks/cut'

let n = 0
const handle = () => `h${++n}`
const user = (text: string): SessionMessage => ({ role: 'user', text, toolUses: [], handle: handle() })
const bot = (text: string, ...ids: string[]): SessionMessage => ({
  role: 'assistant',
  text,
  toolUses: ids.map(id => ({ tool_use_id: id, tool: 'Bash', input: { command: 'x' } })),
  handle: handle(),
})
const result = (id: string, text = 'ok'): SessionMessage => ({
  role: 'user',
  text: '',
  toolUses: [],
  toolResults: [{ tool_use_id: id, text, isError: false }],
  handle: handle(),
})
/** Un comando slash che va al modello (un command o una skill), come il motore lo scrive in `e.messages`. */
const slash = (name: string, args = ''): SessionMessage =>
  user(`<command-message>${name}</command-message>\n<command-name>/${name}</command-name>\n<command-args>${args}</command-args>`)
/** Un comando locale (`/model`, `/compact`), come il motore lo scrive in `e.messages`. */
const local = (name: string, args = ''): SessionMessage =>
  user(`<command-name>/${name}</command-name>\n            <command-message>${name}</command-message>\n            <command-args>${args}</command-args>`)
/** Un testo di `tokens` token stimati. */
const big = (tokens: number) => 'x'.repeat(tokens * 4)
/** Un turno: il prompt e una risposta di `tokens` token. */
const turn = (name: string, tokens: number): SessionMessage[] => [user(`prompt ${name}`), bot(big(tokens))]
const sum = (list: readonly SessionMessage[]) => list.reduce((s, m) => s + tokensOf(m), 0)
const orphans = (tail: readonly SessionMessage[]) => {
  const uses = new Set(tail.flatMap(m => m.toolUses.map(u => u.tool_use_id)))
  return tail.flatMap(m => (m.toolResults ?? []).filter(r => !uses.has(r.tool_use_id)).map(r => r.tool_use_id))
}

/** Una corsa autonoma: un prompt e `steps` passi, ognuno una chiamata tool col suo risultato di `tokens` token. */
function run(steps: number, tokens: number): SessionMessage[] {
  const out = [user('prompt lungo')]
  for (let i = 0; i < steps; i++) out.push(bot('', `t${i}`), result(`t${i}`, big(tokens)))
  return out
}

describe('vcc-compact: il taglio', () => {
  test('isPrompt riconosce i prompt della persona e i comandi slash che vanno al modello, non i risultati, le righe dei comandi locali e i riassunti', () => {
    expect(isPrompt(user('sistemami il bug'))).toBe(true)
    expect(isPrompt(slash('trinity:workflow:2_work-issue', 'ICH-227'))).toBe(true)
    for (const m of [
      result('t1'),
      user('<command-name>/compact</command-name>'),
      local('compact', 'keep:5'),
      user('<local-command-stdout>Compacted</local-command-stdout>'),
      user('<task-notification>\n<task-id>b1</task-id>\n</task-notification>'),
      user('[Request interrupted by user]'),
      user(''),
      user(`${SUMMARY_MARK} riassunto`),
      user('This session is being continued from a previous conversation that ran out of context.'),
      bot('risposta'),
    ]) expect(isPrompt(m), m.text).toBe(false)
    expect(isSummary(user(`${SUMMARY_MARK} riassunto`))).toBe(true)
    expect(isSummary(user('riassumi questa sessione'))).toBe(false)
  })

  test('tokensOf conta testo, argomenti delle chiamate e risultati', () => {
    expect(tokensOf(user(big(100)))).toBe(100)
    expect(tokensOf(result('t1', big(50)))).toBe(50)
    expect(tokensOf(bot('', 't1'))).toBe(Math.ceil(('Bash'.length + '{"command":"x"}'.length) / 4))
  })

  test('parseRequest legge keep:N in testa o in coda e lascia il resto come cosa evidenziare', () => {
    expect(parseRequest('keep:3 tieni il piano dei test')).toEqual({ keep: 3, stress: 'tieni il piano dei test' })
    expect(parseRequest('tieni il piano keep:2')).toEqual({ keep: 2, stress: 'tieni il piano' })
    expect(parseRequest(' keep:0 ')).toEqual({ keep: 0 })
    expect(parseRequest('tieni il piano')).toEqual({ stress: 'tieni il piano' })
    expect(parseRequest('keep:3x e keepsake')).toEqual({ stress: 'keep:3x e keepsake' })
    expect(parseRequest(undefined)).toEqual({})
  })

  test('keep:N tiene gli ultimi N turni e taglia sul prompt', () => {
    const all = [user('<system-reminder>contesto</system-reminder>'), ...turn('1', 10), ...turn('2', 10), ...turn('3', 10)]
    expect(all[chooseCut(all, 1)]!.text).toBe('prompt 3')
    expect(all[chooseCut(all, 2)]!.text).toBe('prompt 2')
    expect(chooseCut(all, 0)).toBe(all.length)
    expect(chooseCut(all, 9)).toBe(0)
  })

  test('keep:N conta come turni i comandi slash che vanno al modello, non i comandi locali', () => {
    // la sessione da cui viene il difetto: due prompt scritti a mano e quattro comandi, e keep:5, keep:3 e keep:2 non toglievano niente
    const all = [
      local('model'),
      user('<local-command-stdout>Set model</local-command-stdout>'),
      user('riprendi il lavoro'),
      bot('ripreso'),
      slash('trinity:workflow:1_create-worktree', 'ICH-227'),
      bot('worktree creato'),
      slash('trinity:workflow:2_work-issue', 'ICH-227'),
      bot('ecco il piano'),
      user('confermo il piano procedi'),
      bot('fatto'),
      slash('trinity:workflow:2_work-simplify', 'ICH-227'),
      bot('semplificato'),
      slash('trinity:workflow:2_work-verify', 'ICH-227'),
      bot('verificato'),
      local('compact', 'keep:9'),
    ]
    expect(all[chooseCut(all, 5)]!.text).toContain('1_create-worktree')
    expect(all[chooseCut(all, 3)]!.text).toBe('confermo il piano procedi')
    expect(all[chooseCut(all, 2)]!.text).toContain('2_work-simplify')
    expect(all[chooseCut(all, 1)]!.text).toContain('2_work-verify')
    const p = plan({ trigger: 'manual', instructions: 'keep:5', messages: all })
    expect(p.kind).toBe('compact')
    if (p.kind === 'compact') expect(p.head.at(-1)!.text).toBe('ripreso')
    // con più turni di quanti ce ne sono non esce niente, come prima
    expect(plan({ trigger: 'manual', instructions: 'keep:6', messages: all }).kind).toBe('skip')
  })

  test('senza keep un ultimo turno piccolo fa crescere la coda coi turni prima, finché sta nel budget', () => {
    const all = Array.from({ length: 10 }, (_, i) => turn(String(i + 1), 4000)).flat()
    const cut = chooseCut(all)
    expect(all[cut]!.text).toBe('prompt 5')
    expect(sum(all.slice(cut)) <= TAIL_TOKENS).toBe(true)
    expect(sum(all.slice(cut - 2)) > TAIL_TOKENS).toBe(true)
  })

  test('senza keep un ultimo turno medio resta da solo e intero', () => {
    const all = [...turn('1', 4000), ...turn('2', 4000), ...turn('3', 30_000)]
    expect(all[chooseCut(all)]!.text).toBe('prompt 3')
  })

  test('sotto la misura massima il taglio cade sempre su un prompt', () => {
    for (const sizes of [[100, 100, 100], [4000, 9000, 200], [20_000, 20_000, 20_000], [100, 60_000], [3000, 3000, 3000, 3000, 3000, 3000, 3000, 3000, 3000]]) {
      const all = [user('<system-reminder>x</system-reminder>'), ...sizes.flatMap((s, i) => [user(`prompt ${i}`), bot('', `t${i}`), result(`t${i}`, big(s)), bot('fatto')])]
      for (const keep of [undefined, 1, 2]) {
        const cut = chooseCut(all, keep)
        expect(cut === 0 || isPrompt(all[cut]!), `${sizes} keep=${keep} cut=${cut}`).toBe(true)
      }
    }
  })

  test('un ultimo turno oltre la misura massima è tagliato all\'inizio di un passo, senza risultati orfani', () => {
    const all = [...turn('1', 100), ...run(100, 1000)]
    expect(sum(all) > MAX_TAIL_TOKENS).toBe(true)
    const cut = chooseCut(all)
    expect(all[cut]!.role).toBe('assistant')
    expect(all[cut - 1]!.role).toBe('user')
    expect(cut > 2).toBe(true)
    const tail = all.slice(cut)
    expect(orphans(tail)).toEqual([])
    expect(sum(tail) <= TAIL_TOKENS).toBe(true)
    expect(sum(tail) > TAIL_TOKENS - 2100).toBe(true)
  })

  test('con chiamate tool parallele il taglio non separa una chiamata dal suo risultato', () => {
    const all = [user('prompt lungo')]
    for (let i = 0; i < 60; i++) all.push(bot('', `a${i}`), bot('', `b${i}`), result(`a${i}`, big(900)), result(`b${i}`, big(900)))
    const cut = chooseCut(all)
    expect(all[cut]!.toolUses[0]!.tool_use_id.startsWith('a')).toBe(true)
    expect(orphans(all.slice(cut))).toEqual([])
  })

  test('un solo risultato più grande del budget resta in coda con la sua chiamata', () => {
    const all = [...run(80, 1000), bot('', 'enorme'), result('enorme', big(40_000))]
    const cut = chooseCut(all)
    expect(all[cut]!.toolUses[0]!.tool_use_id).toBe('enorme')
    expect(orphans(all.slice(cut))).toEqual([])
  })

  test('con la scala i limiti valgono in token veri: la coda che cresce si ferma prima', () => {
    const all = Array.from({ length: 10 }, (_, i) => turn(String(i + 1), 2000)).flat()
    // a stima dieci turni da 2000 stanno nel budget; se un token stimato ne vale due veri ce ne stanno sei
    expect(chooseCut(all)).toBe(0)
    const cut = chooseCut(all, undefined, false, 2)
    expect(all[cut]!.text).toBe('prompt 5')
    expect(sum(all.slice(cut)) * 2 <= TAIL_TOKENS).toBe(true)
    expect(sum(all.slice(cut - 2)) * 2 > TAIL_TOKENS).toBe(true)
  })

  test('con la scala un ultimo turno che a stima sta nella misura massima è tagliato al suo interno', () => {
    const all = [...turn('1', 100), ...run(40, 1000)]
    expect(sum(all) < MAX_TAIL_TOKENS && sum(all) * 2 > MAX_TAIL_TOKENS).toBe(true)
    expect(all[chooseCut(all)]!.text).toBe('prompt lungo')
    const cut = chooseCut(all, undefined, false, 2)
    expect([all[cut]!.role, all[cut - 1]!.role]).toEqual(['assistant', 'user'])
    const tail = all.slice(cut)
    expect(orphans(tail)).toEqual([])
    expect(sum(tail) * 2 <= TAIL_TOKENS && sum(tail) * 2 > TAIL_TOKENS - 4200).toBe(true)
    // keep:N conta i turni, non i token
    expect(all[chooseCut(all, 1, false, 2)]!.text).toBe('prompt lungo')
  })

  test('rebuild ricostruisce la coda senza handle e lascia fuori i messaggi rimasti vuoti', () => {
    const tail = [user('prompt 3'), bot(''), bot('guardo', 't1'), result('t1', 'uscita'), bot('fatto')]
    const out = rebuild(tail)
    expect(out.map(m => m.role)).toEqual(['user', 'assistant', 'user', 'assistant'])
    expect(out.every(m => m.handle === undefined)).toBe(true)
    expect(out[1]).toEqual({ role: 'assistant', text: 'guardo', toolUses: [{ tool_use_id: 't1', tool: 'Bash', input: { command: 'x' }, text: undefined, isError: undefined }] })
    expect(out[2]).toEqual({ role: 'user', text: '', toolUses: [], toolResults: [{ tool_use_id: 't1', text: 'uscita', isError: false }] })
  })

  test('rebuild lascia l\'handle ai messaggi assistant del turno in corso, non ai risultati né ai turni finiti', () => {
    const done = [user('prompt 2'), bot('guardo', 't1'), result('t1'), bot('fatto')]
    const thinking = bot('')
    const call = bot('', 't2')
    const out = rebuild([...done, user('prompt 3'), thinking, call, result('t2', 'uscita')])
    expect(out.slice(0, 5).every(m => m.handle === undefined)).toBe(true)
    expect(out[5]).toBe(thinking)
    expect(out[6]).toBe(call)
    expect(out[7]).toEqual({ role: 'user', text: '', toolUses: [], toolResults: [{ tool_use_id: 't2', text: 'uscita', isError: false }] })
    // una coda tutta dentro il turno in corso, senza il suo prompt
    expect(rebuild([thinking, call, result('t2')]).slice(0, 2)).toEqual([thinking, call])
  })
})

describe('vcc-compact: la scala della stima', () => {
  const x = (chars: number) => 'x'.repeat(chars)
  const image = { type: 'image', source: { type: 'base64', data: x(9000) } }
  // prima dell'ultima risposta: 381 + 40 + 19 + 360 + 200 = 1000 caratteri, cioè 250 token stimati
  const api: ApiRow[] = [
    { role: 'user', content: [{ type: 'text', text: x(381) }] },
    { role: 'assistant', content: [{ type: 'thinking', thinking: x(40), signature: x(5000) }, { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'x' } }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: x(360) }, { type: 'tool_result', tool_use_id: 't2', content: [{ type: 'text', text: x(200) }, image] }, image] },
    { role: 'assistant', content: [{ type: 'text', text: x(700) }] },
    { role: 'user', content: [{ type: 'text', text: x(700) }] },
  ]

  test('scaleOf divide i token veri per la stima di ciò che l\'ultima risposta ha letto: testo, thinking, chiamate e risultati, non le immagini', () => {
    expect(scaleOf(500, api)).toBe(2)
    expect(scaleOf(375, api)).toBe(1.5)
  })

  test('scaleOf sta tra 1 e 4, e vale 1 senza il conteggio o senza una risposta', () => {
    expect(scaleOf(5000, api)).toBe(4)
    expect(scaleOf(100, api)).toBe(1)
    expect(scaleOf(undefined, api)).toBe(1)
    expect(scaleOf(500, [])).toBe(1)
    expect(scaleOf(500, [api[0]!])).toBe(1)
  })
})

describe('vcc-compact: le istruzioni dei comandi slash', () => {
  /** Un messaggio user della forma API, un blocco di testo per ogni argomento. */
  const sent = (...texts: string[]): ApiRow => ({ role: 'user', content: texts.map(text => ({ type: 'text', text })) })
  const said = (text: string): ApiRow => ({ role: 'assistant', content: [{ type: 'thinking' }, { type: 'text', text }] })

  test('withInstructions ridà a un comando slash le istruzioni che nella forma API lo seguono, senza gli involucri del motore', () => {
    const tail = [user('prima'), bot('ok'), slash('lavora', 'ICH-1'), bot('fatto')]
    const api = [
      sent('<system-reminder>avvio</system-reminder>', 'prima'),
      said('ok'),
      // il motore chiude la riga del comando con un a capo; un promemoria può stare tra i blocchi
      sent(`${tail[2]!.text}\n`, 'ISTRUZIONI, prima parte', '<system-reminder>promemoria</system-reminder>', 'ISTRUZIONI, seconda parte'),
      said('fatto'),
    ]
    const out = withInstructions(tail, api)
    expect(out[2]!.text).toBe(`${tail[2]!.text}\nISTRUZIONI, prima parte\nISTRUZIONI, seconda parte`)
    expect(isPrompt(out[2]!)).toBe(true)
    expect([out[0], out[1], out[3]]).toEqual([tail[0]!, tail[1]!, tail[3]!])
    // alla compattazione dopo il comando le istruzioni le porta già, in un blocco solo: non le prende due volte
    expect(withInstructions(out, [api[0]!, api[1]!, sent(out[2]!.text), api[3]!])).toEqual(out)
  })

  test('withInstructions si ferma alla riga che segue il comando e dà a due comandi uguali ciascuno il suo testo', () => {
    const tail = [
      slash('lavora', 'ICH-1'),
      bot('fatto 1'),
      slash('lavora', 'ICH-1'),
      // interrotto prima della risposta: le righe dopo stanno nello stesso messaggio della forma API
      user('[Request interrupted by user]'),
      user('altra cosa'),
      bot('fatto 2'),
      local('model'),
      user('<local-command-stdout>Set model</local-command-stdout>'),
    ]
    const api = [
      sent(`${tail[0]!.text}\n`, 'ISTRUZIONI uno'),
      said('fatto 1'),
      sent(`${tail[2]!.text}\n`, 'ISTRUZIONI due', '[Request interrupted by user]', 'altra cosa'),
      said('fatto 2'),
      sent('<local-command-caveat>Caveat</local-command-caveat>', tail[6]!.text, tail[7]!.text),
    ]
    const out = withInstructions(tail, api)
    expect(out[0]!.text).toBe(`${tail[0]!.text}\nISTRUZIONI uno`)
    expect(out[2]!.text).toBe(`${tail[2]!.text}\nISTRUZIONI due`)
    expect(out.slice(3)).toEqual(tail.slice(3))
  })

  test('typedCommand dà il comando com\'è scritto a mano per un comando slash della coda, con o senza istruzioni', () => {
    expect(typedCommand(`${slash('trinity:workflow:2_work-issue', 'ICH-227 soft').text}\nISTRUZIONI`)).toBe('/trinity:workflow:2_work-issue ICH-227 soft')
    expect(typedCommand(`${slash('prova').text}\nISTRUZIONI`)).toBe('/prova')
    expect(typedCommand(slash('prova', 'x').text)).toBe('/prova x')
    // senza argomenti il motore non scrive il tag
    expect(typedCommand('<command-message>prova</command-message>\n<command-name>/prova</command-name>\nISTRUZIONI con <command-args>finti</command-args>')).toBe('/prova')
    for (const text of [local('compact', 'keep:1').text, 'sistemami il bug', `${SUMMARY_MARK} riassunto`]) expect(typedCommand(text), text).toBe(undefined)
  })

  test('withInstructions lascia com\'è un comando che la forma API non ha o che non ha testo dopo di sé', () => {
    const tail = [slash('lavora'), bot('fatto')]
    expect(withInstructions(tail, [])).toEqual(tail)
    expect(withInstructions(tail, [sent(tail[0]!.text), said('fatto')])).toEqual(tail)
    // un blocco che non è testo chiude le istruzioni
    const cut = withInstructions(tail, [{ role: 'user', content: [{ type: 'text', text: tail[0]!.text }, { type: 'image' }, { type: 'text', text: 'dopo' }] }])
    expect(cut).toEqual(tail)
  })
})

describe('vcc-compact: la decisione', () => {
  const small = () => [...turn('1', 100), ...turn('2', 100), ...turn('3', 100)]

  test('passano oltre i subagenti e le compattazioni di un\'altra mod; il riassunto anticipato è rifiutato', () => {
    expect(plan({ trigger: 'auto', agentId: 'a1', messages: small() })).toEqual({ kind: 'pass' })
    expect(plan({ trigger: 'manual', instructions: 'turn-forget 2', messages: small() })).toEqual({ kind: 'pass' })
    expect(plan({ trigger: 'manual', instructions: ' turn-forget ', messages: small() })).toEqual({ kind: 'pass' })
    expect(plan({ trigger: 'precompute', messages: small() }).kind).toBe('skip')
  })

  test('/compact keep:1 divide in testa da riassumere e coda ricostruita, con ciò che va evidenziato', () => {
    const all = small()
    const p = plan({ trigger: 'manual', instructions: 'keep:1 tieni il piano', messages: all })
    if (p.kind !== 'compact') throw new Error(p.kind)
    expect(p.head).toEqual(all.slice(0, 4))
    expect(p.head[0]).toBe(all[0])
    expect(p.tail.map(m => m.text)).toEqual(['prompt 3', big(100)])
    expect(p.tail.every(m => m.handle === undefined)).toBe(true)
    expect(p.stress).toBe('tieni il piano')
  })

  test('istruzioni che somigliano soltanto a quelle di un\'altra mod restano della mod', () => {
    const p = plan({ trigger: 'manual', instructions: 'turn-forgetful keep:1', messages: small() })
    expect(p.kind).toBe('compact')
  })

  test('/compact su una conversazione che sta tutta nella coda è rifiutato con il motivo', () => {
    const p = plan({ trigger: 'manual', messages: small() })
    expect(p).toEqual({ kind: 'skip', reason: 'vcc-compact: niente da compattare, la conversazione sta tutta nella coda (keep:0 compatta tutto)' })
    expect(plan({ trigger: 'manual', instructions: 'keep:0', messages: small() }).kind).toBe('compact')
  })

  test('un riassunto di prima da solo non è lavoro da riassumere', () => {
    const all = [user(`${SUMMARY_MARK} riassunto di prima`), ...turn('1', 100)]
    expect(plan({ trigger: 'manual', instructions: 'keep:1', messages: all }).kind).toBe('skip')
  })

  test('una compattazione chiesta dal motore taglia dentro il turno e tiene in coda al più un terzo di ciò che c\'è', () => {
    const all = run(40, 1000)
    expect(sum(all) < MAX_TAIL_TOKENS).toBe(true)
    expect(plan({ trigger: 'manual', messages: all }).kind).toBe('skip')
    const p = plan({ trigger: 'auto', messages: all })
    if (p.kind !== 'compact') throw new Error(p.kind)
    expect(p.head[0]!.text).toBe('prompt lungo')
    expect(orphans(p.tail)).toEqual([])
    expect(p.tail.length > 0 && sum(p.tail) <= sum(all) / 3).toBe(true)
    expect(sum(p.tail) > sum(all) / 3 - 2000).toBe(true)
    // in una conversazione grande il terzo supera la misura della coda, che resta quella
    const long = plan({ trigger: 'auto', messages: run(200, 1000) })
    if (long.kind !== 'compact') throw new Error(long.kind)
    expect(sum(long.tail) <= TAIL_TOKENS && sum(long.tail) > TAIL_TOKENS - 2000).toBe(true)
  })

  test('la scala arriva al taglio: cambia i limiti in token, non il terzo di una compattazione chiesta dal motore', () => {
    const turns = Array.from({ length: 10 }, (_, i) => turn(String(i + 1), 2000)).flat()
    expect(plan({ trigger: 'manual', messages: turns }).kind).toBe('skip')
    const p = plan({ trigger: 'manual', messages: turns }, 2)
    if (p.kind !== 'compact') throw new Error(p.kind)
    expect(p.tail[0]!.text).toBe('prompt 5')
    const long = plan({ trigger: 'auto', messages: run(200, 1000) }, 2)
    if (long.kind !== 'compact') throw new Error(long.kind)
    expect(sum(long.tail) * 2 <= TAIL_TOKENS && sum(long.tail) * 2 > TAIL_TOKENS - 4200).toBe(true)
    // qui il terzo è più stretto del limite, con o senza scala
    const short = run(20, 1000)
    expect(plan({ trigger: 'auto', messages: short }, 2)).toEqual(plan({ trigger: 'auto', messages: short }))
  })

  test('un taglio dentro un turno aperto da un comando slash nomina quel comando, che così resta', () => {
    const command = slash('trinity:workflow:2_work-issue', 'ICH-227')
    // chiesta dal motore a metà turno, e chiesta dalla persona su un turno oltre la misura massima
    for (const [trigger, steps] of [['auto', 40], ['manual', 100]] as const) {
      const p = plan({ trigger, messages: [...turn('1', 100), command, ...run(steps, 1000).slice(1)] })
      if (p.kind !== 'compact') throw new Error(p.kind)
      expect(p.opener, trigger).toBe(command)
      expect([p.head.includes(command), p.tail[0]!.role], trigger).toEqual([true, 'assistant'])
    }
    // non ne nominano un turno aperto da un prompt scritto a mano, né un taglio che cade sul comando
    const typed = plan({ trigger: 'auto', messages: run(40, 1000) })
    const whole = plan({ trigger: 'manual', instructions: 'keep:1', messages: [...turn('1', 100), command, bot('fatto')] })
    if (typed.kind !== 'compact' || whole.kind !== 'compact') throw new Error('non compattata')
    expect([typed.opener, whole.opener]).toEqual([undefined, undefined])
    expect(whole.tail[0]!.text).toBe(command.text)
  })

  test('la coda fa posto al comando che resta: con lui non pesa più di prima, e senza posto il comando non resta', () => {
    const command = slash('trinity:workflow:2_work-issue', 'ICH-227')
    const all = [...turn('1', 100), command, ...run(40, 1000).slice(1)]
    const before = plan({ trigger: 'auto', messages: all })
    const roomy = plan({ trigger: 'auto', messages: all }, 1, 2500)
    if (before.kind !== 'compact' || roomy.kind !== 'compact') throw new Error('non compattata')
    expect(roomy.opener).toBe(command)
    // escono dalla coda i passi che servono, non di più: un passo pesa poco più di 1000 token
    expect(sum(roomy.tail) + 2500 <= sum(before.tail) && sum(roomy.tail) + 2500 > sum(before.tail) - 1100).toBe(true)
    expect([roomy.tail[0]!.role, orphans(roomy.tail), roomy.head.length + roomy.tail.length]).toEqual(['assistant', [], all.length])
    // nemmeno l'ultimo passo ci sta: il piano è quello di sempre, senza il comando
    const { opener: _, ...plain } = before
    expect(plan({ trigger: 'auto', messages: all }, 1, sum(before.tail))).toEqual(plain)
  })

  test('un ultimo turno intero resta in una compattazione chiesta dal motore solo se sta in un terzo', () => {
    // due turni: il primo grande, l'ultimo di 20 000 token su 100 000
    const fits = plan({ trigger: 'auto', messages: [...turn('1', 80_000), ...turn('2', 20_000)] })
    if (fits.kind !== 'compact') throw new Error(fits.kind)
    expect(fits.tail.map(m => m.text.slice(0, 8))).toEqual(['prompt 2', 'xxxxxxxx'])
    // l'ultimo di 40 000 su 100 000 supera il terzo: esce tutto
    const over = plan({ trigger: 'auto', messages: [...turn('1', 60_000), ...turn('2', 40_000)] })
    if (over.kind !== 'compact') throw new Error(over.kind)
    expect(over.tail).toEqual([])
  })

  test('se l\'ultimo passo da solo supera un terzo, una compattazione chiesta dal motore toglie tutto', () => {
    const all = run(2, 15_000)
    const p = plan({ trigger: 'auto', messages: all })
    if (p.kind !== 'compact') throw new Error(p.kind)
    expect([p.head.length, p.tail.length]).toEqual([all.length, 0])
    // chiesta dalla persona, la stessa conversazione sta tutta nella coda
    expect(plan({ trigger: 'manual', messages: all }).kind).toBe('skip')
    const tiny = plan({ trigger: 'auto', messages: [user('prompt 1'), bot('risposta')] })
    if (tiny.kind !== 'compact') throw new Error(tiny.kind)
    expect(tiny.tail).toEqual([])
  })

  test('una compattazione chiesta dal motore senza una risposta da riassumere passa al motore', () => {
    expect(plan({ trigger: 'auto', messages: [user('prompt 1')] })).toEqual({ kind: 'pass' })
  })
})
