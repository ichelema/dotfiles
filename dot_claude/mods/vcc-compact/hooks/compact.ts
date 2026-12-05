/**
 * Una compattazione, dall'evento alla risposta: il taglio (`cut.ts`), chi scrive il racconto, l'archivio
 * (`archive.ts`) e le sezioni (`summary.ts`). Ciò che serve dal motore arriva da fuori (`Deps`):
 * `register.ts` lo lega a `$`, `tests/compact.test.ts` a dei finti.
 *
 * Il racconto lo scrive una copia della sessione, lungo la scaletta di `handoff.ts`: legge la
 * conversazione dalla cache e sa cosa era in corso. Quando non risponde (una sessione appena ripresa non
 * ha ancora niente da copiare, la cache è scaduta, l'API sbaglia) il racconto è il riassunto del motore, a
 * cui passa la sola testa: la compattazione di sempre, con la coda tenuta.
 *
 * Prima di chiedere al motore (`next`) un errore fa saltare l'hook, e il motore compatta da solo. Dopo,
 * niente lancia: ripetere `next` ridarebbe il riassunto della sola testa, senza la coda.
 */
import type { SessionCompacted, SessionCompactInput, SessionCompactResult, SessionMessage } from 'claude-code'
import { number, type Entry } from './archive'
import { isCommand, isSummary, parseRequest, plan, rebuild, scaleOf, tokensOf, withInstructions, type ApiRow } from './cut'
import { bindingOf, handoffPrompt } from './handoff'
import { compose, empty, extract, lastRef, MAX_BINDING_CHARS, MAX_BINDING_FILES, merge, parse, type BoundFile, type Sections } from './summary'

export type Deps = {
  /** Il passaggio di consegne che una copia della sessione scrive rispondendo a `prompt`; undefined quando non risponde. */
  handoff: (prompt: string) => Promise<string | undefined>
  /**
   * Archivia i messaggi che escono dal contesto, numerati da dopo `after` e da dopo quelli già archiviati:
   * la cartella e le voci scritte, o undefined quando l'archivio non si scrive.
   */
  archive: (gone: readonly SessionMessage[], after: number) => Promise<{ dir: string; entries: Entry[] } | undefined>
  /** Lascia al modello una nota che legge alla prossima richiesta e che a schermo non compare. */
  note: (text: string) => Promise<unknown>
  /** La conversazione nella forma che va al modello: porta anche ciò che `e.messages` non ha, come le istruzioni di un comando slash. */
  api: () => Promise<readonly ApiRow[]>
  /** I token veri dei messaggi che l'ultima risposta ha letto (la riga «Messages» di /context); undefined se il motore non li ha. */
  real: () => Promise<number | undefined>
  /** Il testo di un file com'è adesso sul disco. */
  read: (path: string) => Promise<string>
  log: (text: string) => void
}

/**
 * I file che la testa ha letto col tool Read: coi file di regole di prima, i soli di cui la mod rilegge il
 * testo. Una lettura negata o fallita non conta: il modello quel file non l'ha avuto, e la mod, che legge
 * senza chiedere permessi, non glielo dà.
 */
function readPaths(head: readonly SessionMessage[]): string[] {
  const done = new Set(head.flatMap(m => m.toolResults ?? []).filter(r => !r.isError).map(r => r.tool_use_id))
  return head.flatMap(m => m.toolUses).flatMap(u => {
    const input: unknown = u.input
    const path = u.tool === 'Read' && done.has(u.tool_use_id) && typeof input === 'object' && input !== null ? (input as Record<string, unknown>).file_path : undefined
    return typeof path === 'string' && path ? [path] : []
  })
}

/**
 * I file di regole di cui torna il testo: letti adesso dal disco, i primi che stanno nei due tetti. Uno che
 * non si legge o che non ci sta resta nell'elenco col solo percorso, e la sua riga dice di rileggerlo.
 */
async function attach(deps: Deps, paths: readonly string[]): Promise<BoundFile[]> {
  const files: BoundFile[] = []
  let chars = 0
  for (const path of paths) {
    if (files.length === MAX_BINDING_FILES) break
    const text = await deps.read(path).catch(err => {
      deps.log(`file di regole non riletto (${path}): ${err}`)
      return ''
    })
    if (!text.trim() || chars + text.length > MAX_BINDING_CHARS) continue
    chars += text.length
    files.push({ path, text })
  }
  return files
}

/**
 * Di quanto i token veri superano la stima del taglio (`scaleOf`). Serve solo al taglio a token: con
 * `keep:N`, e per ciò che la mod non compatta, non si legge niente. Se il motore non ha il conteggio o non
 * risponde vale 1, la stima com'è; quando non risponde nel log resta una riga.
 */
async function calibration(deps: Deps, e: SessionCompactInput): Promise<number> {
  if (e.agentId !== undefined || e.trigger === 'precompute' || parseRequest(e.instructions).keep !== undefined) return 1
  try {
    const real = await deps.real()
    return real === undefined ? 1 : scaleOf(real, await deps.api())
  } catch (err) {
    deps.log(`stima dei token non calibrata: ${err}`)
    return 1
  }
}

/**
 * La coda coi comandi slash che riportano le loro istruzioni (`withInstructions`). La forma API si legge solo
 * quando la coda ha un comando; se non si legge la coda resta com'è, e nel log resta una riga.
 */
async function instructed(deps: Deps, tail: SessionMessage[]): Promise<SessionMessage[]> {
  if (!tail.some(isCommand)) return tail
  try {
    return withInstructions(tail, await deps.api())
  } catch (err) {
    deps.log(`istruzioni dei comandi slash non rilette: ${err}`)
    return tail
  }
}

/**
 * Ciò che il modello legge alla ripresa di un turno compattato a metà. Lì prosegue dal risultato di un
 * tool, senza un prompt nuovo, e il riassunto sta in cima alla conversazione, lontano dall'ultima cosa letta:
 * senza la nota, nel caso «auto» di tests/e2e.mjs haiku chiudeva il turno guardando solo l'ultimo risultato
 * in 4 corse su 16; con la nota in 0 su 16 (e 0 su 8 quando compatta il motore, che non tiene una coda).
 *
 * Non dice che il riassunto può sbagliare: detto così, il modello andava a verificarlo nell'archivio prima
 * di proseguire.
 */
export const RESUME_NOTE = 'The earlier part of this conversation was compacted while this task was in progress. The summary at the start of the conversation holds the request, what is already done and what is still pending; the messages kept after it are more recent, so where they go further than the summary they are the current state. Take the request and the pending work from that summary and continue the task from where it stopped. Do not mention this note.'

/**
 * L'ultima risposta della testa, quando la testa finisce con quella. Resta dopo il riassunto, come fa il
 * motore col suo: il prompt che apre la coda le risponde («sì, procedi»), e senza di lei non si sa a cosa.
 */
function lastReply(head: readonly SessionMessage[]): SessionMessage[] {
  const last = head.at(-1)
  return last?.role === 'assistant' && last.text.trim() && !last.toolUses.length ? [last] : []
}

/**
 * Il riassunto della mod: le sezioni estratte dai messaggi della testa che escono dal contesto, fuse con
 * quelle del riassunto di prima, e il racconto. Quei messaggi finiscono nell'archivio. `kept` sono i
 * messaggi della testa che restano dopo il riassunto: saranno archiviati e trascritti dalla compattazione
 * che li toglie. `before` sono le sezioni del riassunto di prima, `binding` i file di regole che il
 * passaggio di consegne nomina: coi file di regole di prima tornano nel riassunto col loro testo (`attach`).
 */
async function summarize(deps: Deps, head: readonly SessionMessage[], kept: readonly SessionMessage[], narrative: string, before: Sections, binding: readonly string[]): Promise<SessionMessage> {
  const staying = new Set(kept.map(m => m.handle))
  const gone = head.filter(m => m.handle === undefined || !staying.has(m.handle))
  const saved = await deps.archive(gone, lastRef(before))
  // senza archivio la trascrizione non nomina i #N: non ci sarebbe dove leggerli
  const sections = merge(before, { ...extract(saved?.entries ?? number(gone, 1), saved !== undefined), binding: [...binding] })
  return { role: 'user', text: compose(narrative, sections, saved?.dir, await attach(deps, sections.binding)), toolUses: [] }
}

export async function compact(base: Deps, e: SessionCompactInput, next: (e: SessionCompactInput) => Promise<SessionCompactResult>): Promise<SessionCompactResult> {
  // la forma API serve alla scala del taglio e ai comandi della coda: si legge una volta
  let rows: Promise<readonly ApiRow[]> | undefined
  const deps: Deps = { ...base, api: () => (rows ??= base.api()) }
  const scale = await calibration(deps, e)
  const first = plan(e, scale)
  // Il comando slash che ha aperto il turno tagliato resta davanti alla coda: ricostruito come lei, con le
  // istruzioni che riprende dalla forma API come un comando della coda. Il posto lo prende dalla coda, che
  // per questo si taglia una seconda volta sapendo quanto pesa; se il posto non c'è, il comando non resta.
  const command = first.kind === 'compact' && first.opener ? await instructed(deps, rebuild([first.opener])) : []
  const p = command.length ? plan(e, scale, command.reduce((sum, m) => sum + tokensOf(m), 0)) : first
  if (p.kind === 'pass') return next(e)
  if (p.kind === 'skip') return { skip: p.reason }

  const opener = p.opener ? command : []
  const tail = await instructed(deps, p.tail)
  // Una compattazione del motore senza coda toglie anche l'ultimo passo, e la copia della sessione non l'ha
  // visto: legge la conversazione com'era all'ultima richiesta. Lì racconta il motore, che riassume ciò che riceve.
  const blind = e.trigger !== 'manual' && !tail.length
  const handoff = blind ? undefined : await deps.handoff(handoffPrompt(tail, p.stress, opener[0])).catch(err => {
    deps.log(`passaggio di consegne non scritto: ${err}`)
    return undefined
  })
  // l'elenco dei file di regole che chiude il passaggio di consegne esce dal racconto e va tra le sezioni
  const before = parse(p.head.findLast(isSummary)?.text ?? '')
  const bound = bindingOf(handoff ?? '', [...readPaths(p.head), ...before.binding])
  let narrative = bound.narrative.trim()
  let kept: readonly SessionMessage[] = lastReply(p.head)
  // ciò che la risposta porta oltre ai messaggi, e il riassunto da tenere se quello della mod non si scrive
  let measured: Omit<SessionCompacted, 'messages' | 'tokensAfter'> = {}
  let core: SessionMessage | undefined
  if (!narrative) {
    const { instructions: _, ...rest } = e
    const r = await next(p.stress === undefined ? { ...rest, messages: p.head } : { ...rest, messages: p.head, instructions: p.stress })
    if (r.skip !== undefined) return r
    // Il motore risponde col suo riassunto e con l'ultima risposta della testa, tenuta col suo handle. Seguita
    // da altri messaggi quella risposta diventa una copia nel transcript, doppia dopo un --resume: torna
    // ricostruita come la coda (`rebuild`).
    const [first, ...others] = r.messages
    if (!first) return r
    // la misura che il motore ha preso dopo il suo riassunto non conta la coda né le sezioni della mod
    const { tokensAfter: __, messages: ___, ...counts } = r
    ;[narrative, kept, core, measured] = [first.text, others, first, counts]
  }

  const text = narrative
  // il comando che resta non esce dal contesto: come `kept`, lo archivia la compattazione che lo toglie
  const summary = await summarize(deps, p.head, p.opener ? [...kept, p.opener] : kept, text, before, bound.paths).catch((err): SessionMessage => {
    deps.log(`sezioni del riassunto non scritte: ${err}`)
    return core ?? { role: 'user', text: compose(text, empty()), toolUses: [] }
  })
  const after = [...opener, ...rebuild(kept), ...tail]
  // Una compattazione del motore dopo cui la conversazione finisce in un risultato tool cade a metà turno: il
  // modello riprende da lì (anche senza coda: il motore tiene da sé l'ultimo passo). La nota aspetta la
  // prossima richiesta e ci arriva subito dopo quel risultato.
  if (e.trigger === 'auto' && after.at(-1)?.toolResults?.length) {
    await deps.note(RESUME_NOTE).catch(err => deps.log(`nota di ripresa non lasciata: ${err}`))
  }
  return { ...measured, messages: [summary, ...after] }
}
