// The first line of a query file names its connection: `-- connection: <profile name>`.
// Only a name is ever stored in the file — never a host, user or password.
const HEADER = /^--\s*connection:[ \t]*([^\r\n]*)/i

export function readConnectionName(doc: string): string | null {
  const match = HEADER.exec(doc)
  const name = match?.[1]?.trim() ?? ''
  return name === '' ? null : name.slice(0, 128)
}

function headerLine(name: string): string {
  return `-- connection: ${name.replace(/[\r\n]/g, ' ').trim().slice(0, 128)}`
}

export function writeConnectionName(doc: string, name: string): string {
  const line = headerLine(name)
  return HEADER.test(doc) ? doc.replace(HEADER, line) : `${line}\n${doc}`
}

/** The edit that sets the header: replace the existing first-line header, or insert one at the top. */
export function headerChange(doc: string, name: string): { from: number; to: number; insert: string } {
  const line = headerLine(name)
  const match = HEADER.exec(doc)
  return match ? { from: 0, to: match[0].length, insert: line } : { from: 0, to: 0, insert: `${line}\n` }
}
