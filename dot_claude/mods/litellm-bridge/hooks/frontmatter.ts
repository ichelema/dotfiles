// Frontmatter YAML di agents/*.md. Le mod non hanno librerie (niente Node né npm): qui c'è il
// sottoinsieme YAML dei file agente. Mappe e liste a blocchi, anche liste di mappe come `hooks`;
// liste inline `[a, b]`; scalari semplici o tra virgolette; numeri, booleani, null; blocchi `>` e `|`;
// commenti. Fuori: mappe inline `{…}` (restano stringhe), ancore, tag, più documenti.
export type Yaml = string | number | boolean | null | Yaml[] | { [key: string]: Yaml }

const indentOf = (s: string) => s.length - s.trimStart().length
const blank = (s: string) => /^\s*(#.*)?$/.test(s) // riga vuota o solo commento
const item = (s: string) => /^-(\s|$)/.test(s.trimStart()) // voce di lista a blocchi
// `chiave:` o `chiave: valore`; chiave semplice o tra virgolette. `a:b` senza spazio è uno scalare.
const KEY = /^(?:"((?:[^"\\]|\\.)*)"|'((?:[^']|'')*)'|([^\s:#"'[\]{},][^:]*?))\s*:(?:\s+(.*))?$/

// Toglie il commento in coda (` # …`) fuori dalle virgolette.
const stripComment = (s: string) => {
  let quote = ''
  for (let k = 0; k < s.length; k++) {
    const c = s[k]!
    if (quote) {
      if (quote === '"' && c === '\\') k++
      else if (c === quote && quote === "'" && s[k + 1] === "'") k++ // '' dentro gli apici è un apice
      else if (c === quote) quote = ''
    } else if ((c === '"' || c === "'") && (k === 0 || /[\s[,]/.test(s[k - 1]!))) quote = c
    else if (c === '#' && (k === 0 || /\s/.test(s[k - 1]!))) return s.slice(0, k).trimEnd()
  }
  return s.trim()
}

// Elementi di una lista inline, separati da virgole fuori da virgolette e parentesi.
const splitFlow = (s: string) => {
  const out: string[] = []
  let cur = '', quote = '', depth = 0
  for (let k = 0; k < s.length; k++) {
    const c = s[k]!
    cur += c
    if (quote) {
      if (quote === '"' && c === '\\') cur += s[++k] ?? ''
      else if (c === quote) quote = ''
    } else if (c === '"' || c === "'") quote = c
    else if (c === '[' || c === '{') depth++
    else if (c === ']' || c === '}') depth--
    else if (c === ',' && depth === 0) { out.push(cur.slice(0, -1).trim()); cur = '' }
  }
  if (cur.trim()) out.push(cur.trim())
  return out
}

const scalar = (s: string): Yaml => {
  if (s.startsWith('[') && s.endsWith(']')) return splitFlow(s.slice(1, -1)).map(scalar)
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) {
    try { return JSON.parse(s) } catch { return s.slice(1, -1) } // escape YAML che JSON non conosce: testo grezzo
  }
  if (s.length >= 2 && s.startsWith("'") && s.endsWith("'")) return s.slice(1, -1).replace(/''/g, "'")
  if (/^(true|True|TRUE)$/.test(s)) return true
  if (/^(false|False|FALSE)$/.test(s)) return false
  if (/^(null|Null|NULL|~)?$/.test(s)) return null
  if (/^[-+]?(\d+|\d*\.\d+)([eE][-+]?\d+)?$/.test(s)) return Number(s)
  return s
}

// Righe di un blocco `>` (ripiegate: una riga vuota diventa un a capo) o `|` (a capo tenuti).
const fold = (lines: string[]) => lines.reduce((out, l) => l === '' ? `${out}\n` : out && !out.endsWith('\n') ? `${out} ${l}` : out + l, '')

export const parseFrontmatter = (text: string): { fields: Record<string, Yaml>; body: string } => {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text)
  if (!m) return { fields: {}, body: text.trim() }
  const raw = m[1]!.split(/\r?\n/)
  let i = 0
  const next = () => { while (i < raw.length && blank(raw[i]!)) i++; return i }

  // Scalare a blocchi: le righe più indentate della chiave (o vuote) che seguono.
  const scalarBlock = (head: string, ind: number): string => {
    const lines: string[] = []
    while (i < raw.length && (raw[i]!.trim() === '' || indentOf(raw[i]!) > ind)) lines.push(raw[i++]!)
    while (lines.length && lines[lines.length - 1]!.trim() === '') lines.pop()
    const base = Math.min(...lines.filter(l => l.trim()).map(indentOf))
    const body = lines.map(l => l.trim() ? l.slice(base) : '')
    const text = head.startsWith('|') ? body.join('\n') : fold(body)
    return head.endsWith('-') || !text ? text : `${text}\n` // `-` toglie l'a capo finale; senza indicatore ne resta uno
  }

  // Valore dopo `chiave:` o `-`: blocco sotto (più indentato, o lista alla stessa indentazione),
  // scalare a blocchi o scalare sulla riga.
  const value = (rest: string, ind: number): Yaml => {
    if (rest === '') {
      next()
      const line = raw[i]
      if (line !== undefined && (indentOf(line) > ind || (indentOf(line) === ind && item(line)))) return block()
      return null
    }
    if (/^[|>][+-]?$/.test(rest)) return scalarBlock(rest, ind)
    // Le righe più indentate che seguono continuano lo scalare, unite da uno spazio.
    let s = rest
    while (i < raw.length && !blank(raw[i]!) && indentOf(raw[i]!) > ind) s += ` ${stripComment(raw[i++]!.trim())}`
    return scalar(s)
  }

  const map = (ind: number): Record<string, Yaml> => {
    const out: Record<string, Yaml> = {}
    while (next() < raw.length && indentOf(raw[i]!) === ind && !item(raw[i]!)) {
      const kv = KEY.exec(raw[i]!.trimStart())
      i++
      if (!kv) continue // riga che non è `chiave: valore`: YAML non valido, la salto
      const key = kv[1] !== undefined ? String(scalar(`"${kv[1]}"`)) : kv[2] !== undefined ? kv[2].replace(/''/g, "'") : kv[3]!
      out[key] = value(stripComment(kv[4] ?? ''), ind)
    }
    return out
  }

  const seq = (ind: number): Yaml[] => {
    const out: Yaml[] = []
    while (next() < raw.length && indentOf(raw[i]!) === ind && item(raw[i]!)) {
      const after = raw[i]!.trimStart().slice(1)
      const rest = after.trimStart()
      if (KEY.test(rest)) {
        // `- chiave: valore`: la voce è una mappa che comincia alla colonna della chiave.
        const col = ind + 1 + after.length - rest.length
        raw[i] = ' '.repeat(col) + rest
        out.push(map(col))
      } else {
        i++
        out.push(value(stripComment(rest), ind))
      }
    }
    return out
  }

  const block = (): Yaml => {
    if (next() >= raw.length) return null
    const ind = indentOf(raw[i]!)
    return item(raw[i]!) ? seq(ind) : map(ind)
  }

  const top = block()
  const fields = top && typeof top === 'object' && !Array.isArray(top) ? top : {}
  return { fields, body: m[2]!.trim() }
}
