// vcc-observer: mod di sola prova, caricata da tests/e2e.mjs accanto a vcc-compact con --plugin-dir.
// Scrive in $VCC_E2E_DUMPS un file per ogni compattazione (ciò che l'hook riceve e ciò che il resto della
// catena risponde) e, col comando /vcc-dump, la conversazione com'è in quel momento: a righe e nella forma
// che va al modello. Non cambia niente di ciò che passa.

const shape = m => ({
  role: m.role,
  text: m.text,
  toolUses: (m.toolUses ?? []).map(t => ({ tool_use_id: t.tool_use_id, tool: t.tool, input: t.input, text: t.text ?? null })),
  toolResults: (m.toolResults ?? []).map(r => ({ tool_use_id: r.tool_use_id, text: r.text ?? null })),
  hasHandle: m.handle !== undefined,
})

/** @type {import('claude-code').Register} */
export const register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'vcc-dump', description: 'Scrive la conversazione in $VCC_E2E_DUMPS (solo per i test di vcc-compact)' })
    return next(e)
  })

  on('command.run', { command: 'vcc-dump' }, async $ => {
    const dir = await $.env.get('VCC_E2E_DUMPS')
    if (!dir) return { text: 'vcc-observer: VCC_E2E_DUMPS non impostata' }
    const at = Date.now()
    const messages = (await $.session.messages()).map(shape)
    const api = (await $.session.messages({ as: 'api' })).map(m => ({
      role: m.role,
      blocks: typeof m.content === 'string'
        ? [`text:${m.content.slice(0, 80)}`]
        : m.content.map(b => (b.type === 'tool_use' ? `tool_use:${b.id}` : b.type === 'tool_result' ? `tool_result:${b.tool_use_id}` : b.type === 'text' ? `text:${String(b.text).slice(0, 80)}` : b.type)),
    }))
    await $.fs.write(`${dir}/state-${at}.json`, JSON.stringify({ at, kind: 'state', messages, api }, null, 1))
    return { text: 'vcc-observer: dump scritto' }
  })

  on('session.compact', async ($, e, next) => {
    const at = Date.now()
    const r = await next(e)
    const dir = await $.env.get('VCC_E2E_DUMPS')
    if (dir) {
      const out = r.skip !== undefined ? { skip: r.skip } : { messages: r.messages.map(shape) }
      await $.fs.write(`${dir}/compact-${at}.json`, JSON.stringify({ at, kind: 'compact', trigger: e.trigger, agentId: e.agentId ?? null, instructions: e.instructions ?? null, in: e.messages.map(shape), out }, null, 1))
    }
    return r
  })
}
