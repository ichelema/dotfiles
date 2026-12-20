import { expect, test } from 'claude-code/testing'

const PANE = {
  plugin: 'ask-pane',
  component: 'Pane',
  requestId: 'ask-pane',
  props: {
    title: 'Fix',
    isFocused: true,
    bodyColumns: 40,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 30 },
    view: {},
  },
} as const

const ONE = [
  {
    question: 'Fixare i finding?',
    header: 'Fix',
    multiSelect: false,
    options: [
      { label: 'Fixa tutti', description: 'Applica tutti i fix' },
      { label: 'Non fixare', description: 'Lascia tutto' },
    ],
  },
]

const MULTI = [
  {
    question: 'Quali finding?',
    header: 'Finding',
    multiSelect: true,
    options: [
      { label: '#1', description: 'primo' },
      { label: '#2', description: 'secondo' },
    ],
  },
]

// Il motore: `ui.open` con wait resta in attesa finché il pane non si chiude,
// e il dialog standard (sotto la mod) risponde 'dialog'.
const engine = (on: any) => {
  let opened!: () => void
  let closed!: (value: unknown) => void
  const isOpen = new Promise<void>(r => (opened = r))
  const shut = new Promise<unknown>(r => (closed = r))
  on('ui.open', async () => {
    opened()
    const value = await shut
    return { value: { isPlaced: true, origin: { kind: 'plugin' }, value } }
  })
  on('ui.close', (_: unknown, e: { value?: unknown }) => {
    closed(e.value)
    return { value: undefined }
  })
  on('tool.call', () => ({ result: 'dialog' }))
  on('process.run', (_: unknown, e: { argv: readonly string[] }) => {
    statuses.push(e.argv.at(-1)!)
    return { value: { exitCode: 0, stdout: '', stderr: '' } }
  })

  return isOpen
}

let statuses: string[] = []

test('segnala la domanda con OSC 7501 (kitty, Zellij) e poi la ripresa', async ($, on) => {
  statuses = []
  const isOpen = engine(on)
  const call = $.tool.call({ tool: 'AskUserQuestion', questions: ONE })
  await isOpen
  expect(statuses).toEqual(['state=blocked:kind=question'])

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'q0-o0' })
  await ui.unmount()
  await call
  expect(statuses).toEqual(['state=blocked:kind=question', 'state=working'])
})

for (const surface of ['terminal', 'desktop'] as const) {
  test(`un clic nel pannello risponde al tool (${surface})`, async ($, on) => {
    const isOpen = engine(on)
    const call = $.tool.call({ tool: 'AskUserQuestion', questions: ONE })
    await isOpen

    const ui = await $.ui.mount({ ...PANE, surface })
    expect((await ui.find({ type: 'Text', text: /Fixare i finding/ }))?.text).toBe(
      'Fixare i finding?',
    )
    await ui.press({ key: 'q0-o1' })
    await ui.unmount()

    const ran = await call
    expect(ran.result).toEqual({
      questions: ONE,
      answers: { 'Fixare i finding?': 'Non fixare' },
    })
  })

  test(`scelta multipla con Invia (${surface})`, async ($, on) => {
    const isOpen = engine(on)
    const call = $.tool.call({ tool: 'AskUserQuestion', questions: MULTI })
    await isOpen

    const ui = await $.ui.mount({ ...PANE, surface })
    await ui.press({ key: 'q0-o0' })
    await ui.press({ key: 'q0-o1' })
    await ui.press({ key: 'submit' })
    await ui.unmount()

    expect((await call).result).toEqual({
      questions: MULTI,
      answers: { 'Quali finding?': '#1, #2' },
    })
  })

  test(`«Usa il dialog» torna al dialog standard (${surface})`, async ($, on) => {
    const isOpen = engine(on)
    const call = $.tool.call({ tool: 'AskUserQuestion', questions: ONE })
    await isOpen

    const ui = await $.ui.mount({ ...PANE, surface })
    await ui.press({ key: 'dialog' })
    await ui.unmount()

    expect((await call).result).toBe('dialog')
  })
}

test('più domande: una per tab, la scelta passa al tab dopo', async ($, on) => {
  const isOpen = engine(on)
  const TWO = [...ONE, { ...ONE[0]!, question: 'Committare?', header: 'Commit' }]
  const call = $.tool.call({ tool: 'AskUserQuestion', questions: TWO })
  await isOpen

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /Committare/ })).toBeUndefined()
  await ui.press({ key: 'q0-o0' })
  expect(await ui.find({ type: 'Text', text: /Fixare i finding/ })).toBeUndefined()
  await ui.press({ key: 'q1-o1' })
  await ui.press({ key: 'tab-0' })
  expect((await ui.find({ type: 'Text', text: /Fixare i finding/ }))?.text).toBe(
    'Fixare i finding?',
  )
  await ui.press({ key: 'submit' })
  await ui.unmount()

  expect((await call).result).toEqual({
    questions: TWO,
    answers: { 'Fixare i finding?': 'Fixa tutti', 'Committare?': 'Non fixare' },
  })
})

test('terminale stretto: torna al dialog standard', async ($, on) => {
  on('ui.open', () => ({
    value: { isPlaced: false, reason: 'below 144 columns' },
  }))
  on('ui.close', () => ({ value: undefined }))
  on('tool.call', () => ({ result: 'dialog' }))

  const ran = await $.tool.call({ tool: 'AskUserQuestion', questions: ONE })
  expect(ran.result).toBe('dialog')
})
