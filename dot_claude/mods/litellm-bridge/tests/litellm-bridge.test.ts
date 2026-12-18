import { expect, test } from 'claude-code/testing'
import { parseFrontmatter } from '../hooks/frontmatter'

const step = { turnId: 't1', index: 0, model: 'claude-gpt-6-2-sol-xhigh', messageCount: 1, agentId: 'a1' }
// Legge lo stream fino in fondo: i chunk e il valore di ritorno del generatore.
const drain = async (stream: AsyncGenerator<any, any>) => {
  const chunks: any[] = []
  for (;;) { const n = await stream.next(); if (n.done) return { chunks, r: n.value }; chunks.push(n.value) }
}
const agent = (type: string) => ({ value: [{ id: 'a1', type, description: '', status: 'running' }] }) as never
const SSE = [
  'event: message_start', 'data: {"type":"message_start","message":{"model":"claude-gpt-6-2-sol-xhigh","usage":{"input_tokens":0}}}', '',
  'data: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}', '',
  'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Leggo."}}', '',
  'data: {"type":"content_block_stop","index":0}', '',
  'data: {"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"call_1","name":"Read","input":{}}}', '',
  'data: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\\"file_path\\":"}}', '',
  'data: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"\\"README.md\\"}"}}', '',
  'data: {"type":"content_block_stop","index":1}', '',
  'data: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"input_tokens":10,"output_tokens":5}}', '',
  'data: {"type":"message_stop"}', '',
].join('\n')

test('risponde in streaming al turn.step del proprio agente via LiteLLM', async ($, on) => {
  let sent: any
  on('agent.list', () => agent('litellm-bridge:worker'))
  on('session.messages', () => ({ value: [{ role: 'user', content: [{ type: 'text', text: 'ciao' }] }] }) as never)
  on('session.cwd', () => ({ value: 'E:/wd' }) as never)
  on('process.spawn', async function* (_, e) {
    sent = JSON.parse(e.input!)
    const cut = SSE.indexOf('text_delta') + 4 // taglio a metà riga: prova il buffer
    yield { stream: 'stdout', text: SSE.slice(0, cut) }
    yield { stream: 'stdout', text: SSE.slice(cut) }
    return { value: { code: 0, signal: null } }
  })
  on('turn.step', async function* () { throw new Error('non deve arrivare al motore') })
  const { chunks, r } = await drain($.turn.step(step as never))
  expect(sent.model).toBe('claude-gpt-6-2-sol-xhigh')
  expect(sent.stream).toBe(true)
  expect(sent.output_config).toEqual({ effort: 'xhigh' }) // effort dal suffisso dell'alias
  expect(sent.thinking).toEqual({ type: 'adaptive', summary: 'detailed' })
  expect(sent.litellm_session_id).toBe('a1') // affinità di cache per run
  expect(sent.tools.map((t: any) => t.name)).not.toContain('SubagentHandback') // nessun promemoria handback nel primo messaggio
  expect(sent.messages).toHaveLength(1)
  expect(sent.system).toContain('E:/wd')
  expect(chunks.map(c => c.kind)).toEqual(['text', 'tool', 'input', 'stop']) // tool call trattenuta: un solo input a fine risposta
  expect(chunks.find(c => c.kind === 'input').json).toBe('{"file_path":"README.md"}')
  expect(r.answer).toBe('Leggo.')
  expect(r.toolUses).toEqual([{ name: 'Read', input: { file_path: 'README.md' } }])
  expect(r.stopReason).toBe('tool_use')
  expect(r.usage).toEqual({ input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, model: 'claude-gpt-6-2-sol-xhigh' })
})

test('un errore HTTP senza eventi SSE diventa testo visibile e end_turn', async ($, on) => {
  on('agent.list', () => agent('litellm-bridge:worker'))
  on('session.messages', () => ({ value: [{ role: 'user', content: [{ type: 'text', text: 'ciao' }] }] }) as never)
  on('session.cwd', () => ({ value: 'E:/wd' }) as never)
  on('process.spawn', async function* () {
    yield { stream: 'stdout', text: '{"error":{"message":"Invalid model name","code":"400"}}' }
    return { value: { code: 0, signal: null } }
  })
  on('turn.step', async function* () { throw new Error('non deve arrivare al motore') })
  const { chunks, r } = await drain($.turn.step(step as never))
  expect(chunks.map(c => c.kind)).toEqual(['text', 'stop'])
  expect(r.answer).toContain('[litellm-bridge]')
  expect(r.answer).toContain('Invalid model name')
  expect(r.stopReason).toBe('end_turn')
})

// Lancia un passo con `text` come prompt del subagente e restituisce la richiesta mandata a LiteLLM.
const sentFor = async ($: any, on: any, content: unknown) => {
  let sent: any
  on('agent.list', () => agent('litellm-bridge:worker'))
  on('session.messages', () => ({ value: [{ role: 'user', content }] }) as never)
  on('session.cwd', () => ({ value: 'E:/wd' }) as never)
  on('process.spawn', async function* (_: unknown, e: any) {
    sent = JSON.parse(e.input!)
    yield { stream: 'stdout', text: SSE }
    return { value: { code: 0, signal: null } }
  })
  on('turn.step', async function* () { throw new Error('non deve arrivare al motore') })
  await drain($.turn.step(step as never))
  return sent
}

test('[litellm-model: …] nel prompt cambia modello ed effort della chiamata', async ($, on) => {
  const sent = await sentFor($, on, [
    { type: 'text', text: '<system-reminder>promemoria del motore</system-reminder>' },
    { type: 'text', text: '[litellm-model: claude-gpt-6-3-astra-high]\nAnalizza il deadlock.' },
  ])
  expect(sent.model).toBe('claude-gpt-6-3-astra-high')
  expect(sent.output_config).toEqual({ effort: 'high' })
})

test('[litellm-model: claude-gemini-…] cambia modello e, senza livello di effort nell\'alias, non manda thinking', async ($, on) => {
  const sent = await sentFor($, on, '[litellm-model: claude-gemini-4-neon]\nAnalizza il deadlock.')
  expect(sent.model).toBe('claude-gemini-4-neon')
  expect(sent.thinking).toBeUndefined()
  expect(sent.output_config).toBeUndefined()
})

test('[litellm-model: claude-deepseek-flash-max] manda a DeepSeek l\'effort del suffisso', async ($, on) => {
  const sent = await sentFor($, on, '[litellm-model: claude-deepseek-flash-max]\nAnalizza il deadlock.')
  expect(sent.model).toBe('claude-deepseek-flash-max')
  expect(sent.thinking).toEqual({ type: 'adaptive', summary: 'detailed' })
  expect(sent.output_config).toEqual({ effort: 'max' })
})

test('unisce i messaggi assistant consecutivi del transcript (DeepSeek risponde 400 se separati)', async ($, on) => {
  let sent: any
  const transcript = [
    { role: 'user', content: 'Leggi il README.' },
    { role: 'assistant', content: [{ type: 'text', text: 'Leggo.' }] },
    { role: 'assistant', content: [{ type: 'tool_use', id: 'call_1', name: 'Read', input: { file_path: 'README.md' } }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call_1', content: 'ciao' }] },
  ]
  on('agent.list', () => agent('litellm-bridge:worker'))
  on('session.messages', () => ({ value: transcript }) as never)
  on('session.cwd', () => ({ value: 'E:/wd' }) as never)
  on('process.spawn', async function* (_, e) {
    sent = JSON.parse(e.input!)
    yield { stream: 'stdout', text: SSE }
    return { value: { code: 0, signal: null } }
  })
  on('turn.step', async function* () { throw new Error('non deve arrivare al motore') })
  await drain($.turn.step(step as never))
  expect(sent.messages.map((m: any) => m.role)).toEqual(['user', 'assistant', 'user'])
  expect(sent.messages[1].content.map((b: any) => b.type)).toEqual(['text', 'tool_use'])
  expect(transcript[1]!.content).toHaveLength(1) // il transcript del motore resta intatto
})

// Avvia la sessione con `models` come risposta di GET /v1/models (null: proxy irraggiungibile), poi lancia
// un passo con `text` come prompt. Restituisce la richiesta a LiteLLM (undefined se non partita) e il passo.
const stepAfterStart = async ($: any, on: any, models: string[] | null, text: string) => {
  let sent: any
  on('env.get', () => ({ value: undefined }) as never)
  on('process.run', (_: unknown, e: any) => {
    if (String(e.argv.at(-1)).endsWith('/v1/models')) return { value: models ? { exitCode: 0, stdout: JSON.stringify({ data: models.map(id => ({ id })) }), stderr: '' } : { exitCode: 7, stdout: '', stderr: 'Connection refused' } } as never
    return { value: { exitCode: 0, stdout: 'sk-test', stderr: '' } } as never
  })
  on('agent.register', () => ({ value: {} }) as never)
  on('session.start', async (_: unknown, e: any) => ({ cwd: e.cwd }) as never)
  on('agent.list', () => agent('litellm-bridge:worker'))
  on('session.messages', () => ({ value: [{ role: 'user', content: text }] }) as never)
  on('session.cwd', () => ({ value: 'E:/wd' }) as never)
  on('process.spawn', async function* (_: unknown, e: any) {
    sent = JSON.parse(e.input!)
    yield { stream: 'stdout', text: SSE }
    return { value: { code: 0, signal: null } }
  })
  on('turn.step', async function* () { throw new Error('non deve arrivare al motore') })
  await $.session.start({ cwd: 'E:/wd' } as never)
  const { chunks, r } = await drain($.turn.step(step as never))
  return { sent, chunks, r }
}
const PROXY = ['claude-gpt-6-2-sol-xhigh', 'claude-kimi-k3-1-pro-high', 'claude-deepseek-flash-high', 'claude-opus', 'claude-fable']

test('con la lista del proxy accetta un alias presente senza prefisso noto (claude-kimi-*)', async ($, on) => {
  const { sent } = await stepAfterStart($, on, PROXY, '[litellm-model: claude-kimi-k3-1-pro-high]\nAnalizza.')
  expect(sent.model).toBe('claude-kimi-k3-1-pro-high')
  expect(sent.output_config).toEqual({ effort: 'high' })
})

// Un test per alias: `on(...)` si può registrare una sola volta per test.
for (const alias of ['claude-gemini-4-neon', 'claude-opus', 'fable']) {
  test(`con la lista del proxy [litellm-model: ${alias}] (assente o alias Claude) ferma il passo con un errore visibile`, async ($, on) => {
    const { sent, chunks, r } = await stepAfterStart($, on, PROXY, `[litellm-model: ${alias}]\nAnalizza.`)
    expect(sent).toBeUndefined() // nessuna chiamata a LiteLLM
    expect(chunks.map(c => c.kind)).toEqual(['text', 'stop'])
    expect(r.answer).toContain(`[litellm-bridge] alias "${alias}" non valido`)
    expect(r.answer).toContain('claude-kimi-k3-1-pro-high, claude-deepseek-flash-high') // alias disponibili, senza gli alias Claude
    expect(r.answer).not.toContain('claude-opus,')
    expect(r.stopReason).toBe('end_turn')
  })
}

test('proxy irraggiungibile a inizio sessione: vale ogni claude-* non Claude', async ($, on) => {
  const { sent } = await stepAfterStart($, on, null, '[litellm-model: claude-kimi-k3-1-pro-low]\nAnalizza.')
  expect(sent.model).toBe('claude-kimi-k3-1-pro-low')
})

for (const alias of ['fable', 'claude-opus', 'claude-sonnet-5']) {
  test(`proxy irraggiungibile: [litellm-model: ${alias}] ferma il passo con un errore visibile`, async ($, on) => {
    const { sent, r } = await stepAfterStart($, on, null, `[litellm-model: ${alias}]\nAnalizza.`)
    expect(sent).toBeUndefined()
    expect(r.answer).toContain(`[litellm-bridge] alias "${alias}" non valido`)
    expect(r.answer).toContain('lista del proxy non letta')
  })
}

test('la vecchia riga [gpt-model: …] ferma il passo con un errore che indica il nuovo nome', async ($, on) => {
  const { sent, r } = await stepAfterStart($, on, PROXY, '[gpt-model: claude-deepseek-flash-high]\nAnalizza.')
  expect(sent).toBeUndefined()
  expect(r.answer).toContain('[litellm-bridge] la riga [gpt-model: …] ora si chiama [litellm-model: …]')
  expect(r.answer).toContain('[litellm-model: claude-deepseek-flash-high]')
})

test('il segnaposto [litellm-model: <alias LiteLLM>] delle istruzioni non è un override', async ($, on) => {
  const sent = await sentFor($, on, '[litellm-model: <alias LiteLLM>]\nAnalizza.')
  expect(sent.model).toBe('claude-gpt-6-2-sol-xhigh')
})

test('manda al modello un tool MCP solo se la sessione lo ha', async ($, on) => {
  on('tool.list', () => ({ value: [{ name: 'Read', description: '', mcp: false }, { name: 'mcp__context7__query-docs', description: '', mcp: true }] }) as never)
  const sent = await sentFor($, on, 'Cerca la documentazione.')
  const names = sent.tools.map((t: any) => t.name)
  expect(names).toContain('mcp__context7__query-docs')
  expect(names).not.toContain('mcp__context7__resolve-library-id') // server senza questo tool: escluso
  expect(names).toContain('Read')
  expect(sent.tools.find((t: any) => t.name === 'mcp__context7__query-docs').input_schema.required).toEqual(['libraryId', 'query'])
})

test('un built-in assente dal pool del motore non va al modello', async ($, on) => {
  on('tool.list', () => ({ value: [{ name: 'Read', description: '', mcp: false }, { name: 'Bash', description: '', mcp: false }] }) as never)
  const names = (await sentFor($, on, 'Cerca.')).tools.map((t: any) => t.name)
  expect(names).toContain('Read')
  expect(names).toContain('Bash')
  expect(names).not.toContain('Grep')
  expect(names).not.toContain('Glob')
})

test('se il pool dei tool non si legge, restano i built-in e cadono gli MCP', async ($, on) => {
  on('tool.list', () => { throw new Error('lista non disponibile') })
  const names = (await sentFor($, on, 'Cerca.')).tools.map((t: any) => t.name)
  expect(names).toContain('Read')
  expect(names).toContain('Grep')
  expect(names.filter((n: string) => n.startsWith('mcp__'))).toEqual([])
})

test('senza server MCP connessi il modello non riceve tool MCP', async ($, on) => {
  on('tool.list', () => ({ value: [{ name: 'Read', description: '', mcp: false }] }) as never)
  const sent = await sentFor($, on, 'Analizza.')
  expect(sent.tools.map((t: any) => t.name).filter((n: string) => n.startsWith('mcp__'))).toEqual([])
})

test('lascia passare i turni degli altri agenti al motore', async ($, on) => {
  on('agent.list', () => agent('Explore'))
  on('turn.step', async function* () { return { turnId: 't1', index: 0, answer: 'motore', toolUses: [], stopReason: 'end_turn', usage: null } })
  const { chunks, r } = await drain($.turn.step(step as never))
  expect(chunks).toEqual([])
  expect(r.answer).toBe('motore')
})

test('tool call parallele senza argomenti: ripete il passo senza streaming (LiteLLM#45348)', async ($, on) => {
  let sent2: any
  on('agent.list', () => agent('litellm-bridge:worker'))
  on('session.messages', () => ({ value: [{ role: 'user', content: [{ type: 'text', text: 'ciao' }] }] }) as never)
  on('session.cwd', () => ({ value: 'E:/wd' }) as never)
  on('process.spawn', async function* () {
    yield { stream: 'stdout', text: [
      'data: {"type":"message_start","message":{"model":"claude-gpt-6-2-sol-xhigh","usage":{"input_tokens":0}}}', '',
      'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Cerco."}}', '',
      'data: {"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"call_a","name":"Glob","input":{}}}', '',
      'data: {"type":"content_block_stop","index":1}', '',
      'data: {"type":"content_block_start","index":2,"content_block":{"type":"tool_use","id":"call_b","name":"Grep","input":{}}}', '',
      'data: {"type":"content_block_stop","index":2}', '',
      'data: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"input_tokens":10,"output_tokens":5}}', '',
      'data: {"type":"message_stop"}', '',
    ].join('\n') }
    return { value: { code: 0, signal: null } }
  })
  on('process.run', (_, e) => {
    sent2 = JSON.parse(e.init!.stdin!)
    const reply = { model: 'claude-gpt-6-2-sol-xhigh', stop_reason: 'tool_use', usage: { input_tokens: 11, output_tokens: 7 },
      content: [{ type: 'tool_use', id: 'call_c', name: 'Glob', input: { pattern: '**/*.py' } }, { type: 'tool_use', id: 'call_d', name: 'Grep', input: { pattern: 'retain' } }] }
    return { value: { exitCode: 0, stdout: JSON.stringify(reply), stderr: '' } } as never
  })
  on('turn.step', async function* () { throw new Error('non deve arrivare al motore') })
  const { chunks, r } = await drain($.turn.step(step as never))
  expect(sent2.stream).toBeUndefined()
  expect(chunks.map(c => c.kind)).toEqual(['text', 'tool', 'input', 'tool', 'input', 'stop'])
  expect(chunks.filter(c => c.kind === 'tool').map(c => c.id)).toEqual(['call_c', 'call_d'])
  expect(chunks.filter(c => c.kind === 'input').map(c => c.index)).toEqual([3, 4]) // indici dopo l'ultimo blocco streamato (2)
  expect(r.toolUses).toEqual([{ name: 'Glob', input: { pattern: '**/*.py' } }, { name: 'Grep', input: { pattern: 'retain' } }])
  expect(r.answer).toBe('Cerco.')
  expect(r.usage?.output_tokens).toBe(7)
})

test('registra litellm-bridge:<nome> per ogni agente Trinity con litellm-model nel frontmatter', async ($, on) => {
  const registered: any[] = []
  trinity(on, {
    reviewer: ['---', 'name: reviewer', 'description: >-', '  Review avversaria', '  in sola lettura.', 'model: fable', '# commento YAML: il parser lo ignora', '# litellm-model: claude-gemini-4-neon', 'litellm-model: claude-gpt-6-2-sol-xhigh', 'tools: Read, Grep, Glob, LSP, Bash, Skill, Agent, mcp__context7__query-docs, mcp__linear__get_issue', 'color: red', '---', '', 'Sei un reviewer avversario.', ''].join('\n'),
    'deep-reasoner': ['---', 'name: deep-reasoner', 'description: Analisi.', 'model: fable', 'litellm-model: claude-gpt-6-2-sol-max', 'effort: max', '---', 'Ragiona a fondo.', ''].join('\n'),
    scoper: ['---', 'name: scoper', 'model: haiku', '---', 'Solo Claude.'].join('\n'),
  })
  on('agent.register', (_, e) => { registered.push(e); return { value: {} } as never })
  await $.session.start({ cwd: 'E:/wd' } as never)
  expect(registered.map(a => a.name)).toEqual(['worker', 'deep-reasoner', 'reviewer']) // in ordine di file; scoper senza litellm-model: ignorato
  const r = registered.find(a => a.name === 'reviewer')
  expect(r.model).toBe('claude-gpt-6-2-sol-xhigh')
  expect(r.description).toContain('[LiteLLM claude-gpt-6-2-sol-xhigh] Review avversaria in sola lettura.')
  expect(r.description).toContain('[litellm-model: <alias LiteLLM>]') // come chiedere un altro modello
  expect(registered.find(a => a.name === 'worker').description).toContain('[litellm-model: <alias LiteLLM>]')
  expect(r.tools).toEqual(['Read', 'Grep', 'Glob', 'LSP', 'Bash', 'Skill', 'Agent', 'mcp__context7__query-docs', 'SubagentHandback']) // MCP senza schema nella mod: scartato; Agent elencato: tenuto
  expect(registered.find(a => a.name === 'worker').tools).not.toContain('Agent') // Agent solo a chi lo elenca
  expect(r.prompt).toBe('Sei un reviewer avversario.')
  const d = registered.find(a => a.name === 'deep-reasoner')
  expect(d.model).toBe('claude-gpt-6-2-sol-max') // qualsiasi livello di effort nell'alias
  expect(d.tools).toEqual(['Read', 'Grep', 'Glob', 'LSP', 'Bash', 'Edit', 'Write', 'Skill', 'mcp__context7__resolve-library-id', 'mcp__context7__query-docs', 'SubagentHandback']) // senza tools: tutti quelli con schema
})

// Il frontmatter d'esempio della documentazione degli agenti, con litellm-model e qualche caso limite.
const PROBE = [
  '---',
  'name: probe',
  'description: >-',
  '  Riga uno',
  '  riga due.',
  '',
  '  Secondo paragrafo.',
  'tools: Read, Bash, Write  # commento in coda',
  'disallowedTools: [Write, "mcp__context7__*"]',
  'model: sonnet',
  'litellm-model: claude-deepseek-flash-low',
  '# litellm-model: claude-gemini-4-neon',
  'permissionMode: acceptEdits',
  'maxTurns: 20',
  'skills:',
  '  - trinity:mise',
  "  - 'trinity:tdd'",
  'mcpServers: server1',
  'memory: user',
  'background: false',
  'effort: high',
  'isolation: worktree',
  'initialPrompt: "Inizia: {{intent}}"',
  'experimental:',
  '  cacheTtl: "1h"',
  'hooks:',
  '  PreToolUse:',
  '    - matcher: "Bash"',
  '      hooks:',
  '        - type: command',
  '          command: "./scripts/security-check.sh"',
  'color: red',
  '---',
  '',
  'Corpo del prompt.',
].join('\n')

test('frontmatter: legge il formato completo di un file agente', async () => {
  const { fields, body } = parseFrontmatter(PROBE)
  expect(fields).toEqual({
    name: 'probe', description: 'Riga uno riga due.\nSecondo paragrafo.', tools: 'Read, Bash, Write',
    disallowedTools: ['Write', 'mcp__context7__*'], model: 'sonnet', 'litellm-model': 'claude-deepseek-flash-low',
    permissionMode: 'acceptEdits', maxTurns: 20, skills: ['trinity:mise', 'trinity:tdd'], mcpServers: 'server1',
    memory: 'user', background: false, effort: 'high', isolation: 'worktree', initialPrompt: 'Inizia: {{intent}}',
    experimental: { cacheTtl: '1h' },
    hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: './scripts/security-check.sh' }] }] },
    color: 'red',
  })
  expect(body).toBe('Corpo del prompt.')
})

test('frontmatter: blocchi |, scalari su più righe, apici, null e liste alla stessa indentazione', async () => {
  const { fields } = parseFrontmatter(['---',
    'note: |', '  riga a', '    rientrata', '', '  riga c',
    'lunga: testo che', '  continua qui',
    "apice: 'l''agente # non è un commento'",
    'vuoto:',
    'lista:', '- a', '- "b, c"',
    'numeri: [1, 2.5, "3"]',
    '---', 'x'].join('\n'))
  expect(fields).toEqual({
    note: 'riga a\n  rientrata\n\nriga c\n', lunga: 'testo che continua qui', apice: "l'agente # non è un commento",
    vuoto: null, lista: ['a', 'b, c'], numeri: [1, 2.5, '3'],
  })
  expect(parseFrontmatter('Solo testo, senza frontmatter.')).toEqual({ fields: {}, body: 'Solo testo, senza frontmatter.' })
  // un escape YAML che JSON non conosce non deve far lanciare il parser (fermerebbe tutti i gemelli)
  expect(parseFrontmatter('---\n"chiave\\q": 1\n---\n').fields).toEqual({ 'chiave\\q': 1 })
})

// Una Trinity finta con gli agenti dati: fs.list e fs.read rispondono per E:/trinity/agents, con un file
// che non è un agente in testa all'elenco. Il motore passa ai hook fs.* i path con le backslash di Windows.
const AGENTS_DIR = 'E:/trinity/agents'
const slash = (p: string) => p.replaceAll('\\', '/')
const trinity = (on: any, agents: Record<string, string>) => {
  on('env.get', (_: unknown, e: any) => ({ value: e.name === 'TRINITY_PLUGIN_DIR' ? 'E:/trinity' : undefined }) as never)
  on('process.run', () => ({ value: { exitCode: 0, stdout: 'sk-test', stderr: '' } }) as never)
  on('fs.list', (_: unknown, e: any) => slash(e.path) !== AGENTS_DIR ? { deny: `ENOENT: ${e.path}` } as never
    : { value: ['a-note.txt', ...Object.keys(agents).map(n => `${n}.md`)].map(name => ({ name, kind: 'file', size: 0, mtimeMs: 0, isLink: false })) } as never)
  on('fs.read', (_: unknown, e: any) => {
    const path = slash(e.path)
    const text = path.startsWith(`${AGENTS_DIR}/`) ? agents[path.slice(AGENTS_DIR.length + 1, -'.md'.length)] : undefined
    return (text === undefined ? { deny: `ENOENT: ${e.path}` } : { value: text }) as never
  })
  on('session.start', async (_: unknown, e: any) => ({ cwd: e.cwd }) as never)
}
const pick = (o: any, keys: string[]) => Object.fromEntries(keys.filter(k => k in o).map(k => [k, o[k]]))

test('passa al motore i campi del frontmatter che applica a un agente nativo', async ($, on) => {
  const registered: any[] = []
  trinity(on, { probe: PROBE })
  on('agent.register', (_, e) => { registered.push(e); return { value: {} } as never })
  await $.session.start({ cwd: 'E:/wd' } as never)
  const p = registered.find(a => a.name === 'probe')
  expect(pick(p, ['model', 'prompt', 'disallowedTools', 'permissionMode', 'maxTurns', 'skills', 'mcpServers', 'memory', 'isolation', 'initialPrompt', 'hooks'])).toEqual({
    model: 'claude-deepseek-flash-low', prompt: 'Corpo del prompt.',
    disallowedTools: ['Write', 'mcp__context7__*'], permissionMode: 'acceptEdits', maxTurns: 20,
    skills: ['trinity:mise', 'trinity:tdd'], mcpServers: ['server1'], memory: 'user', isolation: 'worktree',
    initialPrompt: 'Inizia: {{intent}}',
    hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: './scripts/security-check.sh' }] }] },
  })
  expect(p.description).toContain('Riga uno riga due.\nSecondo paragrafo.')
  // background: false non va passato; effort, color, experimental e litellm-model restano fuori
  expect(pick(p, ['background', 'effort', 'color', 'experimental', 'litellm-model'])).toEqual({})
})

test('se il motore rifiuta i campi del frontmatter il gemello resta con i campi di base e lo dice', async ($, on) => {
  const registered: any[] = []
  trinity(on, { probe: PROBE, seguente: '---\nname: seguente\nlitellm-model: claude-gpt-6-2-sol-high\n---\nSeguente.' })
  on('agent.register', (_, e) => {
    if (e.maxTurns !== undefined) return { deny: 'maxTurns: atteso un intero positivo' } as never
    registered.push(e)
    return { value: {} } as never
  })
  await $.session.start({ cwd: 'E:/wd' } as never)
  expect(registered.map(a => a.name)).toEqual(['worker', 'probe', 'seguente']) // i gemelli seguenti si registrano
  const p = registered.find(a => a.name === 'probe')
  expect(p.description).toContain('[litellm-bridge] campi del frontmatter rifiutati dal motore e ignorati')
  expect(p.description).toContain('maxTurns: atteso un intero positivo')
  expect(pick(p, ['permissionMode', 'maxTurns', 'hooks'])).toEqual({})
})

test('un reload della mod a metà session.start non è un errore e il modulo vecchio non chiama altro', async ($, on) => {
  let calls = 0
  trinity(on, { probe: PROBE })
  on('agent.register', () => {
    calls++
    return { deny: 'refused: the hooks module that made the call is no longer loaded (it was reloaded or removed)' } as never
  })
  expect(await $.session.start({ cwd: 'E:/wd' } as never)).toEqual({ cwd: 'E:/wd' })
  expect(calls).toBe(1) // il worker rifiutato; nessun tentativo sui gemelli
})

// Come implementer.md: senza tools (tutti quelli della mod), con esclusioni di ogni forma.
const IMPL = '---\nname: impl\nlitellm-model: claude-deepseek-flash-max\ndisallowedTools: mcp__hindsight__*, Agent, mcp__context7__*, LSP, Bash(rm:*)\n---\nImplementa.'

test('disallowedTools toglie i tool registrati: nomi esatti e *, non i pattern con argomenti', async ($, on) => {
  const registered: any[] = []
  trinity(on, { probe: PROBE, impl: IMPL })
  on('agent.register', (_, e) => { registered.push(e); return { value: {} } as never })
  await $.session.start({ cwd: 'E:/wd' } as never)
  expect(registered.find(a => a.name === 'probe').tools).toEqual(['Read', 'Bash', 'SubagentHandback']) // Write elencato ma escluso
  expect(registered.find(a => a.name === 'impl').tools).toEqual(['Read', 'Grep', 'Glob', 'Bash', 'Edit', 'Write', 'Skill', 'SubagentHandback']) // Bash(rm:*): Bash resta
})

test('disallowedTools vale anche per i tool mandati al modello nel turn.step', async ($, on) => {
  let sent: any
  trinity(on, { impl: IMPL })
  on('agent.register', () => ({ value: {} }) as never)
  on('agent.list', () => agent('litellm-bridge:impl'))
  const pool = ['Read', 'Grep', 'Glob', 'LSP', 'Bash', 'Edit', 'Write', 'Skill', 'Agent', 'mcp__context7__query-docs', 'mcp__context7__resolve-library-id']
  on('tool.list', () => ({ value: pool.map(name => ({ name, description: '', mcp: name.startsWith('mcp__') })) }) as never)
  on('session.messages', () => ({ value: [{ role: 'user', content: [{ type: 'text', text: 'Implementa. Consegna con SubagentHandback({message}).' }] }] }) as never)
  on('session.cwd', () => ({ value: 'E:/wd' }) as never)
  on('process.spawn', async function* (_: unknown, e: any) {
    sent = JSON.parse(e.input!)
    yield { stream: 'stdout', text: SSE }
    return { value: { code: 0, signal: null } }
  })
  on('turn.step', async function* () { throw new Error('non deve arrivare al motore') })
  await $.session.start({ cwd: 'E:/wd' } as never)
  await drain($.turn.step(step as never))
  expect(sent.tools.map((t: any) => t.name)).toEqual(['Read', 'Grep', 'Glob', 'Bash', 'Edit', 'Write', 'Skill', 'SubagentHandback'])
})
