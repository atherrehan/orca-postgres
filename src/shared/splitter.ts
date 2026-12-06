// Splits a SQL script into statements the way PostgreSQL reads it: semicolons inside strings
// ('…', E'…'), quoted identifiers ("…"), dollar-quoted bodies ($$…$$, $tag$…$tag$) and comments
// (-- … and nested /* … */) do not end a statement.

export type Statement = {
  /** Statement text without the trailing semicolon, trimmed. */
  text: string
  /** Offsets of `text` in the original script. */
  start: number
  end: number
}

const isSpace = (c: string): boolean => c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f'

/** Index just past the end of a quoted/commented region starting at i, or i if none starts there. */
function skip(sql: string, i: number): number {
  const c = sql[i]
  const next = sql[i + 1]
  if (c === '-' && next === '-') {
    const nl = sql.indexOf('\n', i + 2)
    return nl === -1 ? sql.length : nl + 1
  }
  if (c === '/' && next === '*') {
    let depth = 1
    let j = i + 2
    while (j < sql.length && depth > 0) {
      if (sql[j] === '/' && sql[j + 1] === '*') {
        depth++
        j += 2
      } else if (sql[j] === '*' && sql[j + 1] === '/') {
        depth--
        j += 2
      } else j++
    }
    return j
  }
  if (c === "'") {
    const escapes = i > 0 && (sql[i - 1] === 'E' || sql[i - 1] === 'e') && !/[A-Za-z0-9_]/.test(sql[i - 2] ?? '')
    let j = i + 1
    while (j < sql.length) {
      if (escapes && sql[j] === '\\') j += 2
      else if (sql[j] === "'") {
        if (sql[j + 1] === "'") j += 2
        else return j + 1
      } else j++
    }
    return sql.length
  }
  if (c === '"') {
    let j = i + 1
    while (j < sql.length) {
      if (sql[j] === '"') {
        if (sql[j + 1] === '"') j += 2
        else return j + 1
      } else j++
    }
    return sql.length
  }
  if (c === '$') {
    // $$ or $tag$ where tag is an identifier not starting with a digit; not $1 parameters.
    const m = /^\$([A-Za-z_\u0080-￿][A-Za-z0-9_\u0080-￿]*)?\$/.exec(sql.slice(i, i + 66))
    if (m && !/[A-Za-z0-9_]/.test(sql[i - 1] ?? '')) {
      const tag = m[0]
      const close = sql.indexOf(tag, i + tag.length)
      return close === -1 ? sql.length : close + tag.length
    }
  }
  return i
}

/** Every statement in the script, in order. Empty statements (just `;` or comments) are dropped. */
export function splitStatements(sql: string): Statement[] {
  const out: Statement[] = []
  let start = 0
  let i = 0
  const push = (end: number): void => {
    const raw = sql.slice(start, end)
    const lead = raw.length - raw.trimStart().length
    const text = raw.trim()
    if (text && stripComments(text).trim()) out.push({ text, start: start + lead, end: start + lead + text.length })
  }
  while (i < sql.length) {
    const after = skip(sql, i)
    if (after !== i) {
      i = after
      continue
    }
    if (sql[i] === ';') {
      push(i)
      start = i + 1
    }
    i++
  }
  push(sql.length)
  return out
}

/** The statement containing (or just before) a cursor offset, for "execute statement at cursor". */
export function statementAt(sql: string, offset: number): Statement | null {
  const statements = splitStatements(sql)
  let best: Statement | null = null
  for (const s of statements) {
    if (offset >= s.start && offset <= s.end + 1) return s
    if (s.end < offset) best = s
  }
  return best ?? statements[0] ?? null
}

/** The text with comments removed (strings untouched), for keyword checks. */
export function stripComments(sql: string): string {
  let out = ''
  let i = 0
  while (i < sql.length) {
    const c = sql[i]
    if ((c === '-' && sql[i + 1] === '-') || (c === '/' && sql[i + 1] === '*')) {
      i = skip(sql, i)
      out += ' '
      continue
    }
    const after = skip(sql, i)
    if (after !== i) {
      out += sql.slice(i, after)
      i = after
      continue
    }
    out += c
    i++
  }
  return out
}

/**
 * The text with every comment, string, quoted identifier and dollar-quoted body replaced by spaces
 * (same length, so offsets still line up). Keyword checks then only ever see real SQL keywords.
 */
export function maskLiterals(sql: string): string {
  let out = ''
  let i = 0
  while (i < sql.length) {
    const after = skip(sql, i)
    if (after !== i) {
      out += ' '.repeat(after - i)
      i = after
      continue
    }
    out += sql[i]
    i++
  }
  return out
}

/** The first word of a statement, lower-cased (`with`, `select`, `begin`…), ignoring comments and `(`. */
export function firstKeyword(sql: string): string {
  const text = stripComments(sql).replace(/^[\s(]+/, '')
  return (/^[A-Za-z_]+/.exec(text)?.[0] ?? '').toLowerCase()
}

/** Statements that return rows and can be read through a cursor (so huge results are never loaded whole). */
export function isRowQuery(sql: string): boolean {
  return ['select', 'with', 'values', 'table', 'show', 'explain'].includes(firstKeyword(sql))
}

export { isSpace }
