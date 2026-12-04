// The first line of a query file names its connection: `-- connection: <profile name>`.
// Only a name is ever stored in the file — never a host, user or password.
const HEADER = /^--\s*connection:[ \t]*([^\r\n]*)/i

export function readConnectionName(doc: string): string | null {
  const match = HEADER.exec(doc)
  const name = match?.[1]?.trim() ?? ''
  return name === '' ? null : name.slice(0, 128)
}

export function writeConnectionName(doc: string, name: string): string {
  const clean = name.replace(/[\r\n]/g, ' ').trim().slice(0, 128)
  const line = `-- connection: ${clean}`
  return HEADER.test(doc) ? doc.replace(HEADER, line) : `${line}\n${doc}`
}
