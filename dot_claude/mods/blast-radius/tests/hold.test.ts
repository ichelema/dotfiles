import { expect, mock, test } from 'claude-code/testing'

// A Yes or No pressed while the call is held answers the agent at once: Yes lets the
// Bash tool run the command (the mod does not run it), No refuses it, and nothing is
// left over for a later tool result. Past the hold the call is refused and queued.
test('hold: Yes or No within the hold answers the call itself', async ($, on) => {
  const clock = mock.clock(on)
  const ran: string[][] = []
  on('session.start', () => ({ cwd: '/w' }) as never)
  on('session.cwd', () => ({ value: '/w' }) as never)
  on('ui.open', () => ({ value: { isPlaced: true } }) as never)
  for (const op of ['ui.close', 'ui.toast', 'ui.log'] as const) on(op, () => ({ value: undefined }) as never)
  on('ui.render', ($, e) => ($.ui.resolve(e as never) as never as { Text: (p: object) => unknown }).Text({ children: '' }) as never)
  on('process.run', (_$, e) => {
    ran.push([...e.argv])
    if (e.argv[0] === 'bash' && e.argv[2]?.startsWith('\nshopt')) return { value: { exitCode: 0, stdout: '1 1024 1\nbuild/a\n', stderr: '' } } as never
    return { value: { exitCode: 0, stdout: '', stderr: '' } } as never
  })
  on('tool.call', () => ({ result: { ran: true } as never }))
  await $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true } as never)

  const start = (command: string) => $.tool.call({ tool: 'Bash', tool_use_id: command, command } as never)
  const modRan = (command: string) => ran.some((a) => a[0] === 'bash' && a[1] === '-c' && a[2] === command)
  const pane = () =>
    $.ui.mount({
      plugin: 'blast-radius', surface: 'terminal', component: 'Pane', requestId: 'blast-radius',
      props: { title: 'Blast Radius', isFocused: true, bodyColumns: 80 } as never,
    })

  // Yes 4 s in: the Bash tool runs it and its result goes back to the agent
  const yes = start('rm -rf build')
  await clock.settle()
  let ui = await pane()
  await clock.advance(4000)
  await ui.press({ key: 'yes1' })
  expect(await yes).toMatchObject({ result: { ran: true } })
  expect(modRan('rm -rf build')).toBe(false)
  await ui.unmount()

  // No: refused, said so, never run
  const no = start('git clean -fdx')
  await clock.settle()
  ui = await pane()
  await ui.press({ key: 'no2' })
  expect(await no).toMatchObject({ deny: expect.stringContaining('the user pressed No on this command (#2)') })
  expect(modRan('git clean -fdx')).toBe(false)
  await ui.unmount()

  // Both were answered in place: the next tool result carries no outcome
  expect((await start('ls')) as object).not.toHaveProperty('context', expect.anything())

  // Past the hold: refused and queued, and a later Yes runs it from the mod
  const late = start('git reset --hard')
  await clock.settle()
  await clock.advance(9000)
  expect(await late).toMatchObject({ deny: expect.stringContaining('queued this command as #3') })
  ui = await pane()
  await ui.press({ key: 'yes3' })
  expect(modRan('git reset --hard')).toBe(true)
  await ui.unmount()
})

// A hook that fails or overruns its budget would let the engine run the risky
// command: the .catch refuses it instead.
test('hold: a failing hook refuses the risky command instead of running it', async ($, on) => {
  on('session.start', () => ({ cwd: '/w' }) as never)
  on('session.cwd', () => ({ value: '/w' }) as never)
  on('ui.open', () => {
    throw new Error('no surface')
  })
  for (const op of ['ui.close', 'ui.toast', 'ui.log'] as const) on(op, () => ({ value: undefined }) as never)
  on('process.run', (_$, e) => {
    if (e.argv[0] === 'bash' && e.argv[2]?.startsWith('\nshopt')) return { value: { exitCode: 0, stdout: '1 1024 1\nbuild/a\n', stderr: '' } } as never
    return { value: { exitCode: 0, stdout: '', stderr: '' } } as never
  })
  on('tool.call', () => ({ result: { ran: true } as never }))
  await $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true } as never)

  const r = await $.tool.call({ tool: 'Bash', tool_use_id: 'x', command: 'rm -rf build' } as never)
  expect(r).toMatchObject({ deny: expect.stringContaining("ran past the hook's time limit") })
  expect(r).not.toHaveProperty('result')
})
