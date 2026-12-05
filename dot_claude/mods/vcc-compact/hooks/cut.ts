/**
 * Il taglio di una compattazione: cosa esce dal contesto (la testa, che viene riassunta) e cosa resta (la
 * coda, i messaggi più recenti). Solo funzioni su `e.messages`, senza `$`: le prova `tests/cut.test.ts`.
 *
 * La regola della coda che cresce (fino a 25 000 token quando l'ultimo turno sta sotto i 5 000) viene da
 * pi-vcc (https://github.com/sting8k/pi-vcc), licenza MIT, Copyright (c) 2026 sting8k.
 */
import type { SessionCompactInput, SessionMessage } from 'claude-code'

/** L'inizio del riassunto che la mod scrive al posto della conversazione tolta. */
export const SUMMARY_MARK = '[vcc-compact]'
/** L'inizio del riassunto che scrive il motore. */
const CORE_SUMMARY = 'This session is being continued from a previous conversation'
/** L'inizio delle istruzioni di `/compact` che un'altra mod tratta al posto del motore: passano oltre. */
const FOREIGN = ['turn-forget']
/**
 * L'inizio del messaggio di un comando slash che va al modello (un command o una skill, `/2_work-issue`): è
 * un turno come un prompt scritto a mano. Un comando locale (`/model`, `/compact`) comincia invece da
 * `<command-name>` e non è un turno: nessuno gli risponde. L'ordine dei due tag è del motore (visto su
 * Claude Code 2.1.337, in 1 500 comandi dei transcript senza eccezioni).
 */
const COMMAND_PROMPT = '<command-message>'

/** La coda che il taglio cerca di tenere, in token stimati. */
export const TAIL_TOKENS = 25_000
/** Fino a questa misura l'ultimo turno è piccolo: la coda cresce coi turni prima, finché sta in TAIL_TOKENS. */
export const SMALL_TAIL_TOKENS = 5_000
/** Oltre questa misura l'ultimo turno non resta intero: il taglio cade al suo interno. */
export const MAX_TAIL_TOKENS = 62_500
/** Stima senza tokenizer. Su codice e JSON un token vale meno caratteri: la coda vera può superare la stima. */
const CHARS_PER_TOKEN = 4

/** Il riassunto di una compattazione di prima, della mod o del motore. */
export function isSummary(m: SessionMessage): boolean {
  const t = m.text.trimStart()
  return m.role === 'user' && (t.startsWith(SUMMARY_MARK) || t.startsWith(CORE_SUMMARY))
}

/**
 * Un prompt della persona, da cui comincia un turno: ha testo, nessun tool_result, nessun involucro o
 * marcatore del motore (le righe di un comando locale, `<command-name>…`, arrivano come messaggi user), e
 * non è un riassunto. Lo è anche un comando slash che va al modello (COMMAND_PROMPT), benché cominci da un
 * involucro: senza, una sessione fatta di comandi ha un turno solo e `keep:N` non trova niente da togliere.
 */
export function isPrompt(m: SessionMessage): boolean {
  const t = m.text.trimStart()
  const wrapped = t.startsWith('<') && !t.startsWith(COMMAND_PROMPT)
  return m.role === 'user' && !m.toolResults?.length && t !== '' && !wrapped && !t.startsWith('[Request interrupted') && !isSummary(m)
}

/** La misura di un messaggio in token stimati: testo, chiamate tool coi loro argomenti, risultati. */
export function tokensOf(m: SessionMessage): number {
  let chars = m.text.length
  for (const u of m.toolUses) chars += u.tool.length + JSON.stringify(u.input).length
  // il risultato si conta sul messaggio che lo porta, non sulla chiamata che lo ripete
  for (const r of m.toolResults ?? []) chars += r.text.length
  return Math.ceil(chars / CHARS_PER_TOKEN)
}

/** `keep:N` in testa o in coda alle istruzioni di `/compact`; il resto è ciò che il riassunto deve evidenziare. */
export function parseRequest(instructions?: string): { keep?: number; stress?: string } {
  let t = (instructions ?? '').trim()
  let keep: number | undefined
  const head = /^keep:(\d+)(?=\s|$)/.exec(t)
  const tail = /(?:^|\s)keep:(\d+)$/.exec(t)
  if (head) {
    keep = Number(head[1])
    t = t.slice(head[0].length)
  } else if (tail) {
    keep = Number(tail[1])
    t = t.slice(0, tail.index)
  }
  t = t.trim()
  return { ...(keep === undefined ? {} : { keep }), ...(t ? { stress: t } : {}) }
}

/** Vero se la coda porta un risultato tool senza la sua chiamata: l'API rifiuterebbe la richiesta dopo. */
function hasOrphanResult(tail: readonly SessionMessage[]): boolean {
  const uses = new Set(tail.flatMap(m => m.toolUses.map(u => u.tool_use_id)))
  return tail.some(m => m.toolResults?.some(r => !uses.has(r.tool_use_id)))
}

/**
 * Il taglio dentro un turno troppo grande, che comincia a `from`: l'inizio di un passo del modello (un
 * messaggio assistant dopo uno user) da cui la coda sta in `budget` token e non ha risultati orfani. Se da
 * lì in poi non ce n'è uno (un solo risultato enorme), l'ultimo inizio di passo prima; `from` se il turno
 * non ne ha.
 */
function insideCut(messages: readonly SessionMessage[], from: number, budget: number): number {
  let fit = messages.length
  for (let size = 0; fit > from + 1; fit--) {
    size += tokensOf(messages[fit - 1]!)
    if (size > budget && fit < messages.length) break
  }
  const isStep = (i: number) => messages[i]!.role === 'assistant' && messages[i - 1]!.role === 'user' && !hasOrphanResult(messages.slice(i))
  for (let i = fit; i < messages.length; i++) if (isStep(i)) return i
  for (let i = fit - 1; i > from; i--) if (isStep(i)) return i
  return from
}

/**
 * L'indice del primo messaggio della coda; `messages.length` per una coda vuota, 0 se niente esce.
 *
 * Con `keep` la coda sono gli ultimi `keep` turni. Senza, l'ultimo turno: se è piccolo la coda cresce coi
 * turni prima finché sta in TAIL_TOKENS; se supera MAX_TAIL_TOKENS il taglio cade al suo interno. Un turno
 * così grande è la corsa autonoma, un solo prompt e centinaia di chiamate tool: tenerlo intero non
 * libererebbe niente.
 *
 * `mustShrink` è una compattazione che il motore ha chiesto per fare spazio: la conversazione è al limite,
 * e ciò che resta in coda è spazio che non si libera. Lì la coda prende al più un terzo di ciò che c'è, e
 * il taglio cade dentro il turno anche sotto MAX_TAIL_TOKENS quando altrimenti non uscirebbe nulla. Se
 * l'ultimo passo da solo supera il terzo, la coda è vuota: tenerlo riempirebbe di nuovo il contesto al
 * passo dopo, e alla terza compattazione di fila il motore ferma il turno («Autocompact is thrashing»,
 * visto in 3 corse su 16 con letture da 24 000 token in una finestra da 80 000).
 */
export function chooseCut(messages: readonly SessionMessage[], keep?: number, mustShrink = false): number {
  const starts = messages.flatMap((m, i) => (isPrompt(m) ? [i] : []))
  if (keep !== undefined) return keep === 0 ? messages.length : (starts[starts.length - keep] ?? 0)
  const from: number[] = new Array(messages.length + 1).fill(0)
  for (let i = messages.length - 1; i >= 0; i--) from[i] = from[i + 1]! + tokensOf(messages[i]!)
  const cap = mustShrink ? from[0]! / 3 : Infinity
  const budget = Math.min(TAIL_TOKENS, cap)
  const last = starts.at(-1) ?? 0
  let cut = last
  if (from[last]! > Math.min(MAX_TAIL_TOKENS, cap)) cut = insideCut(messages, last, budget)
  else if (from[last]! <= Math.min(SMALL_TAIL_TOKENS, cap)) {
    for (let n = starts.length - 2; n >= 0 && from[starts[n]!]! <= budget; n--) cut = starts[n]!
  }
  if (mustShrink && !hasWork(messages.slice(0, cut))) cut = insideCut(messages, 0, budget)
  return from[cut]! > cap ? messages.length : cut
}

/** Vero se la testa porta lavoro da riassumere: almeno una risposta del modello. Un riassunto di prima da solo non conta. */
function hasWork(head: readonly SessionMessage[]): boolean {
  return head.some(m => m.role === 'assistant')
}

/**
 * La coda come la mod la restituisce: ogni messaggio ricostruito da ruolo, testo e blocchi tool, senza
 * `handle`. Con l'handle il motore scrive nel transcript una copia del messaggio, e la copia di un
 * tool_result resta agganciata al tool_use di prima del confine: al --resume torna la conversazione
 * intera e il riassunto è saltato; ricollegata a mano, i blocchi dei turni tenuti arrivano doppi
 * (provato su Claude Code 2.1.336). Ricostruiti, i messaggi sono righe nuove e il --resume è pulito. Si
 * perdono i blocchi di thinking, le immagini nei risultati e le righe che il motore aggancia a un
 * risultato (promemoria); un messaggio rimasto senza testo né blocchi tool non torna.
 *
 * Fa eccezione il turno ancora in corso, quando il motore compatta a metà turno e la coda finisce con un
 * risultato tool: i suoi messaggi assistant tornano col loro handle, quindi coi blocchi di thinking, come
 * il motore fa con l'ultima risposta che tiene dopo il suo riassunto. Per la documentazione dell'API un
 * turno che prosegue senza il suo thinking va avanti col thinking spento fino al prossimo prompt, cioè per
 * il resto di una corsa autonoma: qui non è stato verificato, l'eccezione è una precauzione. Costa il
 * --resume di quel turno, che nei transcript piccoli lo riporta coi blocchi doppi (la richiesta riesce
 * lo stesso). I risultati tornano comunque ricostruiti: è la loro copia a restare agganciata male.
 */
export function rebuild(tail: readonly SessionMessage[]): SessionMessage[] {
  const running = tail.at(-1)?.toolResults?.length ? tail.findLastIndex(isPrompt) : tail.length
  return tail.flatMap((m, i): SessionMessage[] => {
    if (m.role === 'assistant') {
      if (i > running) return [m]
      if (!m.text && !m.toolUses.length) return []
      return [{ role: 'assistant', text: m.text, toolUses: m.toolUses.map(u => ({ tool_use_id: u.tool_use_id, tool: u.tool, input: u.input, text: u.text, isError: u.isError })) }]
    }
    if (m.toolResults?.length) {
      return [{ role: 'user', text: m.text, toolUses: [], toolResults: m.toolResults.map(r => ({ tool_use_id: r.tool_use_id, text: r.text, isError: r.isError })) }]
    }
    return m.text ? [{ role: 'user', text: m.text, toolUses: [] }] : []
  })
}

/** Un comando slash che va al modello: la riga con cui il motore lo scrive (COMMAND_PROMPT). */
export function isCommand(m: SessionMessage): boolean {
  return m.role === 'user' && m.text.trimStart().startsWith(COMMAND_PROMPT)
}

/** Un messaggio nella forma che va al modello (`$.session.messages({ as: 'api' })`): di ogni blocco qui serve il testo. */
export type ApiRow = { role: 'user' | 'assistant'; content: readonly { type: string; text?: unknown }[] }

/** Ciò che il motore mette tra i blocchi di un messaggio user e che non è una riga né un'istruzione. */
const ENGINE_BLOCKS = ['<system-reminder>', '<local-command-caveat>']

/**
 * La coda coi comandi slash che riportano le loro istruzioni. Di un comando che va al modello il motore
 * passa all'hook la sola riga (`<command-message>…`): il testo del command o della skill sta in un messaggio
 * suo, che `e.messages` non porta, e la coda ricostruita lo perdeva (visto: 167 caratteri al posto di
 * 8 843). Nella forma API quel testo sono i blocchi che seguono la riga del comando nello stesso messaggio,
 * fino al blocco della riga dopo: qui tornano in fondo al testo del comando, senza gli involucri del motore.
 *
 * Le righe si cercano dall'ultima alla prima, ognuna prima di quella trovata dopo: due comandi uguali
 * prendono ciascuno il suo testo. Un comando che le istruzioni le porta già non ha blocchi suoi dopo di sé.
 */
export function withInstructions(tail: readonly SessionMessage[], api: readonly ApiRow[]): SessionMessage[] {
  // i blocchi dei messaggi user, in ordine: il testo (undefined se non è un blocco di testo) e il messaggio da cui vengono
  const blocks = api.flatMap((m, at) => (m.role === 'user' ? m.content.map(b => ({ at, text: b.type === 'text' && typeof b.text === 'string' ? b.text.trim() : undefined })) : []))
  const out = [...tail]
  let end = blocks.length
  for (let i = tail.length - 1; i >= 0; i--) {
    const m = tail[i]!
    const text = m.text.trim()
    if (m.role !== 'user' || !text) continue
    const at = blocks.findLastIndex((b, j) => j < end && b.text === text)
    if (at < 0) continue
    if (isCommand(m)) {
      const extra: string[] = []
      for (let j = at + 1; j < end && blocks[j]!.at === blocks[at]!.at && blocks[j]!.text !== undefined; j++) {
        const t = blocks[j]!.text!
        if (t && !ENGINE_BLOCKS.some(p => t.startsWith(p))) extra.push(t)
      }
      if (extra.length) out[i] = { ...m, text: [text, ...extra].join('\n') }
    }
    end = at
  }
  return out
}

/**
 * Il comando slash com'è scritto a mano (`/nome argomenti`), per la riga di un comando che la mod ha
 * ricostruito nella coda, con o senza le istruzioni che `withInstructions` le ridà: come messaggio user
 * qualunque il motore la scriverebbe a schermo per intero, tag compresi. I comandi che scrive il motore
 * non passano di qui: li disegna da sé. undefined per ogni altro testo.
 */
export function typedCommand(text: string): string | undefined {
  const t = text.trimStart()
  if (!t.startsWith(COMMAND_PROMPT)) return undefined
  const tags = /^(?:\s*<(command-[a-z]+)>[\s\S]*?<\/\1>)+/.exec(t)?.[0] ?? ''
  const name = /<command-name>([\s\S]*?)<\/command-name>/.exec(tags)?.[1]?.trim()
  const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(tags)?.[1]?.trim()
  return name ? [name, args].filter(Boolean).join(' ') : undefined
}

/** Cosa fa la mod di una compattazione: la lascia al resto della catena, la rifiuta, o la divide in testa e coda. */
export type Plan =
  | { kind: 'pass' }
  | { kind: 'skip'; reason: string }
  | { kind: 'compact'; head: SessionMessage[]; tail: SessionMessage[]; stress?: string }

/**
 * La decisione per una compattazione. Passano oltre: quelle dei subagenti, quelle che un'altra mod tratta
 * da sé (`/compact turn-forget …`) e quelle chieste dal motore quando nemmeno un taglio dentro il turno
 * lascia qualcosa da riassumere. Il riassunto anticipato è rifiutato: il motore lo calcolerebbe su tutta
 * la conversazione, e la mod gliene chiede uno sulla sola testa.
 */
export function plan(e: Pick<SessionCompactInput, 'trigger' | 'agentId' | 'instructions' | 'messages'>): Plan {
  if (e.agentId !== undefined) return { kind: 'pass' }
  if (e.trigger === 'precompute') return { kind: 'skip', reason: 'vcc-compact riassume al momento della compattazione' }
  const ins = e.instructions?.trim() ?? ''
  if (FOREIGN.some(p => ins === p || ins.startsWith(`${p} `))) return { kind: 'pass' }
  const { keep, stress } = parseRequest(ins)
  const manual = e.trigger === 'manual'
  const cut = chooseCut(e.messages, keep, !manual)
  const head = e.messages.slice(0, cut)
  if (!hasWork(head)) {
    return manual ? { kind: 'skip', reason: 'vcc-compact: niente da compattare, la conversazione sta tutta nella coda (keep:0 compatta tutto)' } : { kind: 'pass' }
  }
  return { kind: 'compact', head, tail: rebuild(e.messages.slice(cut)), ...(stress === undefined ? {} : { stress }) }
}
