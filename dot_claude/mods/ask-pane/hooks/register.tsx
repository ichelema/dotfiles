import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

import type { Ask, Question } from '../types'

const PANE = 'ask-pane'
// Stretto, così la chat accanto tiene la larghezza per tabelle e report.
const COLUMNS = 40
const ask = atom({ plugin: 'ask-pane', key: 'ask' } as const, null, {
  shape: 'ask-1',
})

type Answers = Record<string, string>

const isChoice = (q: Question) =>
  (q.kind ?? 'choice') === 'choice' &&
  Array.isArray(q.options) &&
  q.options.length > 0

const answersOf = (a: Ask): Answers | undefined => {
  const out: Answers = {}
  for (const [i, q] of a.questions.entries()) {
    const picked = a.picks[i] ?? []
    if (picked.length === 0) return undefined
    out[q.question] = picked.join(', ')
  }

  return out
}

const isAnswers = (v: unknown): v is Answers =>
  typeof v === 'object' &&
  v !== null &&
  !Array.isArray(v) &&
  Object.values(v).every(x => typeof x === 'string')

// Una sola domanda a scelta singola: il clic risponde subito, senza «Invia».
const answersOnClick = (a: Ask) =>
  a.questions.length === 1 && !a.questions[0]?.multiSelect

let isAsking = false

export const register: Register = on => {
  on('tool.call', { tool: 'AskUserQuestion' }, async ($, e, next) => {
    const questions = e.questions as Question[]
    if (isAsking || !questions?.length || !questions.every(isChoice)) {
      return next(e)
    }

    isAsking = true
    try {
      await update($, ask, () => ({ questions, picks: questions.map(() => []) }))
      const opened = await $.ui.open({
        id: PANE,
        title: questions[0]?.header || 'Domanda',
        wait: true,
        focus: true,
        columns: COLUMNS,
      })
      if (!opened.isPlaced) {
        // Terminale troppo stretto o nessuna superficie: il pane resterebbe
        // aperto e non disegnato, quindi lo chiudo e torno al dialog.
        await $.ui.close({ id: PANE })
        return next(e)
      }
      if (!isAnswers(opened.value)) return next(e)

      return { result: { questions, answers: opened.value } }
    } finally {
      isAsking = false
      await update($, ask, () => null)
    }
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button, Input } = $.ui.resolve(e)
    const current = await read($, ask)
    if (!current) return <Text dimColor>Nessuna domanda in attesa.</Text>

    const submit = async (a: Ask) => {
      const answers = answersOf(a)
      if (answers) await $.ui.close({ id: PANE, value: answers })
    }

    const choose = async (qi: number, label: string, isTyped: boolean) => {
      let changed: Ask | null = null
      await update($, ask, a => {
        if (!a) return a
        const multi = a.questions[qi]?.multiSelect ?? false
        const picks = a.picks.map((p, i) => {
          if (i !== qi) return p
          if (!multi) return [label]
          if (isTyped) return p.includes(label) ? p : [...p, label]
          return p.includes(label) ? p.filter(x => x !== label) : [...p, label]
        })
        // Scelta singola: passa al tab dopo, come il dialog standard.
        const tab =
          !multi && qi < a.questions.length - 1 ? qi + 1 : (a.tab ?? 0)
        changed = { ...a, picks, tab }
        return changed
      })
      if (changed && answersOnClick(changed)) await submit(changed)
    }

    const showTab = (tab: number) =>
      update($, ask, a => (a ? { ...a, tab } : a))

    const isComplete = answersOf(current) !== undefined
    const last = current.questions.length - 1
    const tab = Math.min(Math.max(current.tab ?? 0, 0), last)
    const visible = current.questions
      .map((q, qi) => ({ q, qi }))
      .filter(({ qi }) => qi === tab)

    return (
      <Box flexDirection="column" gap={1}>
        {last > 0 && (
          <Box flexDirection="row" flexWrap="wrap" gap={1}>
            {current.questions.map((q, qi) => (
              <Button
                key={`tab-${qi}`}
                variant={qi === tab ? 'primary' : 'secondary'}
                dimColor={qi === tab ? undefined : true}
                onPress={() => showTab(qi)}
              >
                {`${current.picks[qi]?.length ? '✓ ' : ''}${q.header || qi + 1}`}
              </Button>
            ))}
          </Box>
        )}
        {visible.map(({ q, qi }) => (
          <Box flexDirection="column">
            <Text bold color="permission">
              {q.header}
            </Text>
            <Text>{q.question}</Text>
            {q.options.map((o, oi) => {
              const isPicked = current.picks[qi]?.includes(o.label) ?? false
              const mark = q.multiSelect
                ? isPicked
                  ? '[x] '
                  : '[ ] '
                : isPicked
                  ? '● '
                  : ''

              return (
                <Box flexDirection="column">
                  <Button
                    key={`q${qi}-o${oi}`}
                    hotkey={String(oi + 1)}
                    plain
                    autoFocus={oi === 0 ? true : undefined}
                    onPress={() => choose(qi, o.label, false)}
                  >
                    {`${mark}${o.label}`}
                  </Button>
                  {o.description && (
                    <Box paddingLeft={2}>
                      <Text dimColor>{o.description}</Text>
                    </Box>
                  )}
                </Box>
              )
            })}
            <Input
              key={`q${qi}-other`}
              placeholder="Altro: scrivi e premi Invio"
              submitLabel="rispondi"
              onSubmit={text => {
                const typed = text.trim()
                if (typed) return choose(qi, typed, true)
              }}
            />
          </Box>
        ))}
        <Box flexDirection="row" gap={2}>
          {!answersOnClick(current) && (
            <Button
              key="submit"
              variant="primary"
              dimColor={!isComplete}
              onPress={() => submit(current)}
            >
              Invia
            </Button>
          )}
          <Button
            key="dialog"
            dimColor
            onPress={() => $.ui.close({ id: PANE })}
          >
            Usa il dialog
          </Button>
        </Box>
      </Box>
    )
  })
}
