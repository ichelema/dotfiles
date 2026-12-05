/**
 * La domanda a cui risponde il racconto del riassunto. La riceve una copia della sessione
 * (`$.model.fork`), che vede la conversazione com'è e scrive un passaggio di consegne lungo una scaletta
 * fissa: ciò che serve a chi riprende il lavoro, più che un riassunto di ciò che si è detto.
 *
 * Domanda e scaletta vengono da handoff-compact (https://github.com/trytofly94/handoff-compact), licenza
 * MIT, Copyright (c) 2026 trytofly94. Qui cambia questo: il passaggio di consegne non sostituisce tutta la conversazione, perché la coda
 * resta dopo di lui parola per parola, e non elenca file, commit e messaggi della persona, che la mod
 * estrae da sé (`summary.ts`). In più ha una sezione per le istruzioni della persona ancora valide: il
 * riassunto del motore le tiene, la scaletta di partenza no. E chiude con l'elenco dei file di regole letti
 * nella conversazione: la mod lo toglie dal racconto (`bindingOf`) e di quei file rimette il testo.
 */
import type { SessionMessage } from 'claude-code'
import { isPrompt, typedCommand } from './cut'
import { clip, oneLine } from './summary'

export const OUTLINE = [
  '1. GOAL: what should exist at the end, in one sentence.',
  '2. STANDING INSTRUCTIONS: what the user told you to do or to avoid that still applies, in the user\'s words.',
  '3. STATE: what is done, and what proves it (test, command, commit).',
  '4. IN PROGRESS: which step, which file, and why this one.',
  '5. NEXT STEP: concrete enough for a stranger to carry out.',
  '6. DECISIONS AND REASONS: what the code itself does not tell.',
  '7. RULED OUT: approaches tried or rejected, so nobody tries them again.',
  '8. BLOCKED / OPEN QUESTIONS: including what you meant to ask the user.',
  '9. FILES AND COMMITS TOUCHED: what changed in each and why.',
  '10. VERIFY: the command that shows whether the state is what this says.',
]

/** Il titolo che, in fondo al passaggio di consegne, apre l'elenco dei file di regole (`bindingOf`). */
const BINDING_TITLE = 'BINDING FILES'
/** La riga di quel titolo, comunque il modello la vesta (`## BINDING FILES`, `**BINDING FILES:**`). */
const BINDING_LINE = new RegExp(String.raw`^[\s#*_]*${BINDING_TITLE}\b`, 'i')
/** Una riga dell'elenco: un punto, o un numero seguito da un percorso (un numero da solo apre una sezione della scaletta). */
const BINDING_ITEM = /^\s*(?:[-*•]\s|\d+\.\s+[`'"]?[/~])/

/** Ciò che della conversazione resta dopo il passaggio di consegne, detto a chi lo scrive. */
function stays(tail: readonly SessionMessage[]): string {
  const first = tail[0]
  if (!first) return 'Of the conversation, at most your last reply stays after the handoff.'
  if (isPrompt(first)) {
    return `The conversation from the user's message that begins «${clip(oneLine(first.text), 120)}» onward stays, word for word, right after the handoff: do not retell it, and make sure the handoff still holds after it.`
  }
  const calls = tail.reduce((n, m) => n + m.toolUses.length, 0)
  return `The last ${calls} tool call${calls === 1 ? '' : 's'} of the turn in progress stay${calls === 1 ? 's' : ''} with ${calls === 1 ? 'its result' : 'their results'}, word for word, right after the handoff: do not retell ${calls === 1 ? 'it' : 'them'}, and make sure the handoff still holds after ${calls === 1 ? 'it' : 'them'}.`
}

/**
 * La domanda per `$.model.fork`. `tail` è la coda che resta; `stress` ciò che la persona ha chiesto di
 * evidenziare; `opener` il comando slash che ha aperto il turno tagliato, quando resta davanti alla coda.
 */
export function handoffPrompt(tail: readonly SessionMessage[], stress?: string, opener?: SessionMessage): string {
  return [
    'Write the handoff for this session NOW. It is about to replace the earlier part of this conversation; whatever it leaves out is gone afterwards.',
    stays(tail),
    ...(opener ? [`The command that opened that turn, «${typedCommand(opener.text) ?? 'a slash command'}», stays as well, with its full instructions: do not copy them out.`] : []),
    'Use no tools, reply with the handoff only.',
    'Prefer exact paths, commands, commit hashes and numbers over descriptions.',
    'The latest user message wins: if it changes the task or the plan, the next step follows it.',
    // senza la seconda metà haiku a volte traduce anche i titoli, storpiandoli («GOBIETTIVO»)
    'Write in the language the conversation is in, but keep the section titles of the outline exactly as they are written below.',
    'The lists of the files read, modified and created, of the commits and of the user\'s messages, and a short transcript, are added to the handoff automatically: do not copy them out.',
    '',
    'Outline. Every section must appear, with "nothing" if that is the answer:',
    ...OUTLINE,
    '',
    `After the outline, only if earlier in this conversation you read with the Read tool a file whose text is rules or instructions that the rest of the work must follow (project rules, conventions, a plan or a spec the user said to follow): end with a line "${BINDING_TITLE}:" and under it one line per file, "- " and its absolute path, the most important first. Not the files you only consulted (code, data, documents), and not CLAUDE.md or other files the system loads by itself. The current text of those files is attached to the handoff automatically: do not copy their rules out.`,
    ...(stress ? ['', `When compacting, the user asked to stress: ${stress}`] : []),
  ].join('\n')
}

/**
 * L'elenco dei file di regole che chiude un passaggio di consegne: il racconto senza l'elenco, e i file che
 * nomina. Vale solo un percorso tra quelli di `known`, i file che la conversazione ha letto davvero: la mod
 * ne rilegge il testo dal disco, e un percorso scritto dal modello non basta a farle aprire un file. Di una
 * riga conta il percorso più lungo che contiene, così non importa come il modello la scrive attorno.
 */
export function bindingOf(handoff: string, known: readonly string[]): { narrative: string; paths: string[] } {
  const lines = handoff.split('\n')
  const at = lines.findLastIndex(l => BINDING_LINE.test(l))
  if (at < 0) return { narrative: handoff, paths: [] }
  let end = at + 1
  while (end < lines.length && (!lines[end]!.trim() || BINDING_ITEM.test(lines[end]!))) end++
  const paths = lines.slice(at, end).flatMap(line => known.filter(p => line.includes(p)).sort((a, b) => b.length - a.length).slice(0, 1))
  return { narrative: [...lines.slice(0, at), ...lines.slice(end)].join('\n').trim(), paths: [...new Set(paths)] }
}
