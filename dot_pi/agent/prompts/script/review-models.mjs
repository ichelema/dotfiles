// Risolve gli argomenti di /3_independent-review nel reviewer e nel verify da lanciare.
//
// Uso: bun review-models.mjs <issue-id...> model=<modello> verify=<modello> [since=<sha>]
//
// Su stdout un JSON {issues, reviewer, verify[, since][, warnings]}; un errore va su stderr, con
// l'uso, ed esce con 1. `reviewer` e `verify` sono {model, thinking, label}: `model` è il
// `provider/id` da passare al tool Agent, `thinking` il suo livello. Un modello si scrive
// <nome>[-<thinking>]; il nome si risolve sull'elenco di `pi --list-models`, cioè sui modelli che
// pi ha davvero disponibili su questa macchina. review-loop-models.mjs riusa resolveSpec e
// piModels per /4_review-fix-loop.

const USAGE = 'uso: /3_independent-review <issue-id...> model=<modello> verify=<modello> [since=<sha>]'
// since=: lo SHA recensito dalla review precedente; la review mirata legge solo <sha>..HEAD.
const SHA = /^[0-9a-f]{7,40}$/
const LEVELS = ['low', 'medium', 'high', 'xhigh', 'max']
// Lo stesso modello può stare sotto più provider: vince quello che viene prima in questa lista.
const PROVIDERS = ['anthropic', 'openai-codex', 'deepseek', 'google', 'openai', 'openrouter']

export class ArgError extends Error {}

export function parseArgs(argv) {
  const issues = []
  const specs = {}
  for (const token of argv.flatMap(arg => arg.split(/\s+/)).filter(Boolean)) {
    const option = /^(model|verify|since)=(.*)$/.exec(token.toLowerCase())
    if (option) {
      const [, key, spec] = option
      if (key in specs) throw new ArgError(`${key}= indicato due volte`)
      if (key === 'since' && !SHA.test(spec)) {
        throw new ArgError(`since= vuole lo SHA recensito, da 7 a 40 cifre esadecimali: "${spec}"`)
      }
      if (!spec) throw new ArgError(`${key}= senza modello`)
      specs[key] = spec
    } else if (/^[a-z][a-z0-9]*-\d+$/i.test(token)) {
      issues.push(token)
    } else {
      throw new ArgError(`argomento non riconosciuto: "${token}"`)
    }
  }
  if (!issues.length) throw new ArgError("manca l'ID della issue (es. ICH-72)")
  if (!specs.model) throw new ArgError('manca model=<modello>, il modello del reviewer')
  if (!specs.verify) throw new ArgError('manca verify=<modello>, il modello del verify')
  return { issues, model: specs.model, verify: specs.verify, ...(specs.since ? { since: specs.since } : {}) }
}

const fullName = m => `${m.provider}/${m.id}`
const parts = text => text.toLowerCase().split(/[-._/~:]+/).filter(Boolean)
// gpt-6.2-sol → versione [6, 2], nome gpt-sol.
const version = id => parts(id).filter(part => /^\d+$/.test(part)).map(Number)
const words = id => parts(id).filter(part => !/^\d+$/.test(part))

function compare(a, b) {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if ((a[i] ?? -1) !== (b[i] ?? -1)) return (a[i] ?? -1) - (b[i] ?? -1)
  }
  return 0
}

function rank(provider) {
  const index = PROVIDERS.indexOf(provider)
  return index === -1 ? PROVIDERS.length : index
}

// `models`: i modelli disponibili in pi come {provider, id}; null se l'elenco non si è potuto leggere.
function resolveModel(name, models) {
  if (!models) {
    // Senza elenco un provider/id completo passa senza controllo: lo verifica pi al lancio.
    const slash = name.indexOf('/')
    if (slash > 0) return { model: { provider: name.slice(0, slash), id: name.slice(slash + 1) }, unverified: true }
    throw new ArgError(`elenco dei modelli di pi non disponibile ("pi --list-models" non risponde): "${name}" `
      + 'non si può risolvere. Scrivi il modello come provider/id (es. anthropic/claude-opus-5-5)')
  }
  const exact = models.find(m => fullName(m).toLowerCase() === name)
  if (exact) return { model: exact }

  const wanted = parts(name)
  if (!wanted.length) throw new ArgError(`"${name}": manca il nome del modello`)
  const matches = models.filter((m) => {
    const id = m.id.toLowerCase().replace(/[-._]/g, '')
    return wanted.every(part => id.includes(part))
  })
  if (!matches.length) {
    throw new ArgError(`nessun modello disponibile in pi corrisponde a "${name}". `
      + 'Elenca quelli disponibili con: pi --list-models')
  }
  const best = Math.min(...matches.map(m => rank(m.provider)))
  let pool = matches.filter(m => rank(m.provider) === best)
  if (best === PROVIDERS.length) {
    const first = pool.map(m => m.provider).sort()[0]
    pool = pool.filter(m => m.provider === first)
  }

  const byName = new Map()
  for (const m of pool) {
    const key = words(m.id).join('-')
    byName.set(key, [...(byName.get(key) ?? []), m])
  }
  let chosen = [...byName.keys()]
  if (chosen.length > 1) {
    // gpt-astra contro gpt-astra-healthcare: vince il nome le cui parole stanno in tutti gli altri.
    const size = key => key.split('-').length
    const shortest = [...chosen].sort((a, b) => size(a) - size(b))[0]
    const inAll = chosen.every(key => shortest.split('-').every(word => key.split('-').includes(word)))
    const alone = chosen.filter(key => size(key) === size(shortest)).length === 1
    if (!inAll || !alone) throw new ArgError(`"${name}" è ambiguo tra ${chosen.join(', ')} (provider ${pool[0].provider})`)
    chosen = [shortest]
  }
  // Lo stesso modello in più versioni (gpt-6.1-sol, gpt-6.2-sol): vince la più recente.
  return { model: byName.get(chosen[0]).sort((a, b) => compare(version(b.id), version(a.id)))[0] }
}

// `agent` è come lanciarlo: model e thinking per il tool Agent, e label, il nome breve. `id` è il
// modello senza provider né thinking: due spec con lo stesso id sono lo stesso modello.
export function resolveSpec(spec, models) {
  let name = spec
  let thinking = 'high'
  // Un provider/id che finisce come un livello (…-high) resta un nome, non nome più livello.
  if (!models?.some(m => fullName(m).toLowerCase() === spec)) {
    const cut = spec.lastIndexOf('-')
    if (cut !== -1 && LEVELS.includes(spec.slice(cut + 1))) {
      name = spec.slice(0, cut)
      thinking = spec.slice(cut + 1)
    }
  }
  if (!name) throw new ArgError(`"${spec}": manca il nome del modello`)
  const { model, unverified } = resolveModel(name, models)
  // claude-opus-5-5 e anthropic/claude-opus-5.5 (lo stesso modello via un altro provider) → opus.
  const claude = /(?:^|\/)claude-(fable|opus|sonnet|haiku)(?:-|$)/.exec(model.id.toLowerCase())
  const label = `${claude ? claude[1] : model.id}-${thinking}`.replace(/[^a-z0-9.]+/gi, '-').replace(/^-|-$/g, '')
  return {
    agent: { model: fullName(model), thinking, label },
    id: model.id.toLowerCase(),
    warnings: unverified ? [`elenco dei modelli di pi non disponibile: ${fullName(model)} non verificato`] : [],
  }
}

export function resolve({ issues, model, verify, since }, models) {
  const reviewer = resolveSpec(model, models)
  const verifier = resolveSpec(verify, models)
  if (reviewer.id === verifier.id) {
    throw new ArgError(`reviewer (${reviewer.agent.label}) e verify (${verifier.agent.label}) sono lo stesso modello: `
      + 'il verify serve a un secondo parere, sceglilo con verify=<modello>')
  }
  const warnings = [...reviewer.warnings, ...verifier.warnings]
  return {
    issues,
    reviewer: reviewer.agent,
    verify: verifier.agent,
    ...(since ? { since } : {}),
    ...(warnings.length ? { warnings } : {}),
  }
}

// La tabella di `pi --list-models`: una riga di intestazione, poi provider e id nelle prime due colonne.
export function parseModelList(text) {
  const seen = new Set()
  const models = []
  for (const line of text.split('\n')) {
    const [provider, id] = line.trim().split(/\s+/)
    if (!provider || !id || provider === 'provider' || seen.has(`${provider}/${id}`)) continue
    seen.add(`${provider}/${id}`)
    models.push({ provider, id })
  }
  return models
}

export function piModels() {
  try {
    const run = Bun.spawnSync(['pi', '--list-models'], { stdout: 'pipe', stderr: 'ignore', timeout: 20000 })
    if (run.exitCode !== 0) return null
    const models = parseModelList(run.stdout.toString())
    return models.length ? models : null
  } catch {
    return null
  }
}

if (import.meta.main) {
  try {
    console.log(JSON.stringify(resolve(parseArgs(process.argv.slice(2)), piModels())))
  } catch (error) {
    if (!(error instanceof ArgError)) throw error
    console.error(`review-models: ${error.message}\n${USAGE}`)
    process.exit(1)
  }
}
