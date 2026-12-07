// The first lines of a query file name its connection and (optionally) its database:
//   -- connection: <profile name>
//   -- database: <database name>
// Only names are ever stored in the file — never a host, user or password.
const HEADER = /^--\s*connection:[ \t]*([^\r\n]*)/i
// Matched line by line (no `m` flag: it would also split at U+2028/U+2029 inside a name).
const DATABASE = /^--\s*database:[ \t]*([^\r\n]*)$/i
/** The header block: the leading comment lines (the database line must be among them). */
const BLOCK = /^(?:--[^\r\n]*(?:\r?\n|$))*/

const clean = (name: string): string => name.replace(/[\r\n\u{2028}\u{2029}]/gu, ' ').trim().slice(0, 128)

/** The database line in the header block: where it starts, its text and the name it gives. */
function databaseLine(doc: string): { index: number; text: string; name: string } | null {
  const block = BLOCK.exec(doc)?.[0] ?? ''
  let index = 0
  for (const line of block.split('\n')) {
    const text = line.replace(/\r$/, '')
    const match = DATABASE.exec(text)
    if (match) return { index, text, name: match[1] ?? '' }
    index += line.length + 1
  }
  return null
}

export function readConnectionName(doc: string): string | null {
  const match = HEADER.exec(doc)
  const name = match?.[1]?.trim() ?? ''
  return name === '' ? null : name.slice(0, 128)
}

/** The database named in the header block, or null to use the connection's own database. */
export function readDatabaseName(doc: string): string | null {
  const name = databaseLine(doc)?.name.trim() ?? ''
  return name === '' ? null : name.slice(0, 63)
}

function headerLine(name: string): string {
  return `-- connection: ${clean(name)}`
}

export function writeConnectionName(doc: string, name: string): string {
  const line = headerLine(name)
  return HEADER.test(doc) ? doc.replace(HEADER, line) : `${line}\n${doc}`
}

/** The edit that sets the connection header: replace the first-line header, or insert one. */
export function headerChange(doc: string, name: string): { from: number; to: number; insert: string } {
  const line = headerLine(name)
  const match = HEADER.exec(doc)
  return match ? { from: 0, to: match[0].length, insert: line } : { from: 0, to: 0, insert: `${line}\n` }
}

/**
 * The edit that sets (or, with null, removes) the database line. It lives in the header block,
 * right after the connection line.
 */
export function databaseChange(doc: string, database: string | null): { from: number; to: number; insert: string } {
  const existing = databaseLine(doc)
  if (existing) {
    const from = existing.index
    let to = from + existing.text.length
    if (database === null) {
      if (doc[to] === '\r') to++
      if (doc[to] === '\n') to++
      return { from, to, insert: '' }
    }
    return { from, to, insert: `-- database: ${clean(database).slice(0, 63)}` }
  }
  if (database === null) return { from: 0, to: 0, insert: '' }
  const connection = HEADER.exec(doc)
  const at = connection ? connection[0].length : 0
  const line = `-- database: ${clean(database).slice(0, 63)}`
  return connection ? { from: at, to: at, insert: `\n${line}` } : { from: 0, to: 0, insert: `${line}\n` }
}
