/**
 * vcc-compact: una compattazione che tiene intatti gli ultimi turni.
 *
 * Ogni compattazione della conversazione principale (automatica, `/compact`, `/vcc-compact`) passa
 * dall'hook `session.compact`, che la divide in due (`cut.ts`): la testa esce dal contesto ed è
 * riassunta, la coda resta com'è. `/vcc-compact [keep:N] [cosa evidenziare]` la lancia a mano: `keep:N`
 * tiene gli ultimi N turni (0: nessuno), il resto del testo dice al riassunto cosa evidenziare. Le
 * stesse parole valgono dopo `/compact`.
 *
 * Il riassunto che resta nella conversazione è della mod (`compact.ts`): i file toccati, i commit, i
 * messaggi della persona e una trascrizione breve, estratti dai messaggi che escono (`summary.ts`), poi il
 * racconto, che scrive una copia della sessione (`handoff.ts`) o, se non risponde, il motore. Dei file di
 * regole che la conversazione ha letto, e che quella copia nomina, torna il testo, riletto dal disco. I messaggi
 * usciti finiscono numerati nell'archivio della mod (`archive.ts`), e la trascrizione li nomina coi loro
 * `#N`: il modello li rilegge col tool `vcc_recall` (`recall.ts`). Quando il motore compatta a metà turno,
 * la mod lascia al modello una nota di ripresa. Gli archivi delle sessioni ferme da più giorni di quanti il
 * motore tiene i transcript vanno via da soli.
 *
 * `/vcc-compact` fa eseguire `/compact` (`$.command.run`), non `$.session.compact`: quella passa da
 * tutti gli hook tranne quelli della mod che la chiama, e il motore riassumerebbe tutta la conversazione.
 *
 * Questo file lega a `$` ciò che `compact.ts` chiede al motore. L'hook `session.compact` non ha `.catch`:
 * il perché è in `compact.ts`.
 */
import type { EngineInterface, Register } from 'claude-code'
import { keepDays, lastNumber, number, OPENED, store, sweep, type RECALL_NAME, type RECALL_TOOL } from './archive'
import { compact, type Deps } from './compact'
import { SUMMARY_MARK, typedCommand } from './cut'
import { DESCRIPTION, INPUT_SCHEMA, recall } from './recall'

const COMMAND = 'vcc-compact'
// scritti per esteso: `claude plugin validate` legge da questo file che cosa la mod registra e ascolta
const RECALL: typeof RECALL_NAME = 'vcc_recall'
const RECALL_CALL: typeof RECALL_TOOL = 'mcp__vcc-compact__vcc_recall'

/** Dove stanno gli archivi di tutte le sessioni: `<config>/vcc-compact`. */
async function archiveRoot($: EngineInterface): Promise<string> {
  const config = (await $.env.get('CLAUDE_CONFIG_DIR')) ?? `${(await $.env.get('HOME')) ?? (await $.env.get('USERPROFILE'))}/.claude`
  return `${config}/vcc-compact`
}

/** La cartella dell'archivio di questa sessione. */
const archiveDir = async ($: EngineInterface) => `${await archiveRoot($)}/${await $.session.id()}`

const filesOf = async ($: EngineInterface, dir: string) => ((await $.fs.exists(dir)) ? (await $.fs.list(dir)).filter(f => f.kind === 'file').map(f => f.name) : [])

/**
 * Dà al modello `vcc_recall`, subito tra i suoi tool e non dietro ToolSearch: il riassunto lo nomina. Solo
 * in una sessione che ha un archivio: altrove il tool non avrebbe niente da leggere, e il suo schema
 * peserebbe su ogni richiesta.
 */
const offerRecall = ($: EngineInterface) =>
  $.tool.register({ name: RECALL, description: DESCRIPTION, inputSchema: INPUT_SCHEMA, isDeferred: false, isReadOnly: true, isConcurrencySafe: true })
    .catch(err => $.ui.log(`${RECALL} non registrato: ${err}`))

/**
 * Toglie gli archivi delle sessioni ferme da più giorni di quanti il motore tiene i transcript
 * (`cleanupPeriodDays`). Gira quando la mod archivia, non a ogni avvio: guarda una cartella per sessione.
 */
async function sweepOld($: EngineInterface): Promise<void> {
  try {
    const days = keepDays(await $.settings.read({ key: 'cleanupPeriodDays' }))
    const removed = await sweep({ entries: dir => $.fs.list(dir), remove: path => $.fs.remove(path) }, await archiveRoot($), await $.clock.now(), days)
    if (removed.length) $.ui.log(`archivi tolti perché fermi da più di ${days} giorni: ${removed.length}`)
  } catch (err) {
    $.ui.log(`pulizia degli archivi non riuscita: ${err}`)
  }
}

function deps($: EngineInterface): Deps {
  return {
    handoff: async prompt => {
      const r = await $.model.fork({ prompt })
      if (r.isAnswered) return r.text
      $.ui.log(`passaggio di consegne non scritto (${r.reason}): riassume il motore`)
      return undefined
    },
    // se l'archivio non si scrive resta una riga nel log
    archive: async (gone, after) => {
      try {
        const dir = await archiveDir($)
        const range = await store(
          {
            list: d => filesOf($, d),
            write: async (path, text) => {
              await $.fs.write(path, text)
            },
          },
          dir,
          gone,
          after,
        )
        if (range) {
          await offerRecall($)
          await sweepOld($)
        }
        return { dir, entries: range ? number(gone, range.from) : [] }
      } catch (err) {
        $.ui.log(`archivio non scritto: ${err}`)
        return undefined
      }
    },
    note: text => $.session.append({ message: { type: 'user', content: [{ type: 'text', text }] } }),
    api: () => $.session.messages({ as: 'api' }),
    // `summary` non manda richieste: i messaggi sono i token dell'ultima risposta meno le altre righe, stimate.
    // Senza quei token (subito dopo una compattazione) la riga è una stima del motore, non un conteggio.
    real: async () => {
      const { context } = await $.session.usage({ breakdown: 'summary' })
      return context.tokens === undefined ? undefined : context.breakdown?.categories.find(c => c.id === 'messages')?.tokens
    },
    read: path => $.fs.read(path),
    log: text => $.ui.log(text),
  }
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: COMMAND,
      description: 'Compatta la conversazione tenendo intatti gli ultimi turni',
      argumentHint: '[keep:N] [cosa evidenziare]',
    })
    // una sessione ripresa ha già il suo archivio; una nuova lo avrà alla prima compattazione (`deps`)
    try {
      const dir = await archiveDir($)
      if (lastNumber(await filesOf($, dir))) {
        await offerRecall($)
        // l'archivio di una sessione che si riapre serve ancora: la pulizia guarda questa data
        await $.fs.write(`${dir}/${OPENED}`, String(await $.clock.now()))
      }
    } catch (err) {
      $.ui.log(`archivio non letto all'avvio: ${err}`)
    }
    return next(e)
  })

  // Risponde qui, prima del controllo dei permessi, e non a `tool.run`: il tool legge solo l'archivio della
  // sessione, cioè messaggi che il modello ha già avuto davanti, e i suoi argomenti non nominano percorsi.
  on('tool.call', { tool: RECALL_CALL }, async ($, e) => {
    try {
      return { result: await recall({ list: dir => filesOf($, dir), read: path => $.fs.read(path) }, await archiveDir($), e) }
    } catch (err) {
      return { deny: `${RECALL}: the archive could not be read (${err})` }
    }
  })

  on('command.run', { command: COMMAND }, async ($, e) => {
    // $.command.run è rifiutato dentro un hook che il turno aspetta: parte appena il comando ha finito
    $.clock.after(0, () => {
      $.command.run({ command: 'compact', args: e.args }).catch(err => $.ui.log(`compattazione non partita: ${err}`))
    })
    return {}
  })

  // Il riassunto della mod è un messaggio user come gli altri, e a schermo il motore lo scriverebbe per
  // intero: resta una riga. Lo stesso per un comando slash ricostruito nella coda, che porta in fondo le sue
  // istruzioni: resta il comando com'è scritto a mano. La vista completa (ctrl+o) mostra tutto; il messaggio
  // non cambia. Con prismantis caricata queste righe arrivano qui perché la sua patch locale le lascia passare.
  on('ui.render', { component: 'UserMessage' }, (_$, e, next) => {
    const text = e.props.text.trim()
    if (e.props.isExpanded) return next(e)
    const line = text.startsWith(SUMMARY_MARK) ? `${SUMMARY_MARK} conversazione compattata: riassunto di ${text.split('\n').length} righe (ctrl+o lo mostra)` : typedCommand(text)
    return next(line === undefined ? e : { ...e, props: { ...e.props, text: line } })
  })

  on('session.compact', ($, e, next) => compact(deps($), e, next))
}
