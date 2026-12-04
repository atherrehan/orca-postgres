// SQL text helpers shared by the panel and editor. These only produce text for the person to read,
// copy or run themselves; the worker's own catalog queries use bound parameters, never these.

/** Quotes an identifier the way PostgreSQL does: "name" with embedded quotes doubled. */
export function quoteIdent(name: string): string {
  return `"${name.replace(/\u0000/g, '').replace(/"/g, '""')}"`
}

/** Quotes only when needed (lower-case, letters/digits/underscore, not starting with a digit). */
export function ident(name: string): string {
  return /^[a-z_][a-z0-9_$]*$/.test(name) && !RESERVED.has(name) ? name : quoteIdent(name)
}

export function qualified(schema: string, name: string): string {
  return `${ident(schema)}.${ident(name)}`
}

export function selectTop(schema: string, name: string, limit = 100): string {
  return `SELECT * FROM ${qualified(schema, name)}\nLIMIT ${limit};\n`
}

// The reserved words that cannot be bare identifiers in PostgreSQL (a common subset).
const RESERVED = new Set([
  'all', 'analyse', 'analyze', 'and', 'any', 'array', 'as', 'asc', 'asymmetric', 'both', 'case', 'cast',
  'check', 'collate', 'column', 'constraint', 'create', 'current_catalog', 'current_date', 'current_role',
  'current_time', 'current_timestamp', 'current_user', 'default', 'deferrable', 'desc', 'distinct', 'do',
  'else', 'end', 'except', 'false', 'fetch', 'for', 'foreign', 'from', 'grant', 'group', 'having', 'in',
  'initially', 'intersect', 'into', 'lateral', 'leading', 'limit', 'localtime', 'localtimestamp', 'not',
  'null', 'offset', 'on', 'only', 'or', 'order', 'placing', 'primary', 'references', 'returning', 'select',
  'session_user', 'some', 'symmetric', 'system_user', 'table', 'then', 'to', 'trailing', 'true', 'union',
  'unique', 'user', 'using', 'variadic', 'when', 'where', 'window', 'with'
])
