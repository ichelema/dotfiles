// Risolve gli argomenti di /4_review-fix-loop: round, le due review e il lastcheck.
//
// Uso: bun review-loop-models.mjs <issue-id...> [round=N] [model=<reviewer>[,<verify>]]
//        [model2=<reviewer>[,<verify>]] [lastcheck=<modello>]
//
// Su stdout un JSON {issues, rounds, opus, gpt, lastcheck[, warnings]}: `opus` e `gpt` sono le due
// review, ognuna con reviewer e verify; `lastcheck` è il reviewer del round di verifica. Ogni
// modello è {model, thinking, label}, come in review-models.mjs, che ne risolve i nomi.

import { ArgError, piModels, resolveSpec } from './review-models.mjs'

const USAGE = 'uso: /4_review-fix-loop <issue-id...> [round=N] [model=<reviewer>[,<verify>]] '
  + '[model2=<reviewer>[,<verify>]] [lastcheck=<modello>]'
const MAX_ROUNDS = 5

// I modelli di sempre, quando gli argomenti non li indicano.
export const DEFAULTS = {
  rounds: 3,
  opus: ['fable-xhigh', 'deepseek-flash-high'],
  gpt: ['sol-high', 'sonnet-high'],
  lastcheck: 'sol-high',
}

function rounds(value) {
  const n = Number(value)
  if (!/^\d+$/.test(value) || n < 1 || n > MAX_ROUNDS) throw new ArgError(`round=${value}: serve un numero da 1 a ${MAX_ROUNDS}`)
  return n
}

// model=fable-max,deepseek-flash → [reviewer, verify]; senza verify resta quello predefinito della review.
function pair(key, value, [, defaultVerify]) {
  const specs = value.split(',')
  if (specs.length > 2 || specs.some(spec => !spec)) throw new ArgError(`${key}=${value}: serve <reviewer> oppure <reviewer>,<verify>`)
  return [specs[0], specs[1] ?? defaultVerify]
}

export function parseLoopArgs(argv, defaults = DEFAULTS) {
  const issues = []
  const given = {}
  for (const token of argv.flatMap(arg => arg.split(/\s+/)).filter(Boolean)) {
    const option = /^(round|model|model2|lastcheck)=(.*)$/.exec(token.toLowerCase())
    if (option) {
      const [, key, value] = option
      if (key in given) throw new ArgError(`${key}= indicato due volte`)
      if (!value) throw new ArgError(`${key}= senza valore`)
      given[key] = value
    } else if (/^[a-z][a-z0-9]*-\d+$/i.test(token)) {
      issues.push(token)
    } else {
      throw new ArgError(`argomento non riconosciuto: "${token}"`)
    }
  }
  if (!issues.length) throw new ArgError("manca l'ID della issue (es. ICH-72)")
  return {
    issues,
    rounds: given.round ? rounds(given.round) : defaults.rounds,
    opus: given.model ? pair('model', given.model, defaults.opus) : defaults.opus,
    gpt: given.model2 ? pair('model2', given.model2, defaults.gpt) : defaults.gpt,
    lastcheck: given.lastcheck ?? defaults.lastcheck,
  }
}

function review(name, [reviewerSpec, verifySpec], models) {
  const reviewer = resolveSpec(reviewerSpec, models)
  const verify = resolveSpec(verifySpec, models)
  if (reviewer.id === verify.id) {
    throw new ArgError(`review ${name}: reviewer (${reviewer.agent.label}) e verify (${verify.agent.label}) `
      + 'sono lo stesso modello: il verify serve a un secondo parere')
  }
  return { reviewer, verify }
}

// `models`: i modelli disponibili in pi; null se l'elenco non si è potuto leggere.
export function resolveLoop({ issues, rounds, opus, gpt, lastcheck }, models) {
  const first = review('opus (model=)', opus, models)
  const second = review('gpt (model2=)', gpt, models)
  if (first.reviewer.id === second.reviewer.id) {
    throw new ArgError(`model= e model2= hanno lo stesso reviewer (${first.reviewer.agent.label}, `
      + `${second.reviewer.agent.label}): le due review servono a due pareri da modelli diversi`)
  }
  const last = resolveSpec(lastcheck, models)
  const warnings = [...new Set([first.reviewer, first.verify, second.reviewer, second.verify, last].flatMap(r => r.warnings))]
  return {
    issues,
    rounds,
    opus: { reviewer: first.reviewer.agent, verify: first.verify.agent },
    gpt: { reviewer: second.reviewer.agent, verify: second.verify.agent },
    lastcheck: last.agent,
    ...(warnings.length ? { warnings } : {}),
  }
}

if (import.meta.main) {
  try {
    console.log(JSON.stringify(resolveLoop(parseLoopArgs(process.argv.slice(2)), piModels())))
  } catch (error) {
    if (!(error instanceof ArgError)) throw error
    console.error(`review-loop-models: ${error.message}\n${USAGE}`)
    process.exit(1)
  }
}
