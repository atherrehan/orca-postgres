import { assert, test } from 'orca/testing'
import { children, countRows, databaseOf, MAX_ITEMS, validateRef } from '../src/worker/db/catalog.ts'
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
    if (text.includes('from pg_class c join pg_namespace')) return [{ relname: 'My Table', relkind: 'r' }]
    return []
  })
  const dbs = await children(sql, { kind: 'server' })
  assert.deepEqual(dbs.nodes[0]?.ref, { kind: 'database', db: 'app' })

  const tables = await children(sql, { kind: 'folder', db: 'app', schema: 'public', folder: 'tables' })
  assert.equal(tables.nodes[0]?.qualified, 'public."My Table"')
  assert.equal(tables.nodes[0]?.detail, undefined, 'no row estimates: they were missing or stale too often')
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

test('countRows: read-only, time-limited, names escaped by the driver, tables only', async () => {
  const seen: { mode?: string; texts: string[]; idents: string[] } = { texts: [], idents: [] }
  const tx = Object.assign(
    async (strings: TemplateStringsArray) => {
      seen.texts.push(strings.join('?'))
      return strings.join('').includes('count(*)') ? [{ n: '3' }] : []
    },
    {}
  )
  const ident = (name: string) => {
    seen.idents.push(name)
    return name
  }
  const txFn = ((first: unknown, ...rest: unknown[]) =>
    typeof first === 'string' ? ident(first) : tx(first as TemplateStringsArray, ...(rest as []))) as never
  const sql = { begin: async (mode: string, run: (t: unknown) => Promise<unknown>) => ((seen.mode = mode), run(txFn)) } as unknown as Sql
  const ref = { kind: 'relation', db: 'app', schema: 'public', name: 'Odd "Name"', relkind: 'table' } as const
  assert.equal(await countRows(sql, ref), '3')
  assert.equal(seen.mode, 'read only')
  assert.match(seen.texts[0] ?? '', /statement_timeout/)
  assert.deepEqual(seen.idents, ['public', 'Odd "Name"'], 'identifiers go through the driver, never into the SQL text')
  await assert.rejects(countRows(sql, { ...ref, relkind: 'view' }), (e: unknown) => e instanceof StudioError)
  await assert.rejects(countRows(sql, { kind: 'schema', db: 'app', schema: 'public' }), (e: unknown) => e instanceof StudioError)
})
