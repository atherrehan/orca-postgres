import { assert, test } from 'orca/testing'
import { children, databaseOf, MAX_ITEMS, validateRef } from '../src/worker/db/catalog.ts'
import type { Sql } from '../src/worker/db/pools.ts'
import { StudioError } from '../src/shared/errors.ts'

type Call = { text: string; values: unknown[] }

/** A stand-in for a postgres.js tagged-template `sql` that records the SQL text and bound values. */
function fakeSql(rows: (text: string) => Record<string, unknown>[]) {
  const calls: Call[] = []
  const sql = ((strings: TemplateStringsArray, ...values: unknown[]) => {
    const text = strings.join('$?')
    calls.push({ text, values })
    return Promise.resolve(rows(text))
  }) as unknown as Sql
  return { sql, calls }
}

const EVIL = `x'; drop table y; --`

test('refs are validated', () => {
  assert.deepEqual(validateRef({ kind: 'schema', db: 'd', schema: 's', extra: 1 }), { kind: 'schema', db: 'd', schema: 's' })
  for (const bad of [
    null,
    { kind: 'nope' },
    { kind: 'schema', db: 'd' },
    { kind: 'folder', db: 'd', schema: 's', folder: 'users' },
    { kind: 'relation', db: 'd', schema: 's', name: 'n', relkind: 'index' },
    { kind: 'schema', db: 'd', schema: 'a\u0000b' },
    { kind: 'schema', db: 'd', schema: 'x'.repeat(129) }
  ]) {
    assert.throws(() => validateRef(bad), (e: unknown) => e instanceof StudioError && e.code === 'invalid_profile')
  }
  assert.equal(databaseOf({ kind: 'server' }), null)
  assert.equal(databaseOf({ kind: 'schema', db: 'app', schema: 's' }), 'app')
})

test('names are bound parameters, never part of the SQL text', async () => {
  const { sql, calls } = fakeSql(() => [])
  await children(sql, { kind: 'schema', db: 'd', schema: EVIL })
  await children(sql, { kind: 'folder', db: 'd', schema: EVIL, folder: 'tables' })
  await children(sql, { kind: 'folder', db: 'd', schema: EVIL, folder: 'functions' })
  await children(sql, { kind: 'folder', db: 'd', schema: EVIL, folder: 'sequences' })
  for (const folder of ['columns', 'indexes', 'constraints'] as const) {
    await children(sql, { kind: 'relfolder', db: 'd', schema: EVIL, name: EVIL, folder })
  }
  assert.equal(calls.length, 7)
  for (const call of calls) {
    assert.ok(!call.text.includes('drop table'), 'injected text must not reach SQL')
    assert.ok(call.values.includes(EVIL), 'the name is passed as a value')
  }
})

test('tree nodes carry refs, quoted names and details', async () => {
  const { sql } = fakeSql((text) => {
    if (text.includes('from pg_database')) return [{ datname: 'app' }]
    if (text.includes('from pg_namespace')) return [{ nspname: 'public' }]
    if (text.includes('pg_get_function_identity_arguments')) return [{ proname: 'f', args: 'a integer', prokind: 'f' }]
    if (text.includes('format_type')) return [{ attname: 'id', type: 'bigint', attnotnull: true, pk: true }]
    if (text.includes('reltuples')) return [{ relname: 'My Table', relkind: 'r', estimate: '1234' }]
    return []
  })
  const dbs = await children(sql, { kind: 'server' })
  assert.deepEqual(dbs.nodes[0]?.ref, { kind: 'database', db: 'app' })

  const tables = await children(sql, { kind: 'folder', db: 'app', schema: 'public', folder: 'tables' })
  assert.equal(tables.nodes[0]?.qualified, 'public."My Table"')
  assert.equal(tables.nodes[0]?.detail, '~1,234 rows')
  assert.deepEqual(tables.nodes[0]?.ref, { kind: 'relation', db: 'app', schema: 'public', name: 'My Table', relkind: 'table' })

  const fns = await children(sql, { kind: 'folder', db: 'app', schema: 'public', folder: 'functions' })
  assert.equal(fns.nodes[0]?.label, 'f(a integer)')
  assert.equal(fns.nodes[0]?.ref, undefined, 'functions are leaves')

  const cols = await children(sql, { kind: 'relfolder', db: 'app', schema: 'public', name: 'My Table', folder: 'columns' })
  assert.deepEqual([cols.nodes[0]?.icon, cols.nodes[0]?.detail], ['key', 'bigint not null · PK'])
})

test('views only offer columns; tables offer columns, indexes, constraints', async () => {
  const { sql, calls } = fakeSql(() => [])
  const view = await children(sql, { kind: 'relation', db: 'd', schema: 's', name: 'v', relkind: 'view' })
  assert.deepEqual(view.nodes.map((n) => n.label), ['Columns'])
  const table = await children(sql, { kind: 'relation', db: 'd', schema: 's', name: 't', relkind: 'table' })
  assert.deepEqual(table.nodes.map((n) => n.label), ['Columns', 'Indexes', 'Constraints'])
  assert.equal(calls.length, 0, 'no query needed for these folders')
})

test('long lists are capped and marked truncated', async () => {
  const { sql } = fakeSql(() => Array.from({ length: MAX_ITEMS + 1 }, (_, i) => ({ datname: `db${i}` })))
  const result = await children(sql, { kind: 'server' })
  assert.equal(result.nodes.length, MAX_ITEMS)
  assert.equal(result.truncated, true)
})
