import type { Register } from 'claude-code'
import { parseFrontmatter, type Yaml } from './frontmatter'

// Alias di ~/.litellm/litellm_config.yaml. È anche la "pillola avvelenata": se l'hook
// fallisse, il motore manderebbe la richiesta ad api.anthropic.com con questo nome
// e riceverebbe un errore visibile, mai un ripiego silenzioso su Claude.
const MODEL = 'claude-gpt-6-2-sol-xhigh'
const LITELLM = 'http://127.0.0.1:4000'

const PROMPT = `Sei un subagente al servizio di un orchestratore, dentro Claude Code.
Operi in autonomia: l'orchestratore non può rispondere mentre lavori.
Leggi i file rilevanti prima di concludere: non speculare.
Prima di ogni gruppo di chiamate ai tool scrivi una riga breve su cosa stai per fare e perché.
Fermati solo per azioni distruttive o veri cambi di perimetro.
Chiudi con una sintesi breve: cosa hai fatto, cosa hai verificato, cosa resta aperto.`

// schemi ridotti dei tool built-in (il motore non li espone alle mod);
// il motore esegue il tool con questi argomenti. Allineare a mano se Claude Code li cambia.
const str = { type: 'string' }
const int = { type: 'integer' }
const TOOLS = [
  { name: 'Read', description: 'Legge un file: testo con numeri di riga, immagini, PDF.', input_schema: { type: 'object', properties: { file_path: str, offset: int, limit: int }, required: ['file_path'] } },
  { name: 'Grep', description: 'Cerca un pattern (ripgrep) nei file.', input_schema: { type: 'object', properties: { pattern: str, path: str, glob: str, output_mode: { type: 'string', enum: ['content', 'files_with_matches', 'count'] }, '-i': { type: 'boolean' }, '-C': int, head_limit: int }, required: ['pattern'] } },
  { name: 'Glob', description: 'Elenca i file che corrispondono a un glob.', input_schema: { type: 'object', properties: { pattern: str, path: str }, required: ['pattern'] } },
  { name: 'LSP', description: 'Interroga il language server del file: definizioni, riferimenti, simboli, hover, implementazioni, gerarchia di chiamate. line e character partono da 1.', input_schema: { type: 'object', properties: { operation: { type: 'string', enum: ['goToDefinition', 'findReferences', 'hover', 'documentSymbol', 'workspaceSymbol', 'goToImplementation', 'prepareCallHierarchy', 'incomingCalls', 'outgoingCalls'] }, filePath: str, line: int, character: int, query: { type: 'string', description: 'Solo per workspaceSymbol: nome o parte del simbolo; con query vuota molti server non rispondono.' } }, required: ['operation', 'filePath', 'line', 'character'] } },
  { name: 'Bash', description: 'Esegue un comando bash e restituisce il suo output.', input_schema: { type: 'object', properties: { command: str, description: str, timeout: int }, required: ['command'] } },
  { name: 'Edit', description: 'Sostituisce old_string (unica nel file) con new_string.', input_schema: { type: 'object', properties: { file_path: str, old_string: str, new_string: str, replace_all: { type: 'boolean' } }, required: ['file_path', 'old_string', 'new_string'] } },
  { name: 'Write', description: 'Scrive un file, sovrascrivendolo se esiste.', input_schema: { type: 'object', properties: { file_path: str, content: str }, required: ['file_path'] } },
  { name: 'Skill', description: "Invoca una skill dell'elenco delle skill disponibili, per nome esatto (plugin:skill per quelle dei plugin): il contenuto della skill arriva come messaggio successivo. Usala quando il task rientra in una skill elencata.", input_schema: { type: 'object', properties: { skill: { type: 'string', description: "Nome esatto della skill dall'elenco." }, args: { type: 'string', description: 'Argomenti facoltativi per la skill.' } }, required: ['skill'] } },
  // Solo per i gemelli che lo elencano in `tools:` (vedi OPT_IN): il motore lancia il subagente e
  // il suo report torna come messaggio successivo.
  { name: 'Agent', description: 'Lancia un subagente di Claude Code e ne restituisce il report. Il subagente parte senza il tuo contesto: nel prompt metti tutto ciò che gli serve. Usalo solo quando le tue istruzioni lo chiedono.', input_schema: { type: 'object', properties: { description: { type: 'string', description: 'Etichetta breve del compito (3-5 parole).' }, prompt: { type: 'string', description: 'Il compito completo per il subagente.' }, subagent_type: { type: 'string', description: 'Tipo di agente, es. trinity:reviewer.' }, model: { type: 'string', enum: ['sonnet', 'opus', 'haiku', 'fable'], description: 'Modello del subagente; assente: quello del tipo di agente.' }, effort: { type: 'string', enum: ['low', 'medium', 'high', 'xhigh', 'max'], description: 'Effort del subagente; assente: quello del tipo di agente.' } }, required: ['description', 'prompt'] } },
  // Tool MCP (schemi da tools/list del server, ridotti): il modello li riceve solo se la sessione li ha (vedi `present`).
  { name: 'mcp__context7__resolve-library-id', description: "Context7: risolve il nome di una libreria in un ID Context7 (/org/project). Chiamalo prima di query-docs, salvo un ID già noto. Al massimo 3 chiamate per domanda.", input_schema: { type: 'object', properties: { libraryName: { type: 'string', description: "Nome ufficiale della libreria (es. 'Next.js')." }, query: { type: 'string', description: 'Cosa cercare nella documentazione; serve a ordinare i risultati. Niente dati riservati.' } }, required: ['query', 'libraryName'] } },
  { name: 'mcp__context7__query-docs', description: 'Context7: documentazione ed esempi aggiornati di una libreria, per ID Context7. Al massimo 3 chiamate per domanda.', input_schema: { type: 'object', properties: { libraryId: { type: 'string', description: "ID Context7 esatto (es. '/vercel/next.js' o '/org/project/version')." }, query: { type: 'string', description: 'Un solo concetto, specifico. Niente dati riservati.' }, language: { type: 'string', description: "Linguaggio del codice (es. 'Ruby', 'C'): ordina gli esempi in quel linguaggio." } }, required: ['libraryId', 'query'] } },
  // Il motore (2.1.295) consegna il report del subagente solo tramite questa chiamata: è l'ultima azione del run.
  { name: 'SubagentHandback', description: 'Consegna il report finale al chiamante e termina il run. Chiamalo come ultima azione, con il report completo in message.', input_schema: { type: 'object', properties: { message: str }, required: ['message'] } },
]
// Tool che un gemello riceve solo se li elenca: senza `tools:` (e per il worker) valgono gli altri.
const OPT_IN = ['Agent']
const DEFAULT = TOOLS.map(t => t.name).filter(t => !OPT_IN.includes(t))


type Call ={ id: string; name: string; json: string }
type Chunk = { kind: 'text' | 'thinking'; index: number; text: string }
const ERR = (text: string) => `[litellm-bridge] ${text}`
const EMPTY = /^\s*(\{\s*\})?\s*$/ // argomenti assenti: '' oppure '{}'

// Override per chiamata: riga `[litellm-model: <alias>]` nel prompt del subagente (il tool Agent accetta solo
// alias Claude in `model`). Alias validi: quelli di GET /v1/models del proxy, letti a inizio sessione, tolti
// gli alias Claude che i launcher usano per rimappare i modelli. Proxy irraggiungibile: vale ogni claude-*
// non Claude, e un alias inesistente dà un errore LiteLLM visibile. Un alias non valido ferma il passo con
// un errore visibile, mai un ripiego su Claude o sul modello predefinito.
// Cercata in tutto il primo messaggio, che può portare anche promemoria del motore oltre al prompt; solo
// caratteri da alias, così il segnaposto `[litellm-model: <alias LiteLLM>]` delle istruzioni non conta.
const OVERRIDE = /^\s*\[litellm-model:\s*([\w.-]+)\s*\]/m
// Vecchio nome della riga: errore visibile invece di un override ignorato in silenzio (le sessioni aperte
// prima del cambio hanno ancora le istruzioni con [gpt-model: …]).
const RENAMED = /^\s*\[gpt-model:\s*([\w.-]+)\s*\]/m
const CLAUDE = /^claude-(?:opus|sonnet|haiku|fable)(?:-|$)/
const HINT = ' Per un altro modello o effort metti nel prompt la riga [litellm-model: <alias LiteLLM>], es. [litellm-model: claude-gpt-6-3-astra-high], per Gemini 4 Neon [litellm-model: claude-gemini-4-neon] o, per DeepSeek Flash, [litellm-model: claude-deepseek-flash-high].'
const promptText = (m: any): string =>
  typeof m?.content === 'string' ? m.content
    : (Array.isArray(m?.content) ? m.content : []).filter((b: any) => b?.type === 'text').map((b: any) => b.text).join('\n')

// Il transcript salva testo e tool_use dello stesso passo come messaggi assistant separati; DeepSeek
// (reasoning sempre attivo) risponde 400 "content[].thinking … must be passed back" a due assistant
// consecutivi senza thinking, mentre accetta lo stesso contenuto in un solo messaggio. Per l'API
// Anthropic le due forme sono equivalenti: unisco per tutti i modelli, senza toccare gli oggetti del motore.
const blocks = (c: any): any[] => typeof c === 'string' ? [{ type: 'text', text: c }] : Array.isArray(c) ? c : []
const mergeAssistant = (messages: any[]) => messages.reduce((out: any[], m) => {
  const last = out[out.length - 1]
  if (m?.role === 'assistant' && last?.role === 'assistant') out[out.length - 1] = { ...last, content: [...blocks(last.content), ...blocks(m.content)] }
  else out.push(m)
  return out
}, [])

type Spec = { prompt: string; tools: string[] }
// Agenti serviti dalla mod, per tipo: il worker interno più i gemelli letti da agents/*.md di Trinity.
const AGENTS: Record<string, Spec> = { 'litellm-bridge:worker': { prompt: PROMPT, tools: DEFAULT } }

// Lista del frontmatter: lista YAML o stringa con le voci separate da virgole (`tools: Read, Bash`).
const toList = (v: Yaml): Yaml[] => (Array.isArray(v) ? v : String(v).split(','))
  .map(s => typeof s === 'string' ? s.trim() : s).filter(s => s !== '' && s !== null)

// `disallowedTools` toglie un tool anche dallo schema mandato al modello: nome esatto, o con `*` che vale
// qualsiasi testo (`mcp__hindsight__*`). Un pattern con argomenti (`Bash(rm:*)`) limita solo alcune chiamate:
// lo applica il motore e il tool resta al modello.
const disallowed = (patterns: string[]) => (tool: string) => patterns.some(p => p.includes('*')
  ? new RegExp(`^${p.split('*').map(s => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`).test(tool)
  : p === tool)

// Campi del frontmatter che il motore applica al gemello come a un agente nativo, con i tipi che vuole
// `$.agent.register`. Fuori: `model` (il gemello usa `litellm-model`), `effort` (quello di LiteLLM viene dal
// suffisso dell'alias), `color` ed `experimental` (`register` non li prende), `name`, `description`, `tools`.
const ENGINE_FIELDS = ['disallowedTools', 'permissionMode', 'mcpServers', 'hooks', 'maxTurns', 'autoCompactWindow', 'skills', 'initialPrompt', 'memory', 'background', 'omitClaudeMd', 'isolation']
const LISTS = ['disallowedTools', 'mcpServers', 'skills']
const FLAGS = ['background', 'omitClaudeMd'] // `register` li prende solo come `true`
const engineFields = (fields: Record<string, Yaml>) => {
  const out: Record<string, Yaml> = {}
  for (const k of ENGINE_FIELDS) {
    const v = fields[k]
    if (v === undefined || v === null) continue
    if (FLAGS.includes(k)) { if (v === true) out[k] = true }
    else out[k] = LISTS.includes(k) ? toList(v) : v
  }
  return out
}

export const register: Register = on => {
  let key = ''
  let curl = 'curl'
  let aliases: string[] | null = null // alias per l'override; null: lista non letta

  on('session.start', async ($, e, next) => {
    // `next` per primo: se il motore ricarica la mod mentre l'hook aspetta i processi, il modulo vecchio
    // non deve più chiamare nulla dopo il rifiuto (vedi il catch).
    const started = await next(e)
    try {
      key = (await $.process.run(['bash', '-c', 'cat ~/.litellm/master-key.txt'])).stdout.trim()
      // Su Windows il curl nativo parte in 54 ms contro i 156 ms del build MSYS; su Linux `curl` dal PATH.
      const root = await $.env.get('SystemRoot')
      if (root) curl = `${root}\\System32\\curl.exe`
      try {
        const r = await $.process.run([curl, '-sS', '-m', '5', '-H', `x-litellm-api-key: Bearer ${key}`, `${LITELLM}/v1/models`])
        const ids: unknown[] = JSON.parse(r.stdout).data.map((m: any) => m.id)
        const list = ids.filter((id): id is string => typeof id === 'string' && id.startsWith('claude-') && !CLAUDE.test(id))
        aliases = list.length ? list : null
      } catch { aliases = null }
      await $.agent.register({
        name: 'worker',
        description: 'Subagente generico su un modello non-Claude via LiteLLM (predefinito GPT-6.2 Sol xhigh): secondo parere indipendente, review avversaria, analisi e implementazione.' + HINT,
        prompt: PROMPT,
        model: MODEL,
        tools: DEFAULT,
      })
      // Agenti Trinity con `litellm-model:` nel frontmatter → gemello litellm-bridge:<nome>: stesso prompt,
      // descrizione e tool, modello LiteLLM (l'effort viene dal suffisso dell'alias, es. -sol-xhigh), e i campi
      // del frontmatter che il motore applica come a un agente nativo (ENGINE_FIELDS).
      // Tool senza schema nella mod (MCP fuori da TOOLS) vengono scartati: il modello non potrebbe chiamarli.
      // Lettura con $.fs e non con un ciclo bash: il ciclo costava 3,3 s di avvio, la finestra in cui un reload
      // della mod rende inutile il lavoro.
      const dir = await $.env.get('TRINITY_PLUGIN_DIR')
      if (dir) {
        const files = (await $.fs.list(`${dir}/agents`)).filter(f => f.kind === 'file' && f.name.endsWith('.md')).map(f => f.name).sort()
        for (const file of files) {
          const name = file.slice(0, -'.md'.length)
          const { fields, body } = parseFrontmatter(await $.fs.read(`${dir}/agents/${file}`))
          const model = fields['litellm-model']
          if (typeof model !== 'string' || !model) continue
          const wanted = fields.tools != null ? toList(fields.tools).map(String) : DEFAULT
          const off = disallowed(fields.disallowedTools != null ? toList(fields.disallowedTools).map(String) : [])
          const tools = TOOLS.map(t => t.name).filter(t => (wanted.includes(t) || t === 'SubagentHandback') && !off(t))
          AGENTS[`litellm-bridge:${name}`] = { prompt: body, tools }
          const spec = {
            name,
            description: `[LiteLLM ${model}] ${String(fields.description ?? '')} Usalo solo quando il command o l'utente chiede esplicitamente un modello non-Claude; altrimenti usa trinity:${name}.${HINT}`,
            prompt: body,
            model,
            tools,
          }
          try {
            await $.agent.register({ ...spec, ...engineFields(fields) } as typeof spec)
          } catch (err) {
            // Il motore rifiuta lo spec se un campo non passa il suo schema: il gemello resta, con i soli campi
            // di base e la ragione nella descrizione, e i gemelli seguenti si registrano lo stesso.
            const why = String(err instanceof Error ? err.message : err).slice(0, 300)
            await $.agent.register({ ...spec, description: `${spec.description} ${ERR(`campi del frontmatter rifiutati dal motore e ignorati: ${why}`)}` })
          }
        }
      }
    } catch (err) {
      // Reload della mod a metà hook (plugin sincronizzati, worker riavviato): il motore rifiuta le chiamate
      // del modulo vecchio e ripete session.start sul nuovo, che registra di nuovo gli agenti. Il rifiuto non
      // è un errore: senza questo catch il motore mostra "session.start hook skipped" a inizio sessione.
      if (!String(err instanceof Error ? err.message : err).includes('no longer loaded')) throw err
    }
    return started
  })

  on('turn.step', async function* ($, e, next) {
    const type = e.agentId === undefined ? undefined : (await $.agent.list()).find(a => a.id === e.agentId)?.type
    const spec = type ? AGENTS[type] : undefined
    if (!spec) return yield* next(e)

    const toolUses: { name: string; input: unknown }[] = []
    // Tool call per indice di blocco: trattenute fino a fine risposta (vedi `lost`).
    const calls: Record<number, Call> = {}
    const usage = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, model: e.model }
    let answer = ''
    let stopReason: 'end_turn' | 'tool_use' | 'max_tokens' = 'end_turn'
    let done = false
    let lost = false // un blocco tool_use ha chiuso senza argomenti
    let maxIndex = -1
    let raw = '' // righe non SSE: corpo di un errore HTTP o stderr di curl

    const setUsage = (u: any, model?: string) => {
      usage.model = model ?? usage.model
      usage.output_tokens = u.output_tokens ?? usage.output_tokens; usage.input_tokens = u.input_tokens ?? usage.input_tokens
      usage.cache_read_input_tokens = u.cache_read_input_tokens ?? usage.cache_read_input_tokens; usage.cache_creation_input_tokens = u.cache_creation_input_tokens ?? usage.cache_creation_input_tokens
    }

    // Traduce un evento SSE di /v1/messages nei chunk del motore; aggiorna lo stato.
    const handle = (ev: any): Chunk[] => {
      const i: number = ev.index ?? 0
      if (i > maxIndex) maxIndex = i
      switch (ev.type) {
        case 'message_start': { usage.model = ev.message?.model ?? e.model; return [] }
        case 'content_block_start': { const b = ev.content_block ?? {}
          if (b.type === 'tool_use') { calls[i] = { id: b.id, name: b.name, json: '' }; return [] }
          if (b.type === 'text' && b.text) { answer += b.text; return [{ kind: 'text', index: i, text: b.text }] }
          return [] }
        case 'content_block_delta': { const d = ev.delta ?? {}
          if (d.type === 'text_delta') { answer += d.text; return [{ kind: 'text', index: i, text: d.text }] }
          if (d.type === 'thinking_delta') return [{ kind: 'thinking', index: i, text: d.thinking }]
          if (d.type === 'input_json_delta' && calls[i]) calls[i].json += d.partial_json
          return [] }
        case 'content_block_stop': { const c = calls[i]; if (c && EMPTY.test(c.json)) lost = true; return [] }
        case 'message_delta': { stopReason = ev.delta?.stop_reason ?? stopReason; setUsage(ev.usage ?? {}); done = true; return [] } // LiteLLM mette l'usage completo qui
        case 'error': { const m = ERR(`LiteLLM: ${JSON.stringify(ev.error).slice(0, 500)}`); answer += m; done = true; return [{ kind: 'text', index: i, text: m }] }
        default: return []
      }
    }

    const messages = await $.session.messages({ as: 'api', agentId: e.agentId })
    if (!Array.isArray(messages)) raw = `transcript non leggibile: ${messages.deny}`
    else {
      // SubagentHandback esiste solo quando il motore lo annuncia nel primo messaggio del subagente
      // (modalità auto); altrove il modello sprecherebbe chiamate su un tool assente.
      const handback = JSON.stringify(messages[0]).includes('SubagentHandback(')
      // Il modello riceve solo i tool che il motore può eseguire (pool della sessione). Un MCP con il server
      // non connesso fallirebbe; un built-in assente (Grep e Glob in una build che li toglie) farebbe
      // rispondere "No such tool" e costerebbe una chiamata. Lista non leggibile: restano i built-in, cadono gli MCP.
      const pool = await $.tool.list().then(l => new Set(l.map(t => t.name)), () => null)
      const tools = TOOLS.filter(t => spec.tools.includes(t.name) && (t.name !== 'SubagentHandback' || handback)
        && (t.name.startsWith('mcp__') ? pool?.has(t.name) : t.name === 'SubagentHandback' || !pool || pool.has(t.name)))
      // Riassunto del ragionamento in streaming (chunk `thinking` nel pannello). Con `thinking` nella
      // richiesta LiteLLM ignora il reasoning_effort della config: l'effort va ripetuto qui, letto dal
      // suffisso dell'alias (claude-gpt-…-xhigh). Suffisso sconosciuto: niente thinking, resta la config.
      const first = promptText(messages[0])
      const wanted = OVERRIDE.exec(first)?.[1]
      const renamed = !wanted && RENAMED.exec(first)?.[1]
      const invalid = wanted && !(aliases ? aliases.includes(wanted) : wanted.startsWith('claude-') && !CLAUDE.test(wanted))
      if (renamed || invalid) {
        const m = ERR(renamed ? `la riga [gpt-model: …] ora si chiama [litellm-model: …]: riscrivi il prompt con [litellm-model: ${renamed}].`
          : `alias "${wanted}" non valido per [litellm-model: …]. ${aliases ? `Alias disponibili: ${aliases.join(', ')}.` : 'Serve un alias LiteLLM claude-* non Claude (lista del proxy non letta a inizio sessione).'}`)
        yield { kind: 'text', index: 0, text: m }
        yield { kind: 'stop', stopReason: 'end_turn', usage }
        return { turnId: e.turnId, index: e.index, answer: m, toolUses, stopReason: 'end_turn', usage }
      }
      const model = wanted ?? e.model
      const effort = model.split('-').pop() ?? ''
      const think = ['low', 'medium', 'high', 'xhigh', 'max'].includes(effort) ? { thinking: { type: 'adaptive', summary: 'detailed' }, output_config: { effort } } : {}
      // Affinità di cache: il provider chatgpt di LiteLLM manda al backend l'header `session_id` preso da
      // `litellm_session_id`; senza, usa un uuid nuovo a ogni chiamata e la cache del prefisso si perde
      // (misurato: 3 hit su 4 con la chiave, 1 su 4 senza). Un id per run del subagente.
      const req = { model, max_tokens: 32000, system: `${spec.prompt}\n\nDirectory di lavoro: ${await $.session.cwd()}`, tools, messages: mergeAssistant(messages), litellm_session_id: e.agentId, ...think }
      const argv = [curl, '-sS', '-X', 'POST', `${LITELLM}/v1/messages`, '-H', 'content-type: application/json', '-H', 'anthropic-version: 2023-06-01', '-H', `x-litellm-api-key: Bearer ${key}`, '--data-binary', '@-']
      // curl via $.process.spawn perché $.http.fetch abortisce a 30 s fissi e non fa streaming;
      // spawn non ha tetto di tempo e il budget dell'hook conta solo il codice qui, non l'attesa dei pezzi.
      const proc = $.process.spawn({ argv: [...argv, '-N'], input: JSON.stringify({ ...req, stream: true }) })
      let buf = ''
      for await (const piece of proc) {
        if (piece.stream === 'stderr') { raw += piece.text; continue }
        buf += piece.text
        const lines = buf.split('\n'); buf = lines.pop() ?? ''
        for (const line of lines) {
          if (line.startsWith('data: ')) { let ev; try { ev = JSON.parse(line.slice(6)) } catch { continue } for (const c of handle(ev)) yield c }
          else if (line && !line.startsWith('event:') && !line.startsWith(':')) raw += line
        }
      }
      raw += buf

      let final = Object.keys(calls).map(Number).sort((a, b) => a - b).map(i => [i, calls[i]!] as const)
      if (lost) {
        // LiteLLM#45348 — in streaming il provider chatgpt manda le tool call parallele senza
        // argomenti. Ripeto SOLO questo passo senza streaming e uso quelle tool call (il testo è già
        // uscito in streaming). Togliere quando LiteLLM rilascia la PR #45356.
        const r = await $.process.run(argv, { stdin: JSON.stringify(req), timeoutMs: 600000 })
        let reply: any = null; try { reply = JSON.parse(r.stdout) } catch {}
        if (Array.isArray(reply?.content)) {
          final = reply.content.filter((b: any) => b.type === 'tool_use').map((b: any, k: number) => [maxIndex + 1 + k, { id: b.id, name: b.name, json: JSON.stringify(b.input ?? {}) }] as const)
          stopReason = reply.stop_reason ?? stopReason; setUsage(reply.usage ?? {}, reply.model); done = true
        } else { final = []; stopReason = 'end_turn'; done = false; raw += `ripiego senza streaming fallito: ${(r.stdout || r.stderr).slice(0, 300)}` }
      }
      for (const [i, c] of final) {
        let input: unknown = {}; try { input = JSON.parse(c.json || '{}') } catch {}
        toolUses.push({ name: c.name, input })
        yield { kind: 'tool', index: i, id: c.id, name: c.name }
        yield { kind: 'input', index: i, json: c.json || '{}' }
      }
    }
    if (!done) { const m = ERR(`LiteLLM senza risposta: ${raw.trim().slice(0, 500)}`); answer += m; yield { kind: 'text', index: 0, text: m } }
    yield { kind: 'stop', stopReason, usage }
    return { turnId: e.turnId, index: e.index, answer, toolUses, stopReason, usage }
  })
}
