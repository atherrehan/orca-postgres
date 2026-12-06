import { assert, test } from 'orca/testing'
import { defaultSchemaOf, describeSchema, toNamespace } from '../src/editor/completion.ts'
import { completionSchema, MAX_COMPLETION_COLUMNS } from '../src/worker/db/catalog.ts'
import type { Sql } from '../src/worker/db/pools.ts'

const SCHEMA = {
  database: 'app',
  schemas: { public: { users: ['id', 'email'], orders: ['id', 'user_id'] }, sales: { invoices: ['id'] } },
  truncated: false
}

test('namespace for CodeMirror: schema → table → columns', () => {
  assert.deepEqual(toNamespace(SCHEMA), SCHEMA.schemas)
  assert.equal(defaultSchemaOf(SCHEMA), 'public')
  assert.equal(defaultSchemaOf({ ...SCHEMA, schemas: { sales: { t: ['a'] } } }), 'sales')
  assert.equal(defaultSchemaOf({ ...SCHEMA, schemas: {} }), undefined)
  assert.equal(describeSchema(SCHEMA), 'Autocomplete: 3 tables in 2 schemas')
  assert.equal(describeSchema({ ...SCHEMA, truncated: true }), 'Autocomplete: 3 tables in 2 schemas (partial)')
})

function fakeSql(rows: Record<string, unknown>[]) {
  const calls: { text: string; values: unknown[] }[] = []
  const sql = ((strings: TemplateStringsArray, ...values: unknown[]) => {
    calls.push({ text: strings.join('$?'), values })
    return Promise.resolve(rows)
  }) as unknown as Sql
  return { sql, calls }
}

test('completion schema groups columns by schema and table, in order', async () => {
  const { sql, calls } = fakeSql([
    { nspname: 'public', relname: 'users', attname: 'id' },
    { nspname: 'public', relname: 'users', attname: 'email' },
    { nspname: 'sales', relname: 'invoices', attname: 'id' }
  ])
  const result = await completionSchema(sql, 'app')
  assert.deepEqual(result, { database: 'app', schemas: { public: { users: ['id', 'email'] }, sales: { invoices: ['id'] } }, truncated: false })
  assert.deepEqual(calls[0]?.values, [MAX_COMPLETION_COLUMNS + 1], 'only the limit is bound; no names in the text')
  assert.ok(calls[0]?.text.includes('has_schema_privilege'), 'only schemas the user may use')
})

test('completion schema is capped', async () => {
  const rows = Array.from({ length: MAX_COMPLETION_COLUMNS + 1 }, (_, i) => ({ nspname: 's', relname: `t${Math.floor(i / 10)}`, attname: `c${i}` }))
  const result = await completionSchema(fakeSql(rows).sql, 'app')
  assert.equal(result.truncated, true)
  const columns = Object.values(result.schemas.s ?? {}).reduce((n, c) => n + c.length, 0)
  assert.equal(columns, MAX_COMPLETION_COLUMNS)
})
