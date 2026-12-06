// Turns the worker's schema summary into CodeMirror's SQL namespace: schema → table → columns.
import type { SQLNamespace } from '@codemirror/lang-sql'
import type { CompletionSchema } from '../shared/protocol.ts'

export function toNamespace(schema: CompletionSchema): SQLNamespace {
  const namespace: Record<string, Record<string, string[]>> = {}
  for (const [schemaName, tables] of Object.entries(schema.schemas)) {
    namespace[schemaName] = { ...tables }
  }
  return namespace
}

export function describeSchema(schema: CompletionSchema): string {
  const schemas = Object.keys(schema.schemas).length
  const tables = Object.values(schema.schemas).reduce((n, t) => n + Object.keys(t).length, 0)
  return `Autocomplete: ${tables} table${tables === 1 ? '' : 's'} in ${schemas} schema${schemas === 1 ? '' : 's'}${schema.truncated ? ' (partial)' : ''}`
}

/** The schema unqualified names resolve against: public if it exists, else the first one. */
export function defaultSchemaOf(schema: CompletionSchema): string | undefined {
  const names = Object.keys(schema.schemas)
  return names.includes('public') ? 'public' : names[0]
}
