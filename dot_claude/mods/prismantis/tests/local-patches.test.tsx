// local: test delle patch locali (vedi UPSTREAM). Rilancia con `claude plugin test` dopo ogni update upstream.
import type { On } from 'claude-code'
import type { Engine } from 'claude-code/testing'
import { expect, mock, test } from 'claude-code/testing'

import { FIGURE_HINT } from '../hooks/figure'
import { HINT, ISSUE_HINT, KEY_POINT_HINT, PROSE_STYLE_HINT, setupParts, setupSteps, setupText } from '../hooks/help'
import { fileHref, fileTarget } from '../hooks/filelink'
import { PRESET_NAMES, PRESETS } from '../hooks/presets'
import { width } from '../hooks/layout'
import { resolveStyle } from '../hooks/theme'
import { parsePatch } from '../hooks/diffsplit' // local: diffLayout
import { navKey, navPress, newNav, noteSeen, spotsOf, textKey, toolKey, typedCommand } from '../hooks/nav'
import type { Entry, Seen } from '../hooks/nav'

const call = (tool: string, input: unknown, id: string, isErrored = false) => ({ tool_use_id: id, tool, input, isRunning: false, isErrored, isInterrupted: false })
const toolResult = (tool: string, output: unknown, id: string, isErrored = false) =>
  ({ plugin: 'prismantis', surface: 'terminal' as const, component: 'ToolResult' as const, props: { tool_use_id: id, tool, output, isErrored } })
// Claude Code's own drawing, for what prismantis hands on with next.
const engine = (on: On) =>
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>engine</Text>
  })
const patch = { filePath: '/tmp/app.ts', structuredPatch: [{ oldStart: 4, newStart: 4, lines: [' const a = 1', '-const b = 2', '+const b = 3', '+const c = 4'] }] }

test('folded: a tool result stays closed until its toggle is pressed', { options: { toolStyle: 'folded' } }, async ($, on) => {
  engine(on)
  const ui = await $.ui.mount(toolResult('Bash', { stdout: 'hello' }, 'f-1'))
  expect(await ui.find({ type: 'Text', text: /^▸ output$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^engine$/ })).toBeUndefined()
  await ui.press({ key: 'result-fold' })
  expect(await ui.find({ type: 'Text', text: /^▾ output$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^engine$/ })).toBeDefined()
  await ui.unmount()
})

test('folded: an Edit diff card is folded too, and opens to the upstream card', { options: { toolStyle: 'folded' } }, async $ => {
  const ui = await $.ui.mount(toolResult('Edit', patch, 'f-2'))
  expect(await ui.find({ type: 'Text', text: /^\+2$/ })).toBeUndefined()
  await ui.press({ key: 'result-fold' })
  expect(await ui.find({ type: 'Text', text: /^\+2$/ })).toBeDefined()
  await ui.unmount()
})

test('folded: a failed result toggle is red', { options: { toolStyle: 'folded' } }, async $ => {
  const ui = await $.ui.mount(toolResult('Bash', 'Exit code 1\nboom', 'f-3', true))
  expect((await ui.find({ type: 'Text', text: /^▸ error$/ }))?.props.color).toBe('red')
  await ui.unmount()
})

test('folded: a failed tool row draws its name in red, a group counts calls per kind', { options: { toolStyle: 'folded' } }, async $ => {
  const row = await $.ui.mount({ plugin: 'prismantis', surface: 'terminal', component: 'ToolUse', props: call('Bash', { command: 'make' }, 'f-4', true) })
  expect((await row.find({ type: 'Text', text: /^Bash$/ }))?.props.color).toBe('red')
  await row.unmount()
  const group = await $.ui.mount({
    plugin: 'prismantis',
    surface: 'terminal',
    component: 'ToolGroup',
    props: { calls: [call('Read', { file_path: '/tmp/a' }, 'g-1'), call('Read', { file_path: '/tmp/b' }, 'g-2'), call('Grep', { pattern: 'x' }, 'g-3')], isActive: false, isExpanded: false },
  })
  expect(await group.find({ type: 'Text', text: /^Read$/ })).toBeDefined()
  expect(await group.find({ type: 'Text', text: /^ 2$/ })).toBeDefined()
  expect(await group.find({ type: 'Text', text: /^Search$/ })).toBeDefined()
  await group.unmount()
})

test('folded: an expanded shell call that failed shows its error text in red', { options: { toolStyle: 'folded' } }, async ($, on) => {
  engine(on)
  const failed = { ...call('Bash', { command: 'make' }, 'f-5', true), output: 'Exit code 2\nmake: *** No rule' }
  const group = await $.ui.mount({ plugin: 'prismantis', surface: 'terminal', component: 'ToolGroup', props: { calls: [failed], isActive: false, isExpanded: true } })
  await group.unmount()
  const ui = await $.ui.mount({ plugin: 'prismantis', surface: 'terminal', component: 'ToolUse', props: failed })
  expect((await ui.find({ type: 'Text', text: /^make: \*\*\* No rule$/ }))?.props.color).toBe('red')
  await ui.unmount()
})

// local: dalla #596 l'errore di una chiamata fallita tiene i colori propri del comando; con folded solo il testo senza colore è rosso
test('folded: an expanded shell call that failed keeps the colors the command printed, the rest in red', { options: { toolStyle: 'folded' } }, async ($, on) => {
  engine(on)
  const failed = { ...call('Bash', { command: 'make' }, 'f-6', true), output: 'Exit code 2\n\x1b[33mwarning\x1b[0m make: *** No rule' }
  const group = await $.ui.mount({ plugin: 'prismantis', surface: 'terminal', component: 'ToolGroup', props: { calls: [failed], isActive: false, isExpanded: true } })
  await group.unmount()
  const ui = await $.ui.mount({ plugin: 'prismantis', surface: 'terminal', component: 'ToolUse', props: failed })
  expect((await ui.find({ type: 'Text', text: /^warning$/ }))?.props.color).toBe('yellow')
  expect((await ui.find({ type: 'Text', text: /^ make: \*\*\* No rule$/ }))?.props.color).toBe('red')
  expect((await ui.findAll({ type: 'Text' })).some(t => /\[\d+(;\d+)*m/.test(t.text))).toBe(false)
  await ui.unmount()
})

test('folded con quiet: l\'output Bash di un gruppo resta chiuso finché il clic non lo apre', { options: { toolStyle: 'folded', toolOutput: 'quiet' } }, async $ => {
  const ran = { ...call('Bash', { command: 'make' }, 'q-1'), output: { stdout: 'built', stderr: '' } }
  const group = await $.ui.mount({ plugin: 'prismantis', surface: 'terminal', component: 'ToolGroup', props: { calls: [call('Read', { file_path: '/tmp/a' }, 'q-0'), ran], isActive: false, isExpanded: false } })
  expect(await group.find({ type: 'Text', text: /^▸ output$/ })).toBeDefined()
  expect(await group.find({ type: 'Text', text: /^built$/ })).toBeUndefined()
  await group.press({ key: 'result-fold' })
  expect(await group.find({ type: 'Text', text: /^▾ output$/ })).toBeDefined()
  expect(await group.find({ type: 'Text', text: /^built$/ })).toBeDefined()
  await group.unmount()
})

test('hide: riga, gruppo e risultato di un tool non disegnano niente; con ctrl+o passano al disegno normale', { options: { toolStyle: 'hide' } }, async ($, on) => {
  engine(on)
  const failed = call('Bash', { command: 'make' }, 'h-1', true)
  const row = await $.ui.mount({ plugin: 'prismantis', surface: 'terminal', component: 'ToolUse', props: failed })
  expect(await row.find({ type: 'Text' })).toBeUndefined()
  await row.unmount()
  const group = await $.ui.mount({ plugin: 'prismantis', surface: 'terminal', component: 'ToolGroup', props: { calls: [call('Read', { file_path: '/tmp/a' }, 'h-2'), { ...call('Bash', { command: 'make' }, 'h-3'), output: { stdout: 'built', stderr: '' } }], isActive: false, isExpanded: false } })
  expect(await group.find({ type: 'Text' })).toBeUndefined()
  await group.unmount()
  for (const result of [toolResult('Bash', { stdout: 'built' }, 'h-4'), toolResult('Edit', patch, 'h-5'), toolResult('Bash', 'Exit code 1', 'h-6', true)]) {
    const ui = await $.ui.mount(result)
    expect(await ui.find({ type: 'Text' })).toBeUndefined()
    await ui.unmount()
  }
  const expanded = await $.ui.mount({ plugin: 'prismantis', surface: 'terminal', component: 'ToolGroup', props: { calls: [failed], isActive: false, isExpanded: true } })
  expect(await expanded.find({ type: 'Text', text: /^engine$/ })).toBeDefined()
  await expanded.unmount()
})

// Il gestore dei piani di upstream (#611) è registrato prima dei gestori di hide, quindi è il più esterno.
const plan = toolResult('ExitPlanMode', { plan: '## Plan: retry\n\n| File | Change |\n|:--|:--|\n| src/upload.ts | retry 3 times |', isAgent: false }, 'h-plan')

test('hide: con planStyle acceso il piano approvato resta visibile', { options: { toolStyle: 'hide', planStyle: 'card' } }, async ($, on) => {
  engine(on)
  const ui = await $.ui.mount({ ...plan, viewport: { columns: 100, rows: 40 } })
  expect(await ui.find({ type: 'Text', text: /^Approved Claude's plan$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /src\/upload\.ts/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^engine$/ })).toBeUndefined()
})

test('hide: con planStyle off il piano approvato resta nascosto', { options: { toolStyle: 'hide', planStyle: 'off' } }, async ($, on) => {
  engine(on)
  const ui = await $.ui.mount({ ...plan, viewport: { columns: 100, rows: 40 } })
  expect(await ui.find({ type: 'Text' })).toBeUndefined()
})

// Dalla #590 il reset dei percorsi mancati sta in watchRuns, nei gestori ToolUse/ToolGroup di upstream,
// che con hide non girano: i gestori di hide lo chiamano da sé. Versione per hide del test upstream
// "a finished call drops path misses once, from its row draws alone".
test('hide: una chiamata finita e nascosta fa ricontrollare i percorsi mancati, una volta sola', { options: { toolStyle: 'hide' } }, async ($, on) => {
  on('session.version', () => ({ value: { version: '2.1.289', base: '2.1.289' } }))
  mock.env(on, { FORCE_HYPERLINK: '1', HOME: '/home/me' })
  on('session.root', () => ({ value: '/work/app' }))
  const clock = mock.clock(on)
  engine(on)
  let stats = 0
  on('fs.stat', (_, e, next) => (e.path.replace(/\\/g, '/').endsWith('/work/app/src/gone.ts') ? (stats++, { deny: 'no such file' }) : next(e)))
  const reply = (text: string) => ({ plugin: 'prismantis', component: 'AssistantMessage' as const, props: { text, isFirstOfReply: true }, viewport: { columns: 120, rows: 40 }, surface: 'terminal' as const })
  const links = await $.ui.mount(reply('[/x.md](file:///x.md)')).then(async ui => (await ui.unmount(), true), () => false)
  if (!links) return
  const draw = async () => {
    const ui = await $.ui.mount(reply('See src/gone.ts.'))
    await clock.settle()
    await ui.unmount()
  }
  const row = async (id: string, isRunning: boolean, component: 'ToolUse' | 'ToolGroup' = 'ToolUse') => {
    const props = { ...call('Bash', { command: 'make docs' }, id), isRunning }
    const ui = await $.ui.mount({ plugin: 'prismantis', surface: 'terminal', ...(component === 'ToolUse' ? { component, props } : { component, props: { calls: [props], isActive: isRunning, isExpanded: false } }) } as never)
    expect(await ui.find({ type: 'Text' })).toBeUndefined()
    await ui.unmount()
  }
  await draw()
  expect(stats).toBe(1)
  await row('hm-1', false)
  await draw()
  expect(stats).toBe(2)
  await row('hm-1', false)
  await row('hm-1', false, 'ToolGroup')
  await draw()
  expect(stats).toBe(2)
  await row('hm-2', true)
  await draw()
  expect(stats).toBe(2)
  await row('hm-2', false, 'ToolGroup')
  await draw()
  expect(stats).toBe(3)
})

test('framed: the prompt draws in a square box with the mascot', { options: { promptStyle: 'framed' } }, async $ => {
  const ui = await $.ui.mount({ plugin: 'prismantis', component: 'UserMessage', props: { text: 'ciao', origin: { kind: 'composer' } as never, isExpanded: true }, viewport: { columns: 80, rows: 10 }, surface: 'terminal' })
  expect((await ui.findAll({ type: 'Box' })).some(b => b.props.borderStyle === 'single')).toBe(true)
  expect(await ui.find({ type: 'Text', text: /^⠀⡖⣶⣶⢲⠀$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /ciao/ })).toBeDefined()
  await ui.unmount()
})

test('framed con promptCopyButtons (#609): riquadro con la mascotte e un solo bottone copy sotto', { options: { promptStyle: 'framed', promptCopyButtons: true } }, async $ => {
  const ui = await $.ui.mount({ plugin: 'prismantis', component: 'UserMessage', props: { text: 'ciao', origin: { kind: 'composer' } as never, isExpanded: true }, viewport: { columns: 80, rows: 10 }, surface: 'terminal' })
  expect((await ui.findAll({ type: 'Box' })).some(b => b.props.borderStyle === 'single')).toBe(true)
  expect(await ui.find({ type: 'Text', text: /^⠀⡖⣶⣶⢲⠀$/ })).toBeDefined()
  expect((await ui.findAll({ type: 'Button' })).filter(b => b.props.label === '⧉ copy')).toHaveLength(1)
  await ui.unmount()
})

// local: con hide le righe dei tool hanno altezza zero, quindi ogni messaggio ha una riga vuota sopra
for (const [toolStyle, gap] of [['hide', 1], ['chat', undefined]] as const) {
  test(`hide: a reply has a blank row above it (toolStyle ${toolStyle})`, { options: { toolStyle } }, async $ => {
    const ui = await $.ui.mount({ plugin: 'prismantis', surface: 'terminal', component: 'AssistantMessage', props: { text: 'hi', isFirstOfReply: true }, viewport: { columns: 80, rows: 40 } })
    expect((await ui.find({ key: 'msg' }))?.props.marginTop).toBe(gap)
    await ui.unmount()
  })
}

// local: il riassunto di vcc-compact e i comandi slash che ricostruisce nella coda arrivano come righe user senza origine, ma non sono prompt della persona
test('vcc-compact: the summary row and the rebuilt slash command rows of a compaction are handed on, not drawn as prompts', { options: { promptStyle: 'framed' } }, async ($, on) => {
  engine(on)
  const row = (text: string) =>
    $.ui.mount({ plugin: 'prismantis', component: 'UserMessage', props: { text, origin: { kind: 'unclassified' } as never, isExpanded: false }, viewport: { columns: 80, rows: 10 }, surface: 'terminal' })
  const summary = await row('[vcc-compact] Summary of the earlier part of this conversation.\n\n[Transcript]\n[user] ciao (#1)')
  expect(await summary.find({ type: 'Text', text: /^engine$/ })).toBeDefined()
  expect(await summary.find({ key: 'framed' })).toBeUndefined()
  await summary.unmount()
  const command = await row('<command-message>prova</command-message>\n<command-name>/prova</command-name>\n<command-args>x</command-args>\nISTRUZIONI DEL COMANDO')
  expect(await command.find({ type: 'Text', text: /^engine$/ })).toBeDefined()
  expect(await command.find({ key: 'framed' })).toBeUndefined()
  await command.unmount()
  // ogni altra riga senza origine resta un prompt, nel suo riquadro
  const prompt = await row('ciao')
  expect(await prompt.find({ key: 'framed' })).toBeDefined()
  expect(await prompt.find({ type: 'Text', text: /^engine$/ })).toBeUndefined()
  await prompt.unmount()
})

// local: promptMaxColumns limita la larghezza del riquadro di promptStyle framed
const mountPrompt = ($: Engine, columns: number) =>
  $.ui.mount({ plugin: 'prismantis', component: 'UserMessage', props: { text: 'ciao', origin: { kind: 'composer' } as never, isExpanded: true }, viewport: { columns, rows: 10 }, surface: 'terminal' })

test('promptMaxColumns: the framed box gets the cap in a wide terminal only', { options: { promptStyle: 'framed', promptMaxColumns: '60' } }, async $ => {
  const wide = await mountPrompt($, 160)
  expect((await wide.find({ key: 'framed' }))?.props.width).toBe(60)
  await wide.unmount()
  const narrow = await mountPrompt($, 50)
  expect((await narrow.find({ key: 'framed' }))?.props.width).toBeLessThan(50)
  await narrow.unmount()
})

test('promptMaxColumns: no cap when the option is empty', { options: { promptStyle: 'framed' } }, async $ => {
  const ui = await mountPrompt($, 160)
  expect((await ui.find({ key: 'framed' }))?.props.width).toBeGreaterThan(100)
  await ui.unmount()
})

// local: maxColumns limita la larghezza del solo testo; codice e tabelle tengono tutta la larghezza
const WIDE_REPLY = 'A paragraph.\n\n- an item\n\n```ts\nconst a = 1\n```\n\n| A | B |\n|---|---|\n| 1 | 2 |'
const mountReply = ($: Engine, columns: number) =>
  $.ui.mount({ plugin: 'prismantis', surface: 'terminal', component: 'AssistantMessage', props: { text: WIDE_REPLY, isFirstOfReply: true }, viewport: { columns, rows: 40 } })

test('maxColumns: paragraphs and lists get the cap, code and tables do not', { options: { maxColumns: '60' } }, async $ => {
  const ui = await mountReply($, 160)
  expect((await ui.find({ key: 'w0' }))?.props.width).toBe(60)
  expect((await ui.find({ key: 'w1' }))?.props.width).toBe(60)
  expect(await ui.find({ key: 'w2' })).toBeUndefined()
  expect(await ui.find({ key: 'w3' })).toBeUndefined()
  await ui.unmount()
  const narrow = await mountReply($, 50)
  expect(await narrow.find({ key: 'w0' })).toBeUndefined()
  await narrow.unmount()
})

test('maxColumns: no cap when the option is empty', async $ => {
  const ui = await mountReply($, 160)
  expect(await ui.find({ key: 'w0' })).toBeUndefined()
  expect(resolveStyle({ maxColumns: 'abc' }).maxColumns).toBeUndefined()
  expect(resolveStyle({ maxColumns: '0' }).maxColumns).toBeUndefined()
  expect(resolveStyle({ maxColumns: '120' }).maxColumns).toBe(120)
  await ui.unmount()
})

// local: versione del test upstream "/prismantis setup draws each sample in its own style" con framed e folded
test('setup: framed and folded are steps too, each sample drawn in its own style', async $ => {
  const mount = async (step: number) =>
    $.ui.mount({ plugin: 'prismantis', surface: 'terminal', component: 'CommandOutput', props: { command: 'prismantis', args: 'setup', text: `Tables set to box.\n\n${setupText(setupParts(PRESET_NAMES, step))}`, isErrored: false }, viewport: { columns: 100, rows: 40 } })
  // i passi si cercano per nome: upstream ne aggiunge spesso e gli indici scalano
  const at = (name: string) => setupSteps(PRESET_NAMES).findIndex(s => s.name === name)
  const prompts = await mount(at('prompts'))
  expect(setupParts(PRESET_NAMES, at('prompts')).options.map(o => o.value)).toEqual(['bubble', 'wide', 'bar', 'chevron', 'off', 'framed'])
  expect(await prompts.findAll({ type: 'Text', text: /fix the failing test/ })).toHaveLength(6)
  expect(await prompts.find({ type: 'Text', text: /^⠀⡖⣶⣶⢲⠀$/ })).toBeTruthy()
  await prompts.unmount()
  const tools = await mount(at('tools'))
  expect(setupParts(PRESET_NAMES, at('tools')).options.map(o => o.value)).toEqual(['chat', 'tree-dim', 'tree-bold', 'classic', 'folded', 'hide'])
  expect(await tools.find({ type: 'Text', text: /⎿/ })).toBeTruthy()
  expect(await tools.findAll({ type: 'Text', text: /^Read$/ })).toHaveLength(5)
  await tools.unmount()
})

test('diagramHints: the hint goes with the first prompt only', async ($, on) => {
  const seen: (readonly string[] | undefined)[] = []
  mock.env(on, {})
  on('prompt.submit', (_, e) => {
    seen.push(e.context)
    return { text: e.text, context: e.context }
  })
  await $.prompt.submit({ text: 'one', wait: false, origin: { kind: 'composer' } })
  await $.prompt.submit({ text: 'two', wait: false, origin: { kind: 'composer' } })
  expect(seen).toHaveLength(2)
  expect(seen[0]).toContain(HINT)
  expect(seen[0]).toContain(FIGURE_HINT)
  expect(seen[1] ?? []).not.toContain(HINT)
  expect(seen[1] ?? []).not.toContain(FIGURE_HINT)
})

// local: la nota sul pannello stretto (upstream 0.38.2) segue la regola delle altre note: una volta per larghezza
test('diagramHints: the narrow pane hint goes once per pane width', async ($, on) => {
  const seen: (readonly string[] | undefined)[] = []
  mock.env(on, {})
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>engine</Text>
  })
  on('prompt.submit', (_, e) => {
    seen.push(e.context)
    return { text: e.text, context: e.context }
  })
  for (const columns of [70, 70, 80]) {
    const reply = await $.ui.mount({ plugin: 'prismantis', surface: 'terminal', component: 'AssistantMessage', props: { text: 'hi', isFirstOfReply: true }, viewport: { columns, rows: 40 } })
    await reply.unmount()
    await $.prompt.submit({ text: 'draw it', wait: false, origin: { kind: 'composer' } })
  }
  expect(seen.map(c => (c ?? []).some(h => h.includes('columns wide')))).toEqual([true, false, true])
  expect(seen[2]?.some(h => h.includes('80 columns'))).toBe(true)
})

// local: issueHint è tolto per scelta e non va reimplementato. Se un merge futuro lo rimette, questi test falliscono
const contextsOf = async ($: Engine, on: On, prompts: number) => {
  const seen: (readonly string[] | undefined)[] = []
  mock.env(on, {})
  on('prompt.submit', (_, e) => {
    seen.push(e.context)
    return { text: e.text, context: e.context }
  })
  for (let i = 0; i < prompts; i++) await $.prompt.submit({ text: `p${i}`, wait: false, origin: { kind: 'composer' } })
  return seen
}

test('issueHint: tolto, ISSUE_HINT non arriva mai al modello e le note dei diagrammi vanno una volta', async ($, on) => {
  const seen = await contextsOf($, on, 21)
  expect(seen).toHaveLength(21)
  expect(seen[0]).toEqual(expect.arrayContaining([HINT, FIGURE_HINT]))
  expect(seen.some(context => context?.includes(ISSUE_HINT))).toBe(false)
  for (const context of seen.slice(1)) expect(context ?? []).toEqual([])
  expect(resolveStyle({}).issueHint).toBe(false)
})

test('issueHint: tolto, anche con diagramHints spento nessuna nota arriva al modello', { options: { diagramHints: false } }, async ($, on) => {
  const seen = await contextsOf($, on, 11)
  expect(seen).toHaveLength(11)
  for (const context of seen) expect(context ?? []).toEqual([])
})

// local: keyPointHint (upstream 0.49.0) segue la regola delle altre note: una volta per conversazione, con un flag suo
test('keyPointHint: the key point hint goes with the first prompt only', { options: { keyPointHint: true } }, async ($, on) => {
  const seen = await contextsOf($, on, 3)
  expect(seen[0]).toEqual(expect.arrayContaining([HINT, FIGURE_HINT, KEY_POINT_HINT]))
  for (const context of seen.slice(1)) expect(context ?? []).toEqual([])
})

test('keyPointHint: with diagram hints off the key point hint still goes once', { options: { keyPointHint: true, diagramHints: false } }, async ($, on) => {
  const seen = await contextsOf($, on, 3)
  expect(seen[0]).toEqual([KEY_POINT_HINT])
  for (const context of seen.slice(1)) expect(context ?? []).toEqual([])
})

for (const proseStyle of ['shaped', 'clauses'] as const) test(`proseStyle ${proseStyle}: the prose style hint goes with the first prompt only`, { options: { proseStyle, diagramHints: false } }, async ($, on) => {
  const seen = await contextsOf($, on, 3)
  expect(seen[0]).toEqual([PROSE_STYLE_HINT])
  for (const context of seen.slice(1)) expect(context ?? []).toEqual([])
})

test('lists get no copy button', async $ => {
  const ui = await $.ui.mount({ plugin: 'prismantis', surface: 'terminal', component: 'AssistantMessage', props: { text: '- one\n- two', isFirstOfReply: true }, viewport: { columns: 80, rows: 20 } })
  const labels = (await ui.findAll({ type: 'Button' })).map(b => b.props.label)
  expect(labels).not.toContain('⧉ copy')
  await ui.unmount()
})

// local: versione dei test upstream "headings draw no copy button by default" e "sectionCopyButtons puts a … button"
// senza il bottone della lista: 0 bottoni invece di 1, 3 invece di 4
const SECTIONS = '## Message\n\nHello team.\n\n- one\n- two\n\n### Detail\n\nMore.\n\n## Notes\n\nNot copied.'
const sections = (surface: 'terminal' | 'desktop') => ({ plugin: 'prismantis', surface, component: 'AssistantMessage' as const, props: { text: SECTIONS, isFirstOfReply: true }, viewport: { columns: 120, rows: 40 } })

test('lists get no copy button: headings draw no copy button by default', async $ => {
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount(sections(surface))
    expect((await ui.findAll({ type: 'Button' })).filter(b => b.props.label === '⧉ copy')).toHaveLength(0)
    await ui.unmount()
  }
})

for (const copyButtonStyle of ['dim', 'inline', 'hover'] as const) test(`lists get no copy button: sectionCopyButtons ${copyButtonStyle} puts one button on each heading, the list inside the section is copied`, { options: { sectionCopyButtons: true, copyButtonStyle } }, async ($, on) => {
  const copied: string[] = []
  on('ui.copy', (_, e) => {
    copied.push(e.text)
    return { value: { isCopied: true as const } }
  })
  for (const surface of ['terminal', 'desktop'] as const) {
    copied.length = 0
    const ui = await $.ui.mount(sections(surface))
    const buttons = (await ui.findAll({ type: 'Button' })).filter(b => b.props.label === '⧉ copy')
    expect(buttons).toHaveLength(3)
    await ui.press({ key: buttons[0]!.key! })
    expect(copied).toEqual(['Hello team.\n\n- one\n- two\n\n### Detail\n\nMore.'])
    await ui.unmount()
  }
})

// local: versione dei due test upstream "copyButtonStyle hover …" senza il bottone delle liste
const hoverMount = (text: string) => ({ plugin: 'prismantis', surface: 'terminal' as const, component: 'AssistantMessage' as const, props: { text, isFirstOfReply: true }, viewport: { columns: 120, rows: 40 } })
type FloatNode = { type?: string; props?: Record<string, unknown>; children?: unknown[] }
const floatKids = (node: FloatNode) => (node.children ?? []).filter((child): child is FloatNode => !!child && typeof child === 'object')
const floatLabels = (node: FloatNode): string[] => (node.type === 'Button' ? [String(node.props?.label)] : floatKids(node).flatMap(floatLabels))
const floatRoom = (node: FloatNode, room = 0): { labels: string[]; needs: number; room: number }[] => {
  if (node.props?.position === 'absolute' && node.props.display === 'none') {
    const labels = floatLabels(node)
    return [{ labels, needs: labels.reduce((w, label) => w + (w ? 1 : 0) + width(`[ ${label} ]`), 0), room }]
  }
  const here = typeof node.props?.minWidth === 'number' ? node.props.minWidth : room
  return floatKids(node).flatMap(child => floatRoom(child, here))
}

test('lists get no copy button: hover reserves every other floating button\'s width', { options: { copyButtonStyle: 'hover' } }, async $ => {
  const ui = await $.ui.mount(hoverMount('| a |\n|---|\n| 1 |\n\n```\nx\n```\n\n- y\n\n> z\n\n> [!NOTE]\n> w\n\n> ```\n> q\n> ```\n\n- item\n  ```\n  v\n  ```\n\n```mermaid\nflowchart LR\n  A --> B\n```'))
  const floats = floatRoom((await ui.drawn()) as FloatNode).filter(f => !f.labels.includes('⧉ copy reply'))
  expect(floats.length).toBe(8)
  for (const float of floats) expect({ ...float, fits: float.room >= float.needs }).toMatchObject({ fits: true })
  await ui.unmount()
})

test('lists get no copy button: hover anchors right-to-left quotes, alerts and tables at the left', { options: { copyButtonStyle: 'hover', rtl: 'warp' } }, async $ => {
  const anchors = async (text: string) => {
    const ui = await $.ui.mount(hoverMount(text))
    const floats = (await ui.findAll({ type: 'Box' })).filter(b => b.props.position === 'absolute' && b.props.display === 'none' && b.text !== '⧉ copy reply')
    await ui.unmount()
    return floats.map(b => (b.props.left === 0 && b.props.right === undefined ? 'left' : b.props.right === 0 && b.props.left === undefined ? 'right' : 'both'))
  }
  expect(await anchors('- שלום עולם\n- עוד פריט')).toEqual([])
  expect(await anchors('> שלום עולם')).toEqual(['left'])
  expect(await anchors('> [!NOTE]\n> שלום עולם')).toEqual(['left'])
  expect(await anchors('| שם | ערך |\n|---|---|\n| אחד | שתיים |')).toEqual(['left'])
  expect(await anchors('> hello')).toEqual(['right'])
})

// local: versione dei test upstream "copyButtonStyle hover gives every block with copy buttons one dim ⧉ …"
// e "copyButtonStyle hover puts the ⧉ of a right-to-left block at its left …" senza il bottone delle liste
type MarkNode = FloatNode & { hover?: { scope?: string } }
const withParents = (node: MarkNode, parent?: MarkNode): { node: MarkNode; parent?: MarkNode }[] => [{ node, parent }, ...floatKids(node).flatMap(child => withParents(child, node))]
const shownText = (node: FloatNode): string => (node.children ?? []).map(child => (typeof child === 'string' ? child : child && typeof child === 'object' ? shownText(child as FloatNode) : '')).join('')

for (const surface of ['terminal', 'desktop'] as const) test(`lists get no copy button: hover gives every other block one dim ⧉ in the flow, the list none, on ${surface}`, { options: { copyButtonStyle: 'hover' } }, async $ => {
  const ui = await $.ui.mount({ ...hoverMount('| a |\n|---|\n| 1 |\n\n```\nx\n```\n\n- y\n\n> z\n\n> [!NOTE]\n> w\n\n```mermaid\nflowchart LR\n  A --> B\n```\n\nplain'), surface })
  const marks = withParents((await ui.drawn()) as MarkNode).filter(({ node }) => node.type === 'Text' && shownText(node) === '⧉')
  expect(marks).toHaveLength(6)
  // #646: on desktop the ⧉ of a block takes a muted tint of the reply ink instead of dimColor
  const inked = (parent?: MarkNode) => surface === 'desktop' && !parent?.hover?.scope?.endsWith(':reply')
  for (const { node, parent } of marks) expect(inked(parent) ? typeof node.props?.color : node.props?.dimColor).toBe(inked(parent) ? 'string' : true)
  const blocks = marks.map(({ parent }) => parent!).filter(box => !box.hover?.scope?.endsWith(':reply'))
  expect(blocks).toHaveLength(5)
  for (const box of blocks) expect({ scoped: box.hover?.scope !== undefined, flows: box.props?.position !== 'absolute' }).toEqual({ scoped: true, flows: true })
  expect(await ui.find({ key: 'c2' })).toBeUndefined()
  for (const key of ['c0', 'c3', 'c4', 'c5']) expect(((await ui.find({ key }))?.children[0] as FloatNode).props?.columnGap).toBe(1)
  await ui.unmount()
})

test('lists get no copy button: hover puts the ⧉ of right-to-left quotes, alerts and tables at the left', { options: { copyButtonStyle: 'hover', rtl: 'warp' } }, async $ => {
  const side = async (text: string) => {
    const ui = await $.ui.mount(hoverMount(text))
    const row = (await ui.find({ key: 'c0' }))?.children[0] as FloatNode | undefined
    const flow = row ? floatKids(row).filter(child => child.props?.position !== 'absolute') : []
    const marked = (child?: FloatNode) => !!(child as MarkNode | undefined)?.hover?.scope
    await ui.unmount()
    return marked(flow[0]) ? 'left' : marked(flow.at(-1)) ? 'right' : 'none'
  }
  expect(await side('- שלום עולם\n- עוד פריט')).toBe('none')
  expect(await side('> שלום עולם')).toBe('left')
  expect(await side('> [!NOTE]\n> שלום עולם')).toBe('left')
  expect(await side('| שם | ערך |\n|---|---|\n| אחד | שתיים |')).toBe('left')
  expect(await side('> hello שלום')).toBe('right')
  expect(await side('> hello')).toBe('right')
})

// local: percorsi cliccabili (hooks/filelink.ts)
test('filelink: fileTarget rende assoluto il percorso, con riga e colonna', async () => {
  const win = 'E:\\AI\\proj'
  expect(fileTarget('utils/x.lua:12', win, '/e/msys64/home/me')).toEqual({ path: 'E:/AI/proj/utils/x.lua', line: '12', col: undefined })
  expect(fileTarget('C:\\APPL\\w.lua:5:3', win, '')).toEqual({ path: 'C:/APPL/w.lua', line: '5', col: '3' })
  expect(fileTarget('/e/AI/x.lua', win, '')?.path).toBe('E:/AI/x.lua')
  expect(fileTarget('~/.zshrc', win, '/e/msys64/home/me')?.path).toBe('E:/msys64/home/me/.zshrc')
  expect(fileTarget('../a/./b.md', win, '')?.path).toBe('E:/AI/a/b.md')
  expect(fileTarget('/tmp/x.log', win, '')).toBeUndefined()
  expect(fileTarget('/home/me/x.ts:4', '/srv/app', '/home/me')).toEqual({ path: '/home/me/x.ts', line: '4', col: undefined })
  expect(fileTarget('git status', win, '')).toBeUndefined()
  expect(fileTarget('foo', win, '')).toBeUndefined()
  expect(fileHref({ path: 'E:/my dir/x.lua', line: '7' })).toBe('vscode://file/E:/my%20dir/x.lua:7')
  expect(fileHref({ path: '/home/me/x.ts' })).toBe('vscode://file/home/me/x.ts')
})

const filelinkText = '| File | Nota |\n|---|---|\n| `utils/open-file.lua:12` | apre |\n| `vim.lsp.enable` | no |'

test('filelink: senza FORCE_HYPERLINK=1 nessun link ai file (Claude Code scriverebbe "testo URL")', async ($, on) => {
  mock.env(on, {})
  on('session.version', () => ({ value: { version: '2.1.302', base: '2.1.302' } }))
  on('session.cwd', () => ({ value: 'E:\\AI\\proj' }))
  on('fs.exists', () => ({ value: true }))
  const ui = await $.ui.mount({ plugin: 'prismantis', surface: 'terminal', component: 'AssistantMessage', props: { text: filelinkText, isFirstOfReply: true }, viewport: { columns: 60, rows: 20 } })
  expect(await ui.findAll({ type: 'Link' })).toHaveLength(0)
  // la tabella la disegna prismantis (bottone copy), non il renderer di Claude Code
  expect((await ui.findAll({ type: 'Button' })).map(b => b.props.label)).toContain('⧉ md')
  await ui.unmount()
})

test('filelink: in una tabella un `code` che porta a un file esistente diventa un link, gli altri no', async ($, on) => {
  mock.env(on, { FORCE_HYPERLINK: '1' })
  on('session.version', () => ({ value: { version: '2.1.302', base: '2.1.302' } }))
  on('session.cwd', () => ({ value: 'E:\\AI\\proj' }))
  // l'ambiente passa il percorso nativo: E:\AI\... su Windows; su Linux E:/AI/... è relativo e arriva
  // dopo la cartella corrente. Conta solo che chieda quel file
  on('fs.exists', (_$, e) => ({ value: e.path.replace(/\\/g, '/').endsWith('E:/AI/proj/utils/open-file.lua') }))
  // 24 colonne: la cella del percorso va a capo, ogni pezzo resta un link
  const ui = await $.ui.mount({ plugin: 'prismantis', surface: 'terminal', component: 'AssistantMessage', props: { text: filelinkText, isFirstOfReply: true }, viewport: { columns: 24, rows: 20 } })
  const hrefs = (await ui.findAll({ type: 'Link' })).map(l => l.props.href)
  expect((await ui.findAll({ type: 'Button' })).map(b => b.props.label)).toContain('⧉ md')
  expect(hrefs.length).toBeGreaterThan(1)
  expect(hrefs.every(h => h === 'vscode://file/E:/AI/proj/utils/open-file.lua:12')).toBe(true)
  await ui.unmount()
})

// local: filelink unito ai percorsi cliccabili di upstream (f6459c2)
const mergedLinks = (on: On, exists: (path: string) => boolean) => {
  mock.env(on, { FORCE_HYPERLINK: '1', HOME: 'E:\\home\\me' })
  on('session.version', () => ({ value: { version: '2.1.302', base: '2.1.302' } }))
  on('session.cwd', () => ({ value: 'E:\\AI\\proj' }))
  on('session.root', () => ({ value: 'E:\\AI\\proj' }))
  on('fs.exists', (_$, e) => ({ value: exists(e.path.replace(/\\/g, '/')) }))
}

test('filelink: in prosa un percorso a un file esistente prende vscode://, uno mancante il file:// di upstream', async ($, on) => {
  mergedLinks(on, path => path.endsWith('E:/AI/proj/utils/open-file.lua'))
  const ui = await $.ui.mount({ plugin: 'prismantis', surface: 'terminal', component: 'AssistantMessage', props: { text: 'Vedi ./utils/open-file.lua oppure ./utils/missing.lua ora', isFirstOfReply: true }, viewport: { columns: 100, rows: 20 } })
  const hrefs = (await ui.findAll({ type: 'Link' })).map(l => l.props.href)
  expect(hrefs).toEqual(['vscode://file/E:/AI/proj/utils/open-file.lua', 'file:///E:/AI/proj/utils/missing.lua'])
  await ui.unmount()
})

// local: fullPaths (upstream 0.49.0, #562) vale anche per gli href vscode://, con riga e colonna
test('filelink: con fullPaths un percorso con vscode:// si mostra assoluto come quelli con file://', { options: { fullPaths: true } }, async ($, on) => {
  mergedLinks(on, path => path.endsWith('E:/AI/proj/utils/open-file.lua'))
  const ui = await $.ui.mount({ plugin: 'prismantis', surface: 'terminal', component: 'AssistantMessage', props: { text: 'Vedi `utils/open-file.lua:12`, ./utils/missing.lua e `E:\\AI\\proj\\utils\\open-file.lua` ora', isFirstOfReply: true }, viewport: { columns: 120, rows: 20 } })
  const links = (await ui.findAll({ type: 'Link' })).map(l => [l.props.label, l.props.href])
  expect(links).toEqual([
    ['E:\\AI\\proj\\utils\\open-file.lua:12', 'vscode://file/E:/AI/proj/utils/open-file.lua:12'],
    ['E:\\AI\\proj\\utils\\missing.lua', 'file:///E:/AI/proj/utils/missing.lua'],
    ['E:\\AI\\proj\\utils\\open-file.lua', 'vscode://file/E:/AI/proj/utils/open-file.lua'],
  ])
  await ui.unmount()
})

test('folded: una riga di tool ha il link file:// di upstream al suo file', { options: { toolStyle: 'folded' } }, async ($, on) => {
  mergedLinks(on, () => false)
  const ui = await $.ui.mount({ plugin: 'prismantis', surface: 'terminal', component: 'ToolUse', props: call('Read', { file_path: 'E:\\AI\\proj\\src\\main.ts' }, 't1') })
  expect((await ui.findAll({ type: 'Link' })).map(l => l.props.href)).toEqual(['file:///E:/AI/proj/src/main.ts'])
  expect(await ui.find({ type: 'Text', text: /^Read$/ })).toBeTruthy()
  await ui.unmount()
})

// local: parte di #516 (0.47.0) presa senza compareTable. Un numero prende il colore che il look della tabella
// dà alla cella; in una cella senza look resta nel colore dei numeri
test('table numbers: a cell colored by benchTable keeps its color on the number, a plain cell keeps the number color', { options: { benchTable: 'color' } }, async $ => {
  const t = resolveStyle({ benchTable: 'color' }).theme
  const text = '| Benchmark | Before | Change |\n|:----------|-------:|:-------|\n| parse | 12.4 ms | -10% |\n| layout | 19.6 ms | +14% |'
  const ui = await $.ui.mount({ plugin: 'prismantis', surface: 'terminal', component: 'AssistantMessage', props: { text, isFirstOfReply: true }, viewport: { columns: 100, rows: 20 } })
  const plain = await ui.findAll({ type: 'Text', text: /^12\.4$/ })
  expect(plain.length).toBeGreaterThan(0)
  expect(plain.every(n => n.props.color === t.number)).toBe(true)
  // +14% è una regressione, rossa: il verde dei miglioramenti in catppuccin-mocha è uguale al colore dei numeri
  const change = await ui.findAll({ type: 'Text', text: /^\+14%$/ })
  expect(change.length).toBeGreaterThan(0)
  expect(change.every(n => n.props.color !== t.number)).toBe(true)
  expect(change.some(n => n.props.color !== undefined)).toBe(true)
  await ui.unmount()
})

// local: diffLayout (hooks/diffsplit.tsx), i blocchi ```diff delle risposte affiancati
const DIFF_REPLY = [
  'Ecco la modifica:',
  '',
  '```diff',
  'diff --git a/src/app.ts b/src/app.ts',
  'index 1111111..2222222 100644',
  '--- a/src/app.ts',
  '+++ b/src/app.ts',
  '@@ -4,3 +4,4 @@ export const x = 1',
  ' const a = 1',
  '-const b = 2',
  '+const b = 3',
  '+const c = 4',
  ' const d = 5',
  '```',
].join('\n')
const mountDiff = ($: Engine, columns: number, text = DIFF_REPLY) =>
  $.ui.mount({ plugin: 'prismantis', surface: 'terminal', component: 'AssistantMessage', props: { text, isFirstOfReply: true }, viewport: { columns, rows: 40 } })
// le righe affiancate del primo file del blocco 1 (il blocco 0 è il paragrafo), prima riga visiva di ogni coppia
const pairRows = async (ui: Awaited<ReturnType<typeof mountDiff>>, file = 0) =>
  (await ui.findAll({ type: 'Box' })).filter(n => new RegExp(`^ds1\\.f${file}\\.p\\d+\\.0$`).test(n.key ?? ''))

test('diffLayout: a ```diff block in a reply draws the old lines left and the new lines right', async $ => {
  const ui = await mountDiff($, 160)
  const rows = await pairRows(ui)
  expect(rows).toHaveLength(4)
  expect(rows[0]!.text).toMatch(/4 {3}const a = 1 +│ 4 {3}const a = 1/)
  expect(rows[1]!.text).toMatch(/5 - const b = 2 +│ 5 \+ const b = 3/)
  expect(rows[2]!.text).toMatch(/^ +│ 6 \+ const c = 4/)
  expect(rows[3]!.text).toMatch(/6 {3}const d = 5 +│ 7 {3}const d = 5/)
  // il separatore sta nella stessa colonna in ogni riga, anche con il lato sinistro vuoto
  expect(new Set(rows.map(r => r.text!.indexOf('│'))).size).toBe(1)
  // intestazione: solo il percorso e i conteggi, niente righe diff --git, index o @@
  expect(await ui.find({ type: 'Text', text: /^src\/app\.ts $/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /@@|^diff --git|^index / })).toBeUndefined()
  await ui.unmount()
})

test('diffLayout: unified keeps the code block, auto falls back to it when the terminal is narrow', { options: { diffLayout: 'unified' } }, async $ => {
  const ui = await mountDiff($, 160)
  expect(await pairRows(ui)).toHaveLength(0)
  expect(await ui.find({ type: 'Text', text: /── diff/ })).toBeDefined()
  await ui.unmount()
  expect(resolveStyle({}).diffLayout).toBe('auto')
  expect(resolveStyle({ diffLayout: 'boh' }).diffLayout).toBe('auto')
})

test('diffLayout: auto needs room for both sides, split draws side by side in a narrower terminal', async $ => {
  const narrow = await mountDiff($, 80)
  expect(await pairRows(narrow)).toHaveLength(0)
  expect(await narrow.find({ type: 'Text', text: /── diff/ })).toBeDefined()
  await narrow.unmount()
})

test('diffLayout: split draws side by side at 80 columns', { options: { diffLayout: 'split' } }, async $ => {
  const ui = await mountDiff($, 80)
  expect(await pairRows(ui)).toHaveLength(4)
  await ui.unmount()
})

// local: versione dei test upstream "a fenced diff block draws added and removed lines in the theme diff colors" e
// "a fenced diff block in a theme with no diff colors keeps the number and flag colors" (#696), che falliscono per
// scelta: con diffLayout auto a 120 colonne il blocco è affiancato. Qui gli stessi controlli dove resta un blocco di codice
const FENCED = '```diff\n const a = 1\n-const b = 2\n+const b = 3\n```'
const inked = async (ui: Awaited<ReturnType<typeof mountDiff>>, color: string | undefined) =>
  (await ui.findAll({ type: 'Text' })).filter(n => n.props.color === color).map(n => n.text ?? '').join('|')

for (const [diffLayout, columns] of [['unified', 120], ['auto', 80]] as const) test(`diffLayout ${diffLayout} at ${columns} columns: a fenced diff block that stays code takes the theme diff colors (#696)`, { options: { theme: 'nord', diffLayout } }, async $ => {
  const ui = await mountDiff($, columns, FENCED)
  expect(await pairRows(ui)).toHaveLength(0)
  expect(await inked(ui, PRESETS.nord.diffAdded)).toContain('const b = 3')
  expect(await inked(ui, PRESETS.nord.diffRemoved)).toContain('const b = 2')
  expect(await inked(ui, PRESETS.nord.diffAdded)).not.toContain('const a = 1')
  await ui.unmount()
})

test('diffLayout unified: a fenced diff block in a theme with no diff colors keeps the number and flag colors (#696)', { options: { theme: 'mono', numberColor: '#00aa00', codeFlagColor: '#aa0000', diffLayout: 'unified' } }, async $ => {
  const ui = await mountDiff($, 120, FENCED)
  expect(await inked(ui, '#00aa00')).toContain('const b = 3')
  expect(await inked(ui, '#aa0000')).toContain('const b = 2')
  await ui.unmount()
})

test('diffLayout: several files in one block, plain diff -u headers, a new file and blank context lines', async $ => {
  const text = [
    '```diff',
    '--- a/one.md',
    '+++ b/one.md',
    '@@ -1,3 +1,3 @@',
    ' # Titolo',
    '',
    '-vecchia riga',
    '+nuova riga',
    '--- /dev/null',
    '+++ b/two.md',
    '@@ -0,0 +1,2 @@',
    '+prima',
    '+seconda',
    '```',
  ].join('\n')
  const files = parsePatch(text.split('\n').slice(1, -1))
  expect(files.map(f => f.path)).toEqual(['one.md', 'two.md'])
  expect(files[0]!.hunks[0]!.lines).toEqual([' # Titolo', ' ', '-vecchia riga', '+nuova riga'])
  const ui = await mountDiff($, 160, `Due file:\n\n${text}`)
  expect(await pairRows(ui, 0)).toHaveLength(3)
  expect(await pairRows(ui, 1)).toHaveLength(2)
  expect(await ui.find({ type: 'Text', text: /^two\.md $/ })).toBeDefined()
  await ui.unmount()
})

test('diffLayout: a hand-written diff without @@ lines draws side by side, without line numbers', async $ => {
  const body = [' - due round consecutivi;', '-- un fix ne introduce un altro.', '+- i fix spostano il difetto', '+  invece di toglierlo.']
  const files = parsePatch(body)
  expect(files).toHaveLength(1)
  expect(files[0]!.numbered).toBe(false)
  expect(files[0]!.hunks[0]!.lines).toEqual(body)
  const ui = await mountDiff($, 160, ['Proposta:', '', '```diff', ...body, '```'].join('\n'))
  const rows = await pairRows(ui)
  expect(rows).toHaveLength(3)
  expect(rows[1]!.text).toMatch(/- - un fix ne introduce un altro\. +│ +\+ - i fix spostano il difetto/)
  expect(rows[2]!.text).toMatch(/^ +│ +\+ {3}invece di toglierlo\./)
  // nessuna colonna di numeri: il testo non ha cifre
  expect(rows.every(r => !/\d/.test(r.text!))).toBe(true)
  expect(new Set(rows.map(r => r.text!.indexOf('│'))).size).toBe(1)
  await ui.unmount()
})

test('diffLayout: a block that starts with @@, and @@ lines without numbers', async $ => {
  const first = parsePatch(['@@ -62,2 +62,2 @@', ' ctx', '-a', '+b'])
  expect(first).toHaveLength(1)
  expect(first[0]!.numbered).toBe(true)
  expect(first[0]!.hunks[0]).toEqual({ oldStart: 62, newStart: 62, lines: [' ctx', '-a', '+b'] })
  const ui = await mountDiff($, 160, ['```diff', '@@ -62,2 +62,2 @@', ' ctx', '-a', '+b', '```'].join('\n'))
  const rows = (await ui.findAll({ type: 'Box' })).filter(n => /^ds0\.f0\.p\d+\.0$/.test(n.key ?? ''))
  expect(rows[1]!.text).toMatch(/63 - a +│ 63 \+ b/)
  await ui.unmount()
  const titled = parsePatch(['@@ ## Loop', ' Ripeti round', '-massimo di 3 round.', '+massimo di 3 round, compreso quello di verifica.', '@@ ## Uscita', ' Esci dal loop'])
  expect(titled).toHaveLength(1)
  expect(titled[0]!.numbered).toBe(false)
  expect(titled[0]!.hunks.map(h => h.lines.length)).toEqual([3, 1])
})

test('diffLayout: a diff block with a line of prose and no @@ stays a code block', async $ => {
  const text = ['Nota:', '', '```diff', 'prima la riga vecchia, poi la nuova', '-vecchia', '+nuova', '```'].join('\n')
  expect(parsePatch(text.split('\n').slice(3, -1))).toEqual([])
  const ui = await mountDiff($, 160, text)
  expect(await pairRows(ui)).toHaveLength(0)
  expect(await ui.find({ type: 'Text', text: /── diff/ })).toBeDefined()
  await ui.unmount()
})

// local: messageNav sui prompt. Le voci dei comandi sono come nei transcript veri: un comando che va al
// modello comincia da <command-message>, uno locale da <command-name> con le righe rientrate.
const navYou = (text: string): Entry => ({ role: 'user', text, toolUses: [] })
const navClaude = (text: string, tools: string[] = []): Entry => ({ role: 'assistant', text, toolUses: tools.map(tool_use_id => ({ tool_use_id })) })
const REVIEW = '<command-message>3_independent-review</command-message>\n<command-name>/3_independent-review</command-name>\n<command-args>ICH-12</command-args>'
const EFFORT = '<command-name>/effort</command-name>\n            <command-message>effort</command-message>\n            <command-args>max</command-args>'
const navTop: Seen = { first: 0, last: 3, of: 4 }

test('messageNav prompts: a slash command keys as the line typed, local or prompt command alike', () => {
  expect(typedCommand(REVIEW)).toBe('/3_independent-review ICH-12')
  expect(typedCommand(EFFORT)).toBe('/effort max')
  expect(typedCommand('<command-name>/clear</command-name>\n            <command-message>clear</command-message>\n            <command-args></command-args>')).toBe('/clear')
  expect(typedCommand('/effort max')).toBeUndefined()
  expect(typedCommand('<div>fix this</div>')).toBeUndefined()
  expect(navKey(REVIEW)).toBe(textKey('/3_independent-review ICH-12'))
  expect(navKey('/3_independent-review ICH-12')).toBe(navKey(REVIEW))
  // un comando che vcc-compact ricostruisce porta le istruzioni dopo i tag: la chiave resta la riga digitata
  expect(navKey(`${REVIEW}\n# Review\nRead <command-name>/other</command-name> too`)).toBe(textKey('/3_independent-review ICH-12'))
})

test('messageNav prompts: only your prompts and slash commands are stops, not Claude, engine tags or the vcc-compact summary', () => {
  const session = [navYou('fix the bug'), navClaude('done', ['t1']), navYou(REVIEW), navYou(EFFORT), navYou('<task-notification>x</task-notification>'), navYou('<local-command-stdout>Set effort</local-command-stdout>'), navYou('[vcc-compact] summary'), navYou('<div>fix this</div>')]
  expect(spotsOf(session, true).map(spot => spot.stop)).toEqual([true, false, true, true, false, false, false, true])
  // senza `prompts` le fermate restano quelle di upstream
  expect(spotsOf(session).map(spot => spot.stop)).toEqual([true, true, false, false, false, false, true, true])
})

test('messageNav prompts: ▲ and ▼ step through your prompts and slash commands, passing over Claude', () => {
  const nav = newNav()
  nav.spots = spotsOf([navYou('first prompt'), navClaude('reply one'), navYou(REVIEW), navClaude('review done', ['t1']), navYou('second prompt'), navClaude('reply two')], true)
  const rows: [string, string, Seen | null, boolean][] = [
    ['p1', navKey('first prompt'), null, true],
    ['r1', navKey('reply one'), null, false],
    // la riga che il motore disegna per il comando mostra la riga digitata
    ['cmd', navKey('/3_independent-review ICH-12'), null, true],
    ['t1', toolKey('t1'), null, false],
    ['rv', navKey('review done'), null, false],
    ['p2', navKey('second prompt'), null, true],
    ['r2', navKey('reply two'), navTop, false],
  ]
  for (const [id, key, onScreen, isMessage] of rows) noteSeen(nav, id, key, onScreen, isMessage)
  expect(navPress(nav, 'up')).toEqual({ to: 'p2' })
  expect(navPress(nav, 'up')).toEqual({ to: 'cmd' })
  expect(navPress(nav, 'up')).toEqual({ to: 'p1' })
  expect(navPress(nav, 'up')).toBeUndefined()
  expect(navPress(nav, 'down')).toEqual({ to: 'cmd' })
  expect(navPress(nav, 'down')).toEqual({ to: 'p2' })
  expect(navPress(nav, 'down')).toBeUndefined()
})

test('messageNav prompts: ▲ under a long reply of Claude cut at the top goes to your prompt, not to the start of the reply', () => {
  const nav = newNav()
  nav.spots = spotsOf([navYou('first prompt'), navClaude('a long reply')], true)
  noteSeen(nav, 'p1', navKey('first prompt'), null, true)
  noteSeen(nav, 'r1', navKey('a long reply'), { first: 3, last: 10, of: 20 }, false)
  expect(navPress(nav, 'up')).toEqual({ to: 'p1' })
})

// local: il `framed` locale non segue clockPosition (#755) né promptTextAlign (#703), come promptAlign e promptWidth
for (const surface of ['terminal', 'desktop'] as const) test(`framed ignores clockPosition below and promptTextAlign right on ${surface}: the time stays before the text`, { options: { promptStyle: 'framed', clock: '24h', clockPosition: 'below', promptTextAlign: 'right' } }, async ($, on) => {
  mock.clock(on, { now: new Date(2026, 0, 10, 9, 7, 3).getTime() })
  on('prompt.submit', (_, e) => ({ text: e.text, context: e.context }))
  await $.prompt.submit({ text: 'ciao\nmondo', wait: false, origin: { kind: 'composer' } })
  const ui = await $.ui.mount({ plugin: 'prismantis', component: 'UserMessage', requestId: `clock-${surface}`, props: { text: 'ciao\nmondo', origin: { kind: 'composer' } as never, isExpanded: true }, viewport: { columns: 80, rows: 10 }, surface })
  expect(await ui.find({ key: 'framed' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^09:07 $/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^09:07$/ })).toBeUndefined()
  expect((await ui.findAll({ type: 'Box' })).some(b => b.props.alignItems === 'flex-end' || b.props.justifyContent === 'flex-end')).toBe(false)
  await ui.unmount()
})

// local: le note escono una volta per conversazione, quindi anche senza superfici collegate (#738) le porta solo il primo prompt
for (const [surfaces, first] of [['desktop', true], ['terminal,desktop', true], ['terminal', false]] as const) test(`surfaces ${surfaces}, none attached yet: the first prompt ${first ? 'alone carries' : 'does not carry'} the render hints`, { options: { surfaces } }, async ($, on) => {
  const seen: (readonly string[] | undefined)[] = []
  mock.env(on, {})
  on('session.surfaces', () => ({ value: [] }))
  on('prompt.submit', (_, e) => {
    seen.push(e.context)
    return { text: e.text, context: e.context }
  })
  await $.prompt.submit({ text: 'plan it', wait: false, origin: { kind: 'composer' } })
  await $.prompt.submit({ text: 'plan it', wait: false, origin: { kind: 'bridge' } })
  expect(seen.map(c => (c ?? []).includes(FIGURE_HINT))).toEqual([first, false])
})

// local: con hide il gruppo non disegna niente, neanche il thinking di thinkingStyle (#735) e le miniature (#757)
const pictureCall = { ...call('Read', { file_path: '/work/blue.png' }, 'pic-1'), output: { type: 'image', file: { base64: 'AAAA', type: 'image/png' } } }
const pictureGroup = (on: On) => {
  mock.env(on, { TERM: 'xterm-kitty', KITTY_WINDOW_ID: '1', HOME: '/home/me', FORCE_HYPERLINK: '0' })
  on('session.version', () => ({ value: { version: '2.1.354', base: '2.1.354' } }))
  on('ui.render', { component: 'ToolGroup' }, () => ({ type: 'engine' as const, ref: 0 }))
  return { plugin: 'prismantis', surface: 'terminal' as const, component: 'ToolGroup' as const, props: { calls: [pictureCall], isActive: false, isExpanded: false }, viewport: { columns: 100, rows: 40, isFullscreen: true } }
}

test('hide: a group with a picture and a group of thinking alone draw nothing', { options: { toolStyle: 'hide', thinkingStyle: 'summary' } }, async ($, on) => {
  const group = pictureGroup(on)
  for (const calls of [[pictureCall], []]) {
    const ui = await $.ui.mount({ ...group, requestId: `hide-${calls.length}`, props: { ...group.props, calls } })
    expect(JSON.stringify(await ui.drawn())).not.toContain('"type":"engine"')
    expect(await ui.find({ type: 'Text' })).toBeUndefined()
    await ui.unmount()
  }
})

for (const toolOutput of ['full', 'quiet'] as const) test(`folded with toolOutput ${toolOutput}: a finished group keeps Claude Code's thumbnails under its row (#757)`, { options: { toolStyle: 'folded', toolOutput } }, async ($, on) => {
  const ui = await $.ui.mount(pictureGroup(on))
  const drawn = JSON.stringify(await ui.drawn())
  expect(drawn).toContain('"type":"engine"')
  expect(drawn).toContain('Read')
  await ui.unmount()
})
