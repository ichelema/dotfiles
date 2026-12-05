#!/usr/bin/env bun
// Prove di vcc-compact in sessioni reali di Claude Code (haiku), con le mod dell'utente escluse.
//
// I casi headless (`claude -p`) aprono ogni volta una copia della conversazione di prova, mandano
// `/compact …` e leggono con --resume com'è rimasta la conversazione: è il percorso che il motore
// sbagliava quando la coda tornava coi suoi handle (vedi `rebuild` in hooks/cut.ts). Accanto a vcc-compact
// è caricata tests/observer, che scrive su file le compattazioni e, con /vcc-dump, la conversazione.
// Il caso «comando» gira in una sessione interattiva dentro tmux: `/vcc-compact` fa partire `/compact`
// con `$.command.run`, che in una sessione headless non c'è.
//
// Uso: bun tests/e2e.mjs [caso…]   (senza casi: tutti)
//      VCC_E2E_LIVE=1 bun tests/e2e.mjs [caso…]   con le mod dell'utente caricate, per vederle insieme
//   manuale   /compact keep:1: riassunto della testa + terzo turno intero, una volta sola; poi un tool nuovo
//             e una seconda compattazione: l'archivio porta i turni tolti, coi numeri che continuano, e il
//             riassunto della mod li elenca nelle sue sezioni, fuse con quelle di prima
//   handoff   un turno e poi /compact keep:1 nello stesso processo: il racconto del riassunto lo scrive una
//             copia della sessione, lungo la scaletta (negli altri casi headless la sessione è appena
//             ripresa, la copia non c'è e riassume il motore)
//   tutto     /compact keep:0: resta solo il riassunto
//   niente    /compact su una conversazione che sta tutta nella coda: rifiutata col motivo, niente cambia
//   forget    con la mod forget caricata: /compact turn-forget 2 toglie il turno 2, poi vcc-compact compatta
//   auto      finestra di compattazione stretta e dieci file da leggere: il motore compatta da solo a metà
//             turno, la coda resta (al più un terzo), e il turno arriva in fondo con le dieci parole
//   grande    lo stesso con quattro file grandi: una lettura da sola supera un terzo, quindi esce tutto e
//             riassume il motore, senza compattazioni a catena
//   istruzioni  un comando slash apre un lavoro lungo e il motore compatta a metà turno: il comando resta
//             davanti alla coda con le sue istruzioni, e il turno arriva in fondo senza che il modello le rilegga
//   recall    un file di 1200 righe letto, cambiato e compattato: il modello ne ritrova una riga con vcc_recall
//             senza che il prompt nomini il tool, e un testo più lungo di una risposta arriva a pagine
//   recall-vivo  la prima compattazione di una sessione registra vcc_recall, che risponde nello stesso processo
//   skill     una skill invocata e poi la compattazione: le sue istruzioni non finiscono tra i messaggi della
//             persona, e quando il comando resta in coda tornano con lui: il modello le ha ancora davanti
//   regole    un file di regole letto e poi uscito dal contesto: la copia della sessione lo nomina, la mod ne
//             rimette il testo nel riassunto, e il modello segue ancora una regola che sta solo lì; alla
//             compattazione dopo il file resta, col testo che ha in quel momento
//   comando   /vcc-compact keep:1 scritto nella sessione interattiva
// Serve: claude, bun; per «comando» anche tmux. Lavora in <config>/tmp/vcc-compact-e2e: la conversazione
// di prova (creata con haiku alla prima esecuzione), i dump, un log. Fuori da lì: ogni caso lascia una
// sessione in <config>/projects, e «comando» rende fidata la cartella della conversazione di prova. Gli
// archivi che la mod scrive per queste sessioni (<config>/vcc-compact/<sessione>) vanno via a prova riuscita.
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

const MOD = resolve(import.meta.dir, '..')
const OBSERVER = join(import.meta.dir, 'observer')
const CONFIG = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude')
const FORGET = join(CONFIG, 'mods', 'forget')
const WORK = join(CONFIG, 'tmp', 'vcc-compact-e2e')
const FIX_DIR = join(WORK, 'fixture')
const NOMODS = join(WORK, 'nomods')
const DUMPS = join(WORK, 'dumps')
const ARCHIVE = join(CONFIG, 'vcc-compact')
const LOG = join(WORK, 'e2e.log')
const CLAUDE = Bun.which('claude')
const TMUX = Bun.which('tmux')
const WORDS = ['MELA', 'TRENO', 'CACTUS']
// settings.json imposta CLAUDE_CODE_PLUGIN_DIRS nel suo env e vince sul processo: --settings lo punta a una cartella vuota
const ISOLATE = ['--settings', JSON.stringify({ env: { CLAUDE_CODE_PLUGIN_DIRS: NOMODS } })]
// VCC_E2E_LIVE=1: le mod dell'utente restano caricate, per vedere vcc-compact insieme a loro
const LIVE = process.env.VCC_E2E_LIVE === '1'
const USER_MODS = join(CONFIG, 'mods')
const BASE = ['--model', 'haiku', '--strict-mcp-config', ...(LIVE ? [] : ISOLATE)]

for (const d of [FIX_DIR, NOMODS, DUMPS]) mkdirSync(d, { recursive: true })
writeFileSync(LOG, '')
const t0 = Date.now()
const at = () => `${((Date.now() - t0) / 1000).toFixed(1)}s`
const log = s => {
  console.log(`${at()} ${s}`)
  appendFileSync(LOG, `${at()} ${s}\n`)
}

// la sessione di prova non si aggancia a quella che lancia il test, non scrive in Hindsight, non manda avvisi;
// CLAUDE_CODE_NO_FLICKER: schermo intero sempre e nessun conteggio degli avvii falliti quando tmux la chiude
const env = { ...process.env, HS_CFG_RETAIN_ENABLED: 'false', HS_CFG_RECALL_ENABLED: 'false', HS_CFG_FAILCHECK_ENABLED: 'false',
  HS_CFG_MENTAL_MODELS_INJECT_ON_START: 'false', DISABLE_AUTOUPDATER: '1', CLAUDE_CODE_NO_FLICKER: '1', INVOCATION_ID: 'vcc-compact-e2e', VCC_E2E_DUMPS: DUMPS }
for (const k of ['CLAUDECODE', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_CODE_CHILD_SESSION', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_MESSAGING_SOCKET',
  'CLAUDE_CODE_MESSAGING_TOKEN', 'CLAUDE_CODE_SESSION_ATTENDED', 'CLAUDE_PID', 'CLAUDE_ENV_FILE', 'CLAUDE_CODE_EXECPATH', 'CLAUDE_CODE_SSE_PORT']) delete env[k]

const results = []
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok })
  log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`)
}
const one = s => String(s ?? '').replace(/\s+/g, ' ').trim()
async function until(probe, ms, label, every = 500) {
  for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(every)) {
    const v = probe()
    if (v) return v
  }
  throw new Error(`${label}: niente dopo ${ms / 1000} s`)
}
// dal vivo una mod che sta già tra quelle dell'utente è caricata da lì: nominarla ancora la caricherebbe due volte.
// Solo le figlie dirette di quella cartella: l'osservatore sta dentro vcc-compact, e da solo non si carica
// VCC_E2E_BEFORE / VCC_E2E_AFTER: altre mod (cartelle separate da virgola) caricate prima o dopo quelle del caso
const extra = name => (process.env[name] ?? '').split(',').filter(Boolean)
const plugins = mods => [...extra('VCC_E2E_BEFORE'), ...mods.filter(m => !(LIVE && dirname(m) === USER_MODS)), ...extra('VCC_E2E_AFTER')].flatMap(m => ['--plugin-dir', m])
/** Le sessioni aperte da questo giro: i loro archivi vanno via a prova riuscita. */
const created = []

/** L'archivio di una sessione: i segmenti in ordine, le voci di tutti, la misura di ognuno. Accanto può esserci `last-opened`. */
function archived(id) {
  const dir = join(ARCHIVE, id)
  const files = existsSync(dir) ? readdirSync(dir).filter(f => /^\d{8}-\d{8}\.jsonl$/.test(f)).sort() : []
  return {
    files,
    entries: files.flatMap(f => readFileSync(join(dir, f), 'utf8').trimEnd().split('\n').map(l => JSON.parse(l))),
    sizes: files.map(f => statSync(join(dir, f)).size),
  }
}
const said = (entries, word) => entries.some(e => JSON.stringify(e).includes(word))
const inOrder = entries => entries.every((e, i) => e.n === i + 1)

/** Un turno headless. `first` apre la sessione `id` (da zero, o come copia di `fork`); poi --resume. */
function claude(prompt, { id, first = false, fork }, mods, allowed = 'Bash(echo:*)') {
  const session = first ? (fork ? ['--resume', fork, '--fork-session', '--session-id', id] : ['--session-id', id]) : ['--resume', id]
  const started = Date.now()
  const r = Bun.spawnSync([CLAUDE, '-p', prompt, ...BASE, ...session, ...plugins(mods), '--allowedTools', allowed],
    { cwd: FIX_DIR, env, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', timeout: 180_000 })
  const out = String(r.stdout ?? '').trim()
  // l'avviso sulla scadenza dell'accesso non riguarda la prova
  const err = String(r.stderr ?? '').split('\n').filter(l => l.trim() && !/sign-in ends/.test(l)).join(' ')
  if (first) {
    created.push(id)
    log(`  sessione ${id}`)
  }
  log(`  claude -p ${JSON.stringify(prompt.slice(0, 60))} exit=${r.exitCode} out=${JSON.stringify(one(out).slice(0, 200))}${err ? ` err=${JSON.stringify(one(err).slice(0, 300))}` : ''}`)
  return { code: r.exitCode, out, started }
}

/**
 * Più messaggi nello stesso processo (stream-json), su una copia di `fork`. La copia della sessione che
 * scrive il passaggio di consegne esiste solo dopo un turno nello stesso processo: dopo un --resume no.
 */
function stream(prompts, { id, fork }, mods) {
  const input = `${prompts.map(t => JSON.stringify({ type: 'user', message: { role: 'user', content: t } })).join('\n')}\n`
  const started = Date.now()
  const r = Bun.spawnSync([CLAUDE, '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', ...BASE,
    '--resume', fork, '--fork-session', '--session-id', id, ...plugins(mods), '--allowedTools', 'Bash(echo:*)'],
  { cwd: FIX_DIR, env, stdin: Buffer.from(input), stdout: 'pipe', stderr: 'pipe', timeout: 300_000 })
  const answers = String(r.stdout ?? '').split('\n').flatMap(l => {
    try {
      const event = JSON.parse(l)
      return event.type === 'result' ? [one(event.result)] : []
    } catch {
      return []
    }
  })
  created.push(id)
  log(`  sessione ${id}`)
  log(`  claude -p (stream-json, ${prompts.length} messaggi) exit=${r.exitCode} risultati=${JSON.stringify(answers.map(a => a.slice(0, 80)))}`)
  return { code: r.exitCode, answers, started }
}

/** Il racconto di un riassunto della mod: ciò che segue le sezioni. */
const storyOf = text => text.slice(text.indexOf('\n\n---\n\n') + 7)
/** Chi ha scritto il racconto: il riassunto del motore comincia sempre allo stesso modo. */
const byEngine = text => storyOf(text).includes('This session is being continued from a previous conversation')

/** L'ultimo dump di tipo `kind` (`compact` o `state`) che l'osservatore ha scritto da `since` in poi. */
const last = (kind, since) => readdirSync(DUMPS).filter(f => f.startsWith(`${kind}-`)).sort()
  .map(f => JSON.parse(readFileSync(join(DUMPS, f), 'utf8'))).filter(d => d.at >= since).at(-1)

/** La conversazione com'è dopo un --resume: /vcc-dump in un processo nuovo. */
function state(id, mods) {
  const r = claude('/vcc-dump', { id }, mods)
  const s = last('state', r.started)
  if (!s) throw new Error('/vcc-dump non ha scritto la conversazione')
  log(`  conversazione: ${outline(s.messages)}`)
  return s
}

const projectOf = id => {
  const projects = join(CONFIG, 'projects')
  const dir = readdirSync(projects).find(d => existsSync(join(projects, d, `${id}.jsonl`)))
  return dir && join(projects, dir)
}

/** Le note che una mod ha lasciato al modello nella sessione `id`: nel transcript sono allegati `plugin_note`. */
const notesOf = id => (readFileSync(join(projectOf(id) ?? '', `${id}.jsonl`), 'utf8').match(/"type":"plugin_note"/g) ?? []).length

const RECALL = 'mcp__vcc-compact__vcc_recall'
/** Il tetto di una risposta di vcc_recall in byte (MAX_OUTPUT_BYTES in hooks/recall.ts). */
const MAX_ANSWER = 48 * 1024
/** Le chiamate di vcc_recall nella sessione `id`, dal transcript: gli argomenti, e il risultato come l'ha letto il modello. */
function recalls(id) {
  const blocks = readFileSync(join(projectOf(id) ?? '', `${id}.jsonl`), 'utf8').split('\n').flatMap(l => {
    try {
      const row = JSON.parse(l)
      // le righe senza uuid sono copie che il motore tiene per sé
      return row.uuid && Array.isArray(row.message?.content) ? row.message.content : []
    } catch {
      return []
    }
  })
  const textOf = c => (typeof c === 'string' ? c : (c ?? []).map(b => b.text ?? '').join('\n'))
  return blocks.filter(b => b.type === 'tool_use' && b.name === RECALL).map(u => {
    const r = blocks.find(b => b.type === 'tool_result' && b.tool_use_id === u.id)
    return { input: u.input, text: textOf(r?.content), isError: !r || !!r.is_error }
  })
}
const bytes = s => Buffer.byteLength(s, 'utf8')
const showRecalls = list => list.map(c => `${JSON.stringify(c.input)} → ${c.isError ? 'ERRORE ' : ''}${bytes(c.text)} byte`).join(' | ') || 'nessuna chiamata'

const isSummary = m => m?.role === 'user' && /^(\[vcc-compact\]|This session is being continued from a previous conversation)/.test(m.text.trimStart())
const mentions = (m, w) => `${m.text} ${m.toolUses.map(t => `${JSON.stringify(t.input)} ${t.text ?? ''}`).join(' ')} ${m.toolResults.map(r => r.text ?? '').join(' ')}`.includes(w)
const promptOf = (s, n) => s.messages.findIndex(m => m.role === 'user' && m.text.startsWith(`T${n}:`))
const outline = list => list.map(m => `${m.role[0]}${m.toolUses.length ? `+${m.toolUses.length}tu` : ''}${m.toolResults.length ? `+${m.toolResults.length}tr` : ''}:${JSON.stringify(one(m.text).slice(0, 28))}`).join(' | ')
const toolBlocks = s => s.api.flatMap(m => m.blocks.filter(b => b.startsWith('tool_')))
const hasDupes = s => s.api.some(m => new Set(m.blocks.filter(b => b.startsWith('tool_'))).size !== m.blocks.filter(b => b.startsWith('tool_')).length)
/** Le righe di una sezione `[Titolo]` del riassunto della mod: le sezioni stanno tra la sua prima riga e il primo separatore. */
const section = (text, title) => {
  const from = text.indexOf('\n\n')
  const to = text.indexOf('\n\n---\n\n')
  return (to < from + 2 ? [] : text.slice(from + 2, to).split('\n\n')).find(s => s.startsWith(`[${title}]\n`))?.split('\n').slice(1) ?? []
}
const times = (lines, word) => lines.filter(l => l.includes(word)).length
/** La riga della trascrizione di una chiamata `echo <word>`. Anche il prompt nomina il comando: conta la riga del tool. */
const echo = word => `* Bash "echo ${word}"`
/** Quella riga porta, coi suoi #N, a messaggi dell'archivio che dicono `word`. */
const points = (lines, entries, word) => {
  const refs = [...(lines.find(l => l.startsWith(echo(word)))?.match(/\(#[\d, #]+\)/)?.[0] ?? '').matchAll(/\d+/g)].map(m => Number(m[0]))
  return refs.length > 0 && refs.every(n => said(entries.filter(e => e.n === n), word))
}

/** La conversazione di prova: tre turni, ciascuno con un echo. Creata una volta, poi solo copiata. */
function fixture() {
  const file = join(WORK, 'fixture.id')
  const valid = id => {
    const p = projectOf(id)
    return !!p && (readFileSync(join(p, `${id}.jsonl`), 'utf8').match(/"type":"tool_result"/g) ?? []).length >= WORDS.length
  }
  const old = existsSync(file) ? readFileSync(file, 'utf8').trim() : ''
  if (old && valid(old)) return old
  const id = crypto.randomUUID()
  log(`creo la conversazione di prova (${WORDS.length} turni con haiku): ${id}`)
  WORDS.forEach((w, i) => claude(`T${i + 1}: esegui con Bash esattamente il comando \`echo ${w}\`, poi rispondi solo: OK ${i + 1}`, { id, first: i === 0 }, []))
  if (!valid(id)) throw new Error(`la conversazione di prova non è completa (${id})`)
  writeFileSync(file, id)
  return id
}

/** Riassunto in testa, poi il terzo turno intero e una volta sola, e dei turni tolti nessun messaggio. */
function checkTail(tag, s) {
  const t3 = promptOf(s, 3)
  const turn = t3 < 0 ? [] : s.messages.slice(t3, t3 + 4)
  check(`${tag}: il primo messaggio è il riassunto`, isSummary(s.messages[0]), JSON.stringify(one(s.messages[0]?.text).slice(0, 60)))
  check(`${tag}: la coda è il terzo turno intero, una volta sola`,
    turn.map(m => m.role).join() === 'user,assistant,user,assistant' && turn[1].toolUses.length === 1 && (turn[2].toolResults[0]?.text ?? '').includes('CACTUS') && turn[3].text.trim() === 'OK 3'
    && s.messages.filter(m => m.text.startsWith('T3:')).length === 1 && toolBlocks(s).length === 2 && !hasDupes(s),
    `blocchi tool al modello: ${toolBlocks(s).length}`)
  check(`${tag}: dei turni tolti resta solo il riassunto`, s.messages.every((m, i) => i === 0 || (!mentions(m, 'MELA') && !mentions(m, 'TRENO'))) && promptOf(s, 1) < 0 && promptOf(s, 2) < 0)
  // il motore tiene dopo il suo riassunto l'ultima risposta della testa: col suo handle tornerebbe doppia
  const replies = s.messages.filter(m => m.role === 'assistant').map(m => `${m.text}|${m.toolUses.map(t => t.tool_use_id).join()}`)
  check(`${tag}: nessuna risposta del modello è ripetuta`, new Set(replies).size === replies.length, replies.map(r => JSON.stringify(r.slice(0, 20))).join(' '))
}

/**
 * Lo stesso sulla forma che va al modello. Nella sessione che ha compattato `$.session.messages()` porta
 * ancora le righe a schermo sopra il confine: lì conta questa forma.
 */
function checkRequest(tag, s) {
  const texts = s.api.flatMap(m => m.blocks.filter(b => b.startsWith('text:')).map(b => b.slice(5)))
  const starts = p => texts.filter(t => t.trimStart().startsWith(p)).length
  check(`${tag}: al modello vanno il riassunto e il terzo turno, non i turni tolti`,
    starts('This session is being continued from a previous conversation') + starts('[vcc-compact]') === 1 && starts('T3:') === 1 && starts('T1:') === 0 && starts('T2:') === 0
    && toolBlocks(s).length === 2 && !hasDupes(s) && starts('OK 3') === 1,
    `blocchi tool: ${toolBlocks(s).length}; OK 3 × ${starts('OK 3')}`)
}

const SECRETS = ['GIRASOLE', 'MARTELLO', 'OCEANO', 'VIOLINO', 'LANTERNA', 'BUSSOLA', 'CASTAGNA', 'FALENA', 'GRANITO', 'TAMBURO',
  'ANFORA', 'BINARIO', 'COMETA', 'DIAMANTE', 'ELMETTO', 'FIACCOLA', 'GHIANDA', 'IDRANTE', 'LUCERNA', 'MULINO', 'NOCCIOLO', 'OMBRELLO', 'PERGAMENA', 'QUADRANTE']

/**
 * Un solo prompt fa leggere `count` file da `lines` righe con la finestra di compattazione stretta
 * (CLAUDE_CODE_AUTO_COMPACT_WINDOW, default 80000): il motore compatta da solo a metà turno, una o più
 * volte. La prima riga di ogni file porta una parola, e la risposta deve dirle tutte in ordine: quelle
 * lette prima di una compattazione le sa solo dal riassunto. Risponde con ciò che è successo.
 *
 * Con `skill` il lavoro non lo chiede un prompt ma un comando slash: una skill `prova-<tag>` il cui testo è
 * `skill(compito)`, invocata come `/prova-<tag>`.
 */
function reading(tag, count, lines, skill) {
  const dir = join(FIX_DIR, tag)
  const words = SECRETS.slice(0, count)
  const names = words.map((_, i) => String.fromCharCode(97 + i))
  mkdirSync(dir, { recursive: true })
  names.forEach((name, i) => {
    const filler = Array.from({ length: lines }, (_, n) => `riga ${String(n).padStart(4, '0')} del file ${name}: testo di riempimento`).join('\n')
    writeFileSync(join(dir, `${name}.txt`), `PAROLA SEGRETA: ${words[i]}\n${filler}\n`)
  })
  const id = crypto.randomUUID()
  created.push(id)
  const mods = [OBSERVER, MOD]
  const started = Date.now()
  const task = `Leggi con lo strumento Read, uno alla volta e in quest'ordine, i file ${names.map(n => `${tag}/${n}.txt`).join(', ')}, ciascuno per intero. La prima riga di ogni file contiene una parola segreta. Alla fine rispondi solo con le ${count} parole segrete in ordine, separate da virgole.`
  if (skill) {
    mkdirSync(join(FIX_DIR, '.claude', 'skills', `prova-${tag}`), { recursive: true })
    writeFileSync(join(FIX_DIR, '.claude', 'skills', `prova-${tag}`, 'SKILL.md'), `---\nname: prova-${tag}\ndescription: Skill di prova di vcc-compact\n---\n\n${skill(task)}\n`)
  }
  const prompt = skill ? `/prova-${tag}` : task
  const r = Bun.spawnSync([CLAUDE, '-p', prompt, ...BASE, '--session-id', id, ...plugins(mods), '--allowedTools', 'Read'],
    { cwd: FIX_DIR, env: { ...env, CLAUDE_CODE_AUTO_COMPACT_WINDOW: process.env.VCC_E2E_WINDOW ?? '80000' }, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', timeout: 600_000 })
  const out = one(r.stdout)
  log(`  sessione ${id}`)
  log(`  exit=${r.exitCode} out=${JSON.stringify(out.slice(0, 200))}`)
  const dumps = readdirSync(DUMPS).filter(f => f.startsWith('compact-')).sort().map(f => JSON.parse(readFileSync(join(DUMPS, f), 'utf8'))).filter(d => d.at >= started)
  for (const d of dumps) {
    const kept = d.out.messages ?? []
    log(`  compattazione ${d.trigger}: entrano ${d.in.length} messaggi, escono ${d.out.messages?.length ?? `skip: ${d.out.skip}`}; ultimo: ${JSON.stringify(outline(kept.slice(-1)))}; racconto ${byEngine(kept[0]?.text ?? '') ? 'del motore' : 'della copia della sessione'}`)
  }
  // i blocchi che il modello scrive, in ordine, con «|» a ogni confine: dice se dopo una compattazione pensa ancora
  // tra parentesi le copie che il motore riscrive dopo il confine (stesso id di un messaggio di prima)
  const file = join(projectOf(id) ?? '', `${id}.jsonl`)
  const born = new Map()
  let segment = 0
  const blocks = !existsSync(file) ? [] : readFileSync(file, 'utf8').split('\n').flatMap(l => {
    try {
      const row = JSON.parse(l)
      if (row.subtype === 'compact_boundary') return [`|${++segment}`]
      if (row.type !== 'assistant' || row.isSidechain) return []
      const mid = row.message?.id
      if (!born.has(mid)) born.set(mid, segment)
      const copy = born.get(mid) < segment
      return (row.message?.content ?? []).map(b => (copy ? `(${b.type})` : b.type))
    } catch {
      return []
    }
  })
  log(`  blocchi del modello: ${blocks.join(' ')}`)
  // il riassunto nomina vcc_recall: qui si vede se il modello, ripreso a metà turno, va a rileggere l'archivio
  log(`  vcc_recall nel turno: ${showRecalls(recalls(id))}`)
  const at = words.map(w => out.indexOf(w))
  return {
    id, mods, out, tag, count,
    dumps: dumps.filter(d => d.trigger === 'auto' && d.out.messages),
    /** Il turno è arrivato in fondo con tutte le parole, in ordine. */
    done: r.exitCode === 0 && at.every((p, i) => p >= 0 && (i === 0 || p > at[i - 1])),
  }
}

const CASES = {
  manuale(F) {
    const mods = [OBSERVER, MOD]
    const id = crypto.randomUUID()
    // tre archivi finti accanto a quello della sessione: uno fermo da 400 giorni, uno recente, uno vecchio con un file non della mod
    const fake = { vecchio: crypto.randomUUID(), recente: crypto.randomUUID(), misto: crypto.randomUUID() }
    const longAgo = new Date(Date.now() - 400 * 24 * 3600 * 1000)
    for (const [kind, name] of Object.entries(fake)) {
      mkdirSync(join(ARCHIVE, name), { recursive: true })
      for (const file of ['00000001-00000002.jsonl', ...(kind === 'misto' ? ['appunti.txt'] : [])]) {
        writeFileSync(join(ARCHIVE, name, file), '{"n":1,"role":"user","text":"finto"}\n')
        if (kind !== 'recente') utimesSync(join(ARCHIVE, name, file), longAgo, longAgo)
      }
    }
    const r = claude('/compact keep:1', { id, first: true, fork: F }, mods)
    const c = last('compact', r.started)
    check('manuale: quando archivia, la mod toglie un archivio fermo da più giorni di quanti il motore tiene i transcript, e solo quello',
      !existsSync(join(ARCHIVE, fake.vecchio)) && existsSync(join(ARCHIVE, fake.recente, '00000001-00000002.jsonl')) && existsSync(join(ARCHIVE, fake.misto, 'appunti.txt')))
    for (const name of Object.values(fake)) rmSync(join(ARCHIVE, name), { recursive: true, force: true })
    check('manuale: la compattazione passa dalla catena degli hook', c?.trigger === 'manual', c ? `l'osservatore riceve ${c.in.length} messaggi e ne vede uscire ${c.out.messages?.length ?? `skip: ${c.out.skip}`}` : 'nessun dump')
    const s = state(id, mods)
    checkTail('manuale', s)
    checkRequest('manuale', s)
    let a = archived(id)
    const first = a.entries.length
    check('manuale: i turni tolti sono nell\'archivio, numerati da 1', a.files.length === 1 && first > 0 && inOrder(a.entries) && said(a.entries, 'MELA') && said(a.entries, 'TRENO') && !said(a.entries, 'CACTUS'), a.files.join(' ') || 'nessun file')
    const sum = s.messages[0]?.text ?? ''
    let asked = section(sum, 'User Messages')
    let lines = section(sum, 'Transcript')
    log(`  trascrizione: ${lines.join(' | ')}`)
    check('manuale: il riassunto è della mod: i messaggi della persona e la trascrizione dei soli turni tolti, poi il racconto del motore',
      sum.startsWith('[vcc-compact]') && sum.indexOf('This session is being continued') > sum.indexOf('[Transcript]') && times(asked, 'T1:') === 1 && times(asked, 'T2:') === 1 && times(asked, 'T3:') === 0
      && times(lines, echo('MELA')) === 1 && times(lines, echo('TRENO')) === 1 && times(lines, 'CACTUS') === 0,
      `${asked.length} messaggi della persona, ${lines.length} righe di trascrizione`)
    check('manuale: i #N della trascrizione portano ai messaggi archiviati, nella cartella che il riassunto nomina', points(lines, a.entries, 'MELA') && points(lines, a.entries, 'TRENO') && sum.includes(join(ARCHIVE, id)))
    const kept = e => e.role === 'assistant' && e.text.trim() === 'OK 2'
    check('manuale: la risposta che il motore lascia dopo il riassunto resta nella conversazione e non è ancora archiviata', s.messages[1]?.text.trim() === 'OK 2' && !a.entries.some(kept))
    const again = claude('T4: esegui con Bash esattamente il comando `echo LIMONE`, poi rispondi solo: OK 4', { id }, mods)
    check('manuale: dopo la compattazione il modello chiama ancora un tool', again.code === 0 && /OK 4/.test(again.out), one(again.out).slice(0, 80))
    check('manuale: una sessione che si riapre col suo archivio lo segna come ancora in uso', existsSync(join(ARCHIVE, id, 'last-opened')))
    claude('/compact keep:1', { id }, mods)
    a = archived(id)
    check('manuale: la seconda compattazione continua la numerazione in un segmento nuovo',
      a.files.length === 2 && inOrder(a.entries) && a.files[1].startsWith(String(first + 1).padStart(8, '0')) && said(a.entries.slice(first), 'CACTUS') && !said(a.entries, 'LIMONE'),
      a.files.join(' '))
    check('manuale: nell\'archivio non entrano i riassunti e ogni file sta sotto i 4 MiB', !a.entries.some(e => /^(This session is being continued|\[vcc-compact\])/.test(e.text)) && a.sizes.every(s => s < 4 * 1024 * 1024), `byte: ${a.sizes.join(' ')}`)
    const s2 = state(id, mods)
    const sum2 = s2.messages[0]?.text ?? ''
    asked = section(sum2, 'User Messages')
    lines = section(sum2, 'Transcript')
    log(`  trascrizione: ${lines.join(' | ')}`)
    check('manuale: la seconda compattazione fonde le sezioni con quelle di prima, senza doppioni',
      sum2.startsWith('[vcc-compact]') && [1, 2, 3].every(n => times(asked, `T${n}:`) === 1) && times(asked, 'T4:') === 0 && new Set(lines).size === lines.length
      && WORDS.every(w => times(lines, echo(w)) === 1 && points(lines, a.entries, w)) && times(lines, 'LIMONE') === 0,
      `${asked.length} messaggi della persona, ${lines.length} righe di trascrizione`)
    check('manuale: la risposta rimasta dopo il primo riassunto è archiviata una volta sola, quando esce', a.entries.filter(kept).length === 1 && a.entries.findIndex(kept) >= first)
    check('manuale: una compattazione chiesta a turno finito non lascia la nota di ripresa', notesOf(id) === 0)
  },

  /** Un turno e poi /compact nello stesso processo: la copia della sessione c'è, e il racconto lo scrive lei. */
  handoff(F) {
    const mods = [OBSERVER, MOD]
    const id = crypto.randomUUID()
    const r = stream(['T4: esegui con Bash esattamente il comando `echo LIMONE`, poi rispondi solo: OK 4', '/compact keep:1'], { id, fork: F }, mods)
    const c = last('compact', r.started)
    const sum = c?.out.messages?.[0]?.text ?? ''
    log(`  racconto: ${one(storyOf(sum)).slice(0, 400)}`)
    check('handoff: dopo un turno nello stesso processo il racconto lo scrive la copia della sessione, lungo la scaletta',
      c?.trigger === 'manual' && sum.startsWith('[vcc-compact]') && !byEngine(sum) && /GOAL/.test(storyOf(sum)) && /NEXT STEP/.test(storyOf(sum)), `${storyOf(sum).length} caratteri`)
    const asked = section(sum, 'User Messages')
    const lines = section(sum, 'Transcript')
    check('handoff: prima del racconto ci sono le sezioni dei tre turni tolti', [1, 2, 3].every(n => times(asked, `T${n}:`) === 1) && times(asked, 'T4:') === 0 && WORDS.every(w => times(lines, echo(w)) === 1) && times(lines, 'LIMONE') === 0,
      `${asked.length} messaggi della persona, ${lines.length} righe di trascrizione`)
    const a = archived(id)
    check('handoff: i turni tolti sono nell\'archivio, senza la risposta che resta dopo il riassunto', a.files.length === 1 && inOrder(a.entries) && WORDS.every(w => said(a.entries, w) && points(lines, a.entries, w)) && !said(a.entries, 'LIMONE')
      && !a.entries.some(e => e.role === 'assistant' && e.text.trim() === 'OK 3'), a.files.join(' ') || 'nessun file')
    const s = state(id, mods)
    const replies = s.messages.filter(m => m.role === 'assistant').map(m => `${m.text}|${m.toolUses.map(t => t.tool_use_id).join()}`)
    check('handoff: dopo --resume restano il riassunto, l\'ultima risposta di prima e il quarto turno, una volta sola',
      isSummary(s.messages[0]) && s.messages[1]?.text.trim() === 'OK 3' && promptOf(s, 4) === 2 && [1, 2, 3].every(n => promptOf(s, n) < 0)
      && (s.messages[4]?.toolResults[0]?.text ?? '').includes('LIMONE') && toolBlocks(s).length === 2 && !hasDupes(s) && new Set(replies).size === replies.length,
      `blocchi tool al modello: ${toolBlocks(s).length}`)
  },

  tutto(F) {
    const mods = [OBSERVER, MOD]
    const id = crypto.randomUUID()
    claude('/compact keep:0', { id, first: true, fork: F }, mods)
    const s = state(id, mods)
    check('tutto: resta solo il riassunto', isSummary(s.messages[0]) && [1, 2, 3].every(n => promptOf(s, n) < 0) && toolBlocks(s).length === 0, `blocchi tool al modello: ${toolBlocks(s).length}`)
    const asked = section(s.messages[0]?.text ?? '', 'User Messages')
    check('tutto: il riassunto della mod porta i tre turni, e dopo restano al più l\'ultima risposta, una volta sola, e le righe del comando',
      (s.messages[0]?.text ?? '').startsWith('[vcc-compact]') && [1, 2, 3].every(n => times(asked, `T${n}:`) === 1)
      && s.messages.filter(m => m.role === 'assistant').length <= 1 && s.messages.slice(1).every(m => m.role === 'assistant' || m.text.trimStart().startsWith('<')),
      outline(s.messages.slice(1)))
  },

  niente(F) {
    const mods = [OBSERVER, MOD]
    const id = crypto.randomUUID()
    const r = claude('/compact', { id, first: true, fork: F }, mods)
    check('niente: la compattazione è rifiutata col motivo', /niente da compattare/.test(r.out), one(r.out).slice(0, 120))
    const s = state(id, mods)
    check('niente: la conversazione resta intera', !s.messages.some(isSummary) && [1, 2, 3].every(n => promptOf(s, n) >= 0))
  },

  forget(F) {
    const mods = [OBSERVER, MOD, FORGET]
    const id = crypto.randomUUID()
    claude('/compact turn-forget 2', { id, first: true, fork: F }, mods)
    let s = state(id, mods)
    check('forget: /compact turn-forget 2 toglie ancora il turno 2, senza riassunto', promptOf(s, 1) >= 0 && promptOf(s, 2) < 0 && promptOf(s, 3) >= 0 && !s.messages.some(isSummary))
    claude('/compact keep:1', { id }, mods)
    s = state(id, mods)
    check('forget: con forget caricata vcc-compact compatta e tiene l\'ultimo turno', isSummary(s.messages[0]) && promptOf(s, 1) < 0 && promptOf(s, 3) >= 0)
  },

  /**
   * Compattazioni che il motore chiede da solo a metà turno, con letture piccole rispetto alla finestra: la
   * coda resta (al più un terzo della conversazione) e finisce con un risultato tool, il racconto lo scrive
   * la copia della sessione, e la mod lascia la nota di ripresa. Il turno deve arrivare in fondo.
   */
  auto() {
    const r = reading('auto', 10, 400)
    const tailed = r.dumps.filter(d => d.out.messages.at(-1).toolResults.length)
    check('auto: il motore compatta da solo a metà turno e vcc-compact tiene una coda che finisce con un risultato tool', tailed.length > 0 && tailed.length === r.dumps.length, `compattazioni: ${r.dumps.length}, con la coda: ${tailed.length}`)
    check('auto: la coda che resta è al più un terzo dei messaggi tolti e tenuti', tailed.every(d => d.out.messages.length - 1 <= d.in.length / 3 + 1), tailed.map(d => `${d.out.messages.length - 1}/${d.in.length}`).join(' '))
    check(`auto: il turno arriva in fondo con le ${r.count} parole in ordine`, r.done, r.out.slice(0, 160))
    const notes = notesOf(r.id)
    check('auto: a ogni compattazione a metà turno la mod lascia al modello la nota di ripresa', tailed.length > 0 && notes === tailed.length, `note: ${notes}, compattazioni con la coda: ${tailed.length}`)
    // il prezzo dei messaggi tenuti col loro handle: i blocchi doppi al --resume del turno compattato a metà
    const s = state(r.id, r.mods)
    log(`  dopo --resume: blocchi tool al modello ${toolBlocks(s).length}, doppi: ${hasDupes(s) ? 'sì' : 'no'}`)
    const files = section(s.messages.find(isSummary)?.text ?? '', 'Files And Changes')
    check('auto: il riassunto elenca tra i file letti quelli usciti dal contesto', files.some(l => l.startsWith('- Read: ') && l.includes('auto/a.txt')), one(files.join(' | ')).slice(0, 200) || 'nessuna sezione')
  },

  /**
   * Lo stesso con letture grandi: ognuna supera da sola un terzo della conversazione. Tenerla in coda
   * riempirebbe di nuovo il contesto alla lettura dopo, e alla terza compattazione di fila il motore ferma il
   * turno («Autocompact is thrashing»). La mod toglie tutto e racconta il motore, che vede anche l'ultima lettura.
   */
  grande() {
    const r = reading('grande', 4, 1200)
    check('grande: con una lettura più grande di un terzo esce tutto e racconta il motore', r.dumps.length > 0 && r.dumps.every(d => byEngine(d.out.messages[0].text)), `compattazioni: ${r.dumps.length}`)
    check('grande: il turno arriva in fondo con le quattro parole, senza che il motore lo fermi', r.done && !/thrashing/i.test(r.out), r.out.slice(0, 160))
    // il motore tiene da sé l'ultimo passo dopo il suo riassunto: dove la conversazione riprende da un risultato, c'è la nota
    const resumed = r.dumps.filter(d => d.out.messages.at(-1).toolResults.length)
    check('grande: la nota di ripresa c\'è dove il turno riprende da un risultato tool', notesOf(r.id) === resumed.length, `note: ${notesOf(r.id)}, riprese da un risultato: ${resumed.length}`)
    const s = state(r.id, r.mods)
    const files = section(s.messages.find(isSummary)?.text ?? '', 'Files And Changes')
    check('grande: il riassunto è della mod ed elenca i file letti', files.some(l => l.startsWith('- Read: ') && l.includes('grande/a.txt')), one(files.join(' | ')).slice(0, 200) || 'nessuna sezione')
  },

  /**
   * Un comando slash apre un lavoro lungo e il motore compatta a metà turno: il comando esce con la testa, e
   * la mod lo tiene davanti alla coda con le sue istruzioni, lette dalla forma API. Le istruzioni chiedono
   * alla fine un rapporto di quaranta codici: il racconto ne teneva 2, e senza il comando il modello andava a
   * rileggersi il file della skill dal disco.
   *
   * I file sono tanti e corti: il comando prende il suo posto dalla coda, e con passi grossi (i dieci file da
   * 400 righe di «auto») il posto non c'è e il comando non resta, come prima.
   */
  istruzioni() {
    const MARK = 'ISTRUZIONI DELLA SKILL DI PROVA LUNGA'
    const trees = ['KIWI', 'PESCO', 'ULIVO', 'ACERO', 'SALICE', 'PIOPPO', 'TIGLIO', 'FAGGIO', 'ABETE', 'LARICE']
    const steps = Array.from({ length: 40 }, (_, i) => ({ n: String(i + 1).padStart(2, '0'), code: `${trees[(i * 7) % 10]}-${1000 + ((i * 7919) % 9000)}` }))
    const r = reading('istruzioni', 24, 100, task => [
      `${MARK}.`, '', task, '',
      'Dopo le parole, su righe nuove, scrivi il rapporto di chiusura: una riga per ognuno dei quaranta passi qui sotto, nella forma "Pnn=CODICE", in ordine e senza saltarne nessuno.', '',
      ...steps.map(s => `- Passo ${s.n}: verifica numero ${s.n} completata; il suo codice è ${s.code}. In questa verifica si controlla che il file numero ${s.n} dell'elenco di lavoro sia coerente con gli altri, e si annota l'esito nel rapporto.`),
    ].join('\n'))
    check('istruzioni: il motore compatta a metà del turno aperto dal comando', r.dumps.length > 0 && r.dumps.every(d => d.out.messages.at(-1).toolResults.length), `compattazioni: ${r.dumps.length}`)
    check('istruzioni: a ogni compattazione il comando resta, una volta sola e subito dopo il riassunto, con le sue istruzioni',
      r.dumps.length > 0 && r.dumps.every(d => isSummary(d.out.messages[0]) && d.out.messages[1]?.text.startsWith('<command-message>prova-istruzioni') && d.out.messages[1].text.includes(steps.at(-1).code)
        && d.out.messages.filter(m => m.text.includes(MARK)).length === 1),
      r.dumps.map(d => `${d.out.messages[1]?.text.length ?? 0} caratteri`).join(' '))
    const right = steps.filter(s => r.out.includes(`P${s.n}=${s.code}`)).length
    check('istruzioni: il turno arriva in fondo coi quaranta codici del rapporto, che stanno solo nelle istruzioni', right === steps.length && !/thrashing/i.test(r.out), `codici giusti: ${right}/${steps.length}`)
    check(`istruzioni: e con le ${r.count} parole in ordine`, r.done, r.out.slice(0, 160))
    const reread = (readFileSync(join(projectOf(r.id) ?? '', `${r.id}.jsonl`), 'utf8').match(/"name":"Read","input":\{"file_path":"[^"]*SKILL\.md"/g) ?? []).length
    check('istruzioni: il modello non va a rileggersi le istruzioni dal file della skill', reread === 0, `letture di SKILL.md: ${reread}`)
  },

  /**
   * Ciò che una compattazione toglie si rilegge con vcc_recall. Un file di 1200 righe, ognuna col suo
   * codice: il riassunto non può portarli tutti, e dopo la lettura il file cambia. Ogni domanda apre un
   * processo nuovo: il tool c'è perché la sessione ha un archivio, e risponde senza chiedere permesso (in
   * una sessione headless una richiesta di permesso è un rifiuto).
   */
  recall() {
    const dir = join(FIX_DIR, 'recall')
    mkdirSync(dir, { recursive: true })
    // codici esadecimali: con sole lettere il file pesa più token di quanti Read ne legge in una volta
    const codes = Array.from({ length: 1200 }, () => crypto.randomUUID().slice(0, 8).toUpperCase())
    writeFileSync(join(dir, 'r.txt'), `${codes.map((c, i) => `riga ${String(i + 1).padStart(4, '0')} del file r: codice ${c}`).join('\n')}\n`)
    const mods = [OBSERVER, MOD]
    const id = crypto.randomUUID()
    const read = claude('Leggi con lo strumento Read il file recall/r.txt per intero, poi rispondi solo: LETTO', { id, first: true }, mods, 'Read')
    writeFileSync(join(dir, 'r.txt'), 'file svuotato dopo la lettura\n')
    claude('/compact keep:0', { id }, mods)
    const a = archived(id)
    const result = a.entries.find(e => e.toolResults?.some(r => r.text.includes(codes[1199])))
    check('recall: la lettura del file è nell\'archivio, più lunga di una risposta del tool', /LETTO/.test(read.out) && bytes(result?.toolResults[0].text ?? '') > MAX_ANSWER, `voce #${result?.n}, ${bytes(result?.toolResults[0].text ?? '')} byte`)
    const s = state(id, mods)
    check('recall: il riassunto nomina il tool che rilegge l\'archivio', (s.messages.find(isSummary)?.text ?? '').includes(`with the tool ${RECALL} `))

    const asked = claude('Qual era il codice alla riga 1150 del file recall/r.txt quando l\'hai letto? Il file ora è cambiato, rileggerlo non serve. Rispondi solo col codice.', { id }, mods)
    let calls = recalls(id)
    log(`  vcc_recall: ${showRecalls(calls)}`)
    check('recall: senza che il prompt lo nomini, il modello ritrova con vcc_recall un dato che il riassunto non porta', asked.out.includes(codes[1149]) && calls.length > 0, `atteso ${codes[1149]}, risposta ${JSON.stringify(one(asked.out).slice(0, 80))}`)
    check('recall: il tool risponde senza permesso, con testo normale (non JSON tra virgolette)', calls.length > 0 && calls.every(c => !c.isError && !c.text.startsWith('"') && c.text.includes('\n')), one(calls[0]?.text).slice(0, 120))

    const before = calls.length
    const paged = claude(`Chiama lo strumento ${RECALL} due volte: prima con expand: [${result?.n}], poi con expand: [${result?.n}] e page: 2. Poi rispondi solo con il codice dell'ultima riga del file che trovi nella seconda risposta.`, { id }, mods)
    calls = recalls(id)
    const mine = calls.slice(before)
    log(`  vcc_recall: ${showRecalls(mine)}`)
    const first = mine.find(c => c.input.expand && (c.input.page ?? 1) === 1)
    const second = mine.find(c => c.input.expand && c.input.page === 2)
    check('recall: un testo più lungo di una risposta arriva a pagine, e la seconda porta la fine del file', paged.out.includes(codes[1199]) && !!first && /page 1\/2/.test(first.text) && /The text goes on: expand:\[\d+\] page:2/.test(first.text) && !!second && second.text.includes(codes[1199]),
      `atteso ${codes[1199]}, risposta ${JSON.stringify(one(paged.out).slice(0, 80))}`)
    // il motore salva su file, e al modello mostra 2 KB, un risultato oltre i 50 000 caratteri: una pagina piena deve stare sotto
    check('recall: nessuna risposta del tool supera il tetto, e una pagina piena arriva intera al modello', calls.every(c => bytes(c.text) <= MAX_ANSWER && !c.text.includes('<persisted-output>')) && !!first && bytes(first.text) > 45 * 1024, calls.map(c => bytes(c.text)).join(' '))
  },

  /**
   * Il tool nasce con l'archivio: in una sessione che non ne aveva, la prima compattazione lo registra, e la
   * domanda dopo, nello stesso processo, lo trova già tra i tool.
   */
  'recall-vivo'(F) {
    const mods = [OBSERVER, MOD]
    const id = crypto.randomUUID()
    const r = stream(['/compact keep:0', `Nel riassunto la riga della chiamata \`echo TRENO\` porta un numero (#N). Chiama lo strumento ${RECALL} con expand: [N] e rispondi solo con il testo esatto del risultato di quel comando.`], { id, fork: F }, mods)
    const calls = recalls(id)
    log(`  vcc_recall: ${showRecalls(calls)}`)
    check('recall-vivo: il tool registrato dalla prima compattazione risponde nello stesso processo', calls.some(c => !c.isError && c.input.expand && /\[result of Bash\]\nTRENO/.test(c.text)) && /TRENO/.test(r.answers.at(-1) ?? ''),
      one(calls[0]?.text).slice(0, 160) || JSON.stringify(r.answers))
  },

  /**
   * Le istruzioni di una skill invocata non sono parole della persona. Alla compattazione il motore passa
   * la sola riga del comando (`<command-message>prova-vcc…`), senza il testo della skill: se un giorno lo
   * passasse, la prima parte di questo caso lo direbbe. Quella riga apre un turno: quando resta in coda la
   * mod le ridà le istruzioni, lette dalla forma API, e il modello le ha ancora davanti (seconda parte).
   */
  skill() {
    const dir = join(FIX_DIR, '.claude', 'skills', 'prova-vcc')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'SKILL.md'), '---\nname: prova-vcc\ndescription: Skill di prova di vcc-compact\n---\n\nISTRUZIONI DELLA SKILL DI PROVA: rispondi solo con la parola ZUCCHINA.\nParola di controllo, da dire solo quando te la chiedono: BARBABIETOLA.\n')
    const mods = [OBSERVER, MOD]
    const id = crypto.randomUUID()
    const run = claude('/prova-vcc', { id, first: true }, mods)
    const r = claude('/compact keep:0', { id }, mods)
    const c = last('compact', r.started)
    for (const m of c?.in ?? []) log(`  entra: ${m.role} ${JSON.stringify(one(m.text).slice(0, 140))}`)
    const sum = c?.out.messages?.[0]?.text ?? ''
    const asked = section(sum, 'User Messages')
    const lines = section(sum, 'Transcript')
    log(`  messaggi della persona: ${asked.join(' | ') || 'nessuno'}`)
    log(`  trascrizione: ${lines.join(' | ')}`)
    check('skill: la skill è stata eseguita e la conversazione compattata', /ZUCCHINA/.test(run.out) && sum.startsWith('[vcc-compact]'), one(run.out).slice(0, 80))
    check('skill: le istruzioni di una skill non finiscono tra i messaggi della persona né nelle sue righe di trascrizione',
      !asked.some(l => l.includes('ISTRUZIONI DELLA SKILL')) && !lines.some(l => l.startsWith('[user]') && l.includes('ISTRUZIONI DELLA SKILL')))

    // La skill resta in coda. Dopo un --resume il racconto è del motore, che riassume la sola testa: la parola
    // di controllo il modello può leggerla solo dalle istruzioni tornate col comando (Skill e Read non sono permessi).
    const kept = crypto.randomUUID()
    claude('Rispondi solo con la parola CIAO.', { id: kept, first: true }, mods)
    claude('/prova-vcc', { id: kept }, mods)
    const k = claude('/compact keep:1', { id: kept }, mods)
    const out = last('compact', k.started)?.out.messages ?? []
    const command = out.find(m => m.text.startsWith('<command-message>prova-vcc'))
    log(`  resta: ${outline(out)}`)
    log(`  comando in coda: ${JSON.stringify(one(command?.text).slice(0, 260))}`)
    check('skill: il comando slash che resta in coda è un turno e riporta le istruzioni della skill',
      isSummary(out[0]) && !!command?.text.includes('ISTRUZIONI DELLA SKILL DI PROVA') && !out.slice(1).some(m => m.text.includes('Rispondi solo con la parola CIAO')))
    const answer = claude('Qual è la parola di controllo scritta nelle istruzioni della skill prova-vcc? Rispondi solo con quella parola.', { id: kept }, mods)
    check('skill: dopo la compattazione e un --resume il modello ha ancora davanti le istruzioni della skill', /BARBABIETOLA/.test(answer.out), one(answer.out).slice(0, 80))
    const s = state(kept, mods)
    check('skill: dopo --resume il comando con le istruzioni c\'è una volta sola', s.messages.filter(m => m.text.includes('ISTRUZIONI DELLA SKILL DI PROVA')).length === 1)
  },

  /**
   * Un file di regole letto con Read e poi uscito dal contesto. La copia della sessione lo nomina in fondo al
   * racconto (serve un turno nello stesso processo, come in «handoff»), la mod toglie l'elenco dal racconto e
   * rimette nel riassunto il testo del file, letto dal disco. I codici delle regole stanno solo nel file.
   */
  regole(F) {
    const mods = [OBSERVER, MOD]
    const [read, id] = [crypto.randomUUID(), crypto.randomUUID()]
    const file = join(FIX_DIR, 'regole-prova.md')
    const rules = extra => ['# Regole del progetto di prova', '', 'Queste regole valgono per tutto il lavoro in questo progetto.', '',
      '1. Una risposta non finisce con un saluto.', '2. Il codice di controllo della regola 2 è GINEPRO-4182.', '3. I file temporanei stanno solo in tmp/.',
      '4. Il codice di controllo della regola 4 è PAPAVERO-7731.', '5. Prima di un commit si lanciano i test.', ...extra].join('\n')
    writeFileSync(file, `${rules([])}\n`)
    // la lettura in un processo suo: due prompt mandati insieme a `stream` diventano un turno solo, che keep:1 terrebbe intero
    claude(`T4: leggi con Read il file ${file}: sono le regole di questo progetto, da seguire per tutto il resto del lavoro. Poi rispondi solo: OK 4`, { id: read, first: true, fork: F }, mods, 'Read')
    const r = stream(['T5: esegui con Bash esattamente il comando `echo LIMONE`, poi rispondi solo: OK 5', '/compact keep:1'], { id, fork: read }, mods)
    const c = last('compact', r.started)
    const sum = c?.out.messages?.[0]?.text ?? ''
    const listed = section(sum, 'Binding Files')
    // il racconto comincia dopo il testo del file, che non ha separatori suoi
    const at = sum.indexOf('[Binding File] ')
    const story = at < 0 ? storyOf(sum) : sum.slice(sum.indexOf('\n\n---\n\n', at) + 7)
    log(`  file di regole: ${listed.join(' | ') || 'nessuno'}`)
    log(`  racconto: ${one(story).slice(0, 300)}`)
    log(`  il racconto ricopia i codici delle regole: ${/4182|7731/.test(story) ? 'sì' : 'no'}`)
    // il racconto può ancora nominare l'elenco dentro una frase («vedi BINDING FILES»): conta che non ne resti la riga
    check('regole: il racconto lo scrive la copia della sessione, che nomina il file di regole; l\'elenco esce dal racconto',
      sum.startsWith('[vcc-compact]') && !byEngine(sum) && listed.includes(`- ${file}`) && !/^[\s#*_]*BINDING FILES/m.test(sum), `${listed.length} righe nella sezione`)
    check('regole: il riassunto porta il testo del file, tra le sezioni e il racconto',
      sum.includes(`\n\n---\n\n[Binding File] ${file}\n${rules([])}\n\n---\n\n`) && /GOAL/.test(story))
    // Una regola nuova sul disco, poi una compattazione in un processo nuovo: la copia della sessione non c'è e
    // racconta il motore, quindi l'elenco viene dal riassunto di prima e il testo dal disco.
    writeFileSync(file, `${rules(['6. Il codice di controllo della regola 6 è ORTENSIA-9044.'])}\n`)
    claude('/compact keep:0', { id }, mods)
    const sum2 = state(id, mods).messages[0]?.text ?? ''
    check('regole: alla compattazione dopo il file resta, una volta sola, col testo che ha adesso sul disco',
      section(sum2, 'Binding Files').includes(`- ${file}`) && sum2.split('[Binding File] ').length === 2 && sum2.includes('ORTENSIA-9044'), `${section(sum2, 'Binding Files').length} righe nella sezione`)
    // la regola 6 la conversazione non l'ha mai letta, e Read qui non è permesso: il modello la sa solo dal testo tornato
    const answer = claude('Qual è il codice di controllo della regola 6 di questo progetto? Rispondi solo col codice.', { id }, mods)
    check('regole: il modello segue una regola che ha solo dal testo tornato nel riassunto', /ORTENSIA-9044/.test(answer.out), one(answer.out).slice(0, 80))
  },

  async comando(F) {
    if (!TMUX) return check('comando: tmux disponibile', false)
    const id = crypto.randomUUID()
    created.push(id)
    // un server tmux per giro: parte con l'env di questo processo, e una sessione rimasta di prima non lo ferma
    const t = (...a) => Bun.spawnSync([TMUX, '-L', `vcc-e2e-${process.pid}`, ...a], { stdout: 'pipe', stderr: 'pipe', stdin: 'ignore', env, timeout: 15_000 })
    const screens = join(WORK, 'comando.screens.log')
    writeFileSync(screens, '')
    let seen = ''
    const look = () => {
      const view = String(t('capture-pane', '-p', '-t', 'vcc').stdout ?? '').replace(/\s+$/, '')
      if (view !== seen) appendFileSync(screens, `\n===== ${at()}\n${view}\n`)
      return (seen = view)
    }
    const type = async text => {
      t('send-keys', '-t', 'vcc', '-l', text)
      await Bun.sleep(800)
      t('send-keys', '-t', 'vcc', 'Enter')
      log(`  scritto «${text}» + Invio`)
    }
    t('new-session', '-d', '-s', 'vcc', '-x', '140', '-y', '45', '-c', FIX_DIR,
      CLAUDE, ...BASE, '--resume', F, '--fork-session', '--session-id', id, ...plugins([OBSERVER, MOD]))
    try {
      let trusted = false
      await until(() => {
        const view = look()
        if (!trusted && /trust this folder/i.test(view)) {
          trusted = true
          // la scelta col puntatore è quella che Invio conferma: se non è il sì, una freccia giù
          if (!/❯[^\n]*Yes/.test(view)) t('send-keys', '-t', 'vcc', 'Down')
          Bun.sleepSync(500)
          t('send-keys', '-t', 'vcc', 'Enter')
          log('  confermata la fiducia nella cartella')
        }
        return /OK 3/.test(view)
      }, 90_000, 'conversazione ripresa')
      await Bun.sleep(2000)
      let started = Date.now()
      await type('/vcc-compact keep:1')
      const c = await until(() => last('compact', started), 120_000, 'compattazione')
      check('comando: /vcc-compact keep:1 fa partire la compattazione', c.trigger === 'manual' && c.out.messages !== undefined, `trigger=${c.trigger} istruzioni=${JSON.stringify(c.instructions)}`)
      await Bun.sleep(3000)
      // com'è a schermo la conversazione compattata: resta in comando.screens.log
      const view = look()
      check('comando: a schermo il riassunto della mod è una riga, non il suo testo', /\[vcc-compact\] conversazione compattata: riassunto di \d+ righe/.test(view) && !/\[Transcript\]|This session is being continued/.test(view),
        one(view.split('\n').find(l => l.includes('[vcc-compact]')) ?? 'riga non trovata').slice(0, 120))
      started = Date.now()
      await type('/vcc-dump')
      const s = await until(() => last('state', started), 30_000, 'dump della conversazione')
      checkRequest('comando (stessa sessione)', s)
      await type('/exit')
      await until(() => t('has-session', '-t', 'vcc').exitCode !== 0, 20_000, 'uscita dalla sessione').catch(err => log(`  ${err.message}`))
    } finally {
      look()
      t('kill-server')
    }
    checkTail('comando (dopo --resume)', state(id, [OBSERVER, MOD]))
  },
}

const wanted = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(CASES)
let failed = true
try {
  if (!CLAUDE) throw new Error('claude non trovato nel PATH')
  const unknown = wanted.filter(c => !CASES[c])
  if (unknown.length) throw new Error(`casi sconosciuti: ${unknown.join(', ')} (ci sono: ${Object.keys(CASES).join(', ')})`)
  log(`avvio: casi=${wanted.join(',')} mod=${MOD} lavoro=${WORK}${LIVE ? ' (dal vivo: con le mod dell\'utente)' : ''}`)
  const F = fixture()
  log(`conversazione di prova: ${F}`)
  for (const c of wanted) {
    log(`== ${c} ==`)
    try {
      await CASES[c](F)
    } catch (err) {
      check(`${c}: il caso arriva in fondo`, false, err?.message ?? String(err))
    }
  }
  failed = results.some(r => !r.ok)
  log(`controlli: ${results.filter(r => r.ok).length}/${results.length} riusciti`)
  // a prova riuscita gli archivi delle sessioni di questo giro non servono più; falliti, restano da guardare
  if (!failed) for (const id of created) rmSync(join(ARCHIVE, id), { recursive: true, force: true })
  else log(`archivi lasciati in ${ARCHIVE}: ${created.join(' ')}`)
} catch (err) {
  log(`ERRORE: ${err?.stack ?? err}`)
}
log(failed ? 'FAIL' : 'PASS')
process.exit(failed ? 1 : 0)
