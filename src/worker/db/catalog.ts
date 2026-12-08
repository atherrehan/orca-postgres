// Catalog queries for the object browser. Every name comes in as a bound parameter (postgres.js tagged
// templates); no identifier is ever concatenated into SQL text. Each list is capped.
import { StudioError } from '../../shared/errors.ts'
import {
  FOLDERS,
  REL_FOLDERS,
  type CompletionSchema,
  type NodeRef,
  type RelationKind,
  type TreeChildren,
  type TreeNode
} from '../../shared/protocol.ts'
import { qualified } from '../../shared/sql.ts'
import type { Sql } from './pools.ts'

export const MAX_ITEMS = 2000

type Row = Record<string, unknown>
const s = (v: unknown): string => (v === null || v === undefined ? '' : String(v))

function name(value: unknown, field: string): string {
  if (typeof value !== 'string' || value === '' || value.length > 128 || value.includes('\u0000')) {
    throw new StudioError('invalid_profile', { field: `ref.${field}` })
  }
  return value
}

/** Validates an untrusted node reference from the panel. */
export function validateRef(input: unknown): NodeRef {
  if (input === null || typeof input !== 'object') throw new StudioError('invalid_profile', { field: 'ref' })
  const r = input as Record<string, unknown>
  switch (r.kind) {
    case 'server':
      return { kind: 'server' }
    case 'database':
      return { kind: 'database', db: name(r.db, 'db') }
    case 'schema':
      return { kind: 'schema', db: name(r.db, 'db'), schema: name(r.schema, 'schema') }
    case 'folder':
      if (!(FOLDERS as readonly unknown[]).includes(r.folder)) throw new StudioError('invalid_profile', { field: 'ref.folder' })
      return { kind: 'folder', db: name(r.db, 'db'), schema: name(r.schema, 'schema'), folder: r.folder as (typeof FOLDERS)[number] }
    case 'relation':
      if (!['table', 'partitioned', 'view', 'matview', 'foreign'].includes(String(r.relkind))) {
        throw new StudioError('invalid_profile', { field: 'ref.relkind' })
      }
      return { kind: 'relation', db: name(r.db, 'db'), schema: name(r.schema, 'schema'), name: name(r.name, 'name'), relkind: r.relkind as RelationKind }
    case 'relfolder':
      if (!(REL_FOLDERS as readonly unknown[]).includes(r.folder)) throw new StudioError('invalid_profile', { field: 'ref.folder' })
      return { kind: 'relfolder', db: name(r.db, 'db'), schema: name(r.schema, 'schema'), name: name(r.name, 'name'), folder: r.folder as (typeof REL_FOLDERS)[number] }
    default:
      throw new StudioError('invalid_profile', { field: 'ref.kind' })
  }
}

/** Which database a node's query must run in (null: the profile's own database). */
export function databaseOf(ref: NodeRef): string | null {
  return ref.kind === 'server' ? null : ref.db
}

function capped(rows: Row[], map: (row: Row) => TreeNode): TreeChildren {
  const truncated = rows.length > MAX_ITEMS
  return { nodes: rows.slice(0, MAX_ITEMS).map(map), truncated }
}

const RELKIND: Record<string, RelationKind> = { r: 'table', p: 'partitioned', v: 'view', m: 'matview', f: 'foreign' }


async function databases(sql: Sql): Promise<TreeChildren> {
  const rows = await sql`
    select datname from pg_database
    where not datistemplate and datallowconn
    order by datname limit ${MAX_ITEMS + 1}`
  return capped(rows, (r) => ({ label: s(r.datname), icon: 'database', ref: { kind: 'database', db: s(r.datname) } }))
}

async function schemas(sql: Sql, db: string): Promise<TreeChildren> {
  const rows = await sql`
    select nspname from pg_namespace
    where nspname <> 'information_schema' and nspname not like 'pg\\_%'
    order by nspname limit ${MAX_ITEMS + 1}`
  return capped(rows, (r) => ({ label: s(r.nspname), icon: 'schema', ref: { kind: 'schema', db, schema: s(r.nspname) } }))
}

async function folders(sql: Sql, db: string, schema: string): Promise<TreeChildren> {
  const [counts] = await sql`
    select
      count(*) filter (where c.relkind in ('r', 'p')) as tables,
      count(*) filter (where c.relkind = 'v') as views,
      count(*) filter (where c.relkind = 'm') as matviews,
      count(*) filter (where c.relkind = 'f') as "foreign",
      count(*) filter (where c.relkind = 'S') as sequences,
      (select count(*) from pg_proc p join pg_namespace pn on pn.oid = p.pronamespace where pn.nspname = ${schema}) as functions
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = ${schema} and not c.relispartition`
  const labels: Record<(typeof FOLDERS)[number], string> = {
    tables: 'Tables',
    views: 'Views',
    matviews: 'Materialized Views',
    foreign: 'Foreign Tables',
    functions: 'Functions',
    sequences: 'Sequences'
  }
  const nodes: TreeNode[] = []
  for (const folder of FOLDERS) {
    const count = Number(counts?.[folder] ?? 0)
    if (count === 0 && (folder === 'foreign' || folder === 'matviews')) continue
    nodes.push({ label: labels[folder], icon: 'folder', detail: String(count), ref: { kind: 'folder', db, schema, folder } })
  }
  return { nodes, truncated: false }
}

async function relations(sql: Sql, db: string, schema: string, kinds: string[]): Promise<TreeChildren> {
  // kinds come from a fixed map below, but are bound as parameters all the same.
  const [k1 = '', k2 = ''] = kinds
  const rows = await sql`
    select c.relname, c.relkind::text as relkind
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = ${schema} and (c.relkind::text = ${k1} or c.relkind::text = ${k2}) and not c.relispartition
    order by c.relname limit ${MAX_ITEMS + 1}`
  return capped(rows, (r) => {
    const relkind = RELKIND[s(r.relkind)] ?? 'table'
    const icon = relkind === 'partitioned' ? 'table' : relkind
    const node: TreeNode = {
      label: s(r.relname),
      icon,
      ref: { kind: 'relation', db, schema, name: s(r.relname), relkind },
      qualified: qualified(schema, s(r.relname))
    }
    if (relkind === 'partitioned') node.detail = 'partitioned'
    return node
  })
}

async function functions(sql: Sql, schema: string): Promise<TreeChildren> {
  const rows = await sql`
    select p.proname, pg_get_function_identity_arguments(p.oid) as args, p.prokind::text as prokind
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = ${schema}
    order by p.proname, args limit ${MAX_ITEMS + 1}`
  return capped(rows, (r) => ({
    label: `${s(r.proname)}(${s(r.args)})`,
    icon: 'function',
    detail: s(r.prokind) === 'p' ? 'procedure' : s(r.prokind) === 'a' ? 'aggregate' : undefined,
    qualified: qualified(schema, s(r.proname))
  }) as TreeNode)
}

async function sequences(sql: Sql, schema: string): Promise<TreeChildren> {
  const rows = await sql`
    select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = ${schema} and c.relkind = 'S'
    order by c.relname limit ${MAX_ITEMS + 1}`
  return capped(rows, (r) => ({ label: s(r.relname), icon: 'sequence', qualified: qualified(schema, s(r.relname)) }))
}

function relationFolders(ref: Extract<NodeRef, { kind: 'relation' }>): TreeChildren {
  const kinds = ref.relkind === 'view' || ref.relkind === 'foreign' ? (['columns'] as const) : REL_FOLDERS
  const labels = { columns: 'Columns', indexes: 'Indexes', constraints: 'Constraints' }
  return {
    nodes: kinds.map((folder) => ({
      label: labels[folder],
      icon: 'folder' as const,
      ref: { kind: 'relfolder' as const, db: ref.db, schema: ref.schema, name: ref.name, folder }
    })),
    truncated: false
  }
}

async function columns(sql: Sql, schema: string, relation: string): Promise<TreeChildren> {
  const rows = await sql`
    with rel as (
      select c.oid from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = ${schema} and c.relname = ${relation}
    )
    select a.attname, format_type(a.atttypid, a.atttypmod) as type, a.attnotnull,
      exists (
        select 1 from pg_index i
        where i.indrelid = a.attrelid and i.indisprimary and a.attnum = any(i.indkey)
      ) as pk
    from pg_attribute a join rel on rel.oid = a.attrelid
    where a.attnum > 0 and not a.attisdropped
    order by a.attnum limit ${MAX_ITEMS + 1}`
  return capped(rows, (r) => ({
    label: s(r.attname),
    icon: r.pk ? 'key' : 'column',
    detail: `${s(r.type)}${r.attnotnull ? ' not null' : ''}${r.pk ? ' · PK' : ''}`
  }))
}

async function indexes(sql: Sql, schema: string, relation: string): Promise<TreeChildren> {
  const rows = await sql`
    with rel as (
      select c.oid from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = ${schema} and c.relname = ${relation}
    )
    select ic.relname, ix.indisprimary, ix.indisunique, pg_get_indexdef(ix.indexrelid) as def
    from pg_index ix join rel on rel.oid = ix.indrelid join pg_class ic on ic.oid = ix.indexrelid
    order by ic.relname limit ${MAX_ITEMS + 1}`
  return capped(rows, (r) => ({
    label: s(r.relname),
    icon: 'index',
    detail: r.indisprimary ? 'primary' : r.indisunique ? 'unique' : (s(r.def).match(/USING (\w+)/)?.[1] ?? '')
  }))
}

async function constraints(sql: Sql, schema: string, relation: string): Promise<TreeChildren> {
  const rows = await sql`
    with rel as (
      select c.oid from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = ${schema} and c.relname = ${relation}
    )
    select co.conname, co.contype::text as contype, pg_get_constraintdef(co.oid) as def
    from pg_constraint co join rel on rel.oid = co.conrelid
    order by co.conname limit ${MAX_ITEMS + 1}`
  const types: Record<string, string> = { p: 'primary key', f: 'foreign key', u: 'unique', c: 'check', x: 'exclusion', n: 'not null' }
  return capped(rows, (r) => ({
    label: s(r.conname),
    icon: 'constraint',
    detail: `${types[s(r.contype)] ?? s(r.contype)} · ${s(r.def).slice(0, 120)}`
  }))
}

export const MAX_COMPLETION_COLUMNS = 15_000

/** Every user schema's tables, views and their columns, for autocompletion. Capped in size. */
export async function completionSchema(sql: Sql, database: string): Promise<CompletionSchema> {
  const rows = await sql`
    select n.nspname, c.relname, a.attname
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
    where c.relkind in ('r', 'p', 'v', 'm', 'f') and not c.relispartition
      and n.nspname <> 'information_schema' and n.nspname not like 'pg\\_%'
      and has_schema_privilege(n.oid, 'USAGE')
    order by n.nspname, c.relname, a.attnum
    limit ${MAX_COMPLETION_COLUMNS + 1}`
  const truncated = rows.length > MAX_COMPLETION_COLUMNS
  const schemas: CompletionSchema['schemas'] = {}
  for (const row of rows.slice(0, MAX_COMPLETION_COLUMNS)) {
    const schema = (schemas[s(row.nspname)] ??= {})
    ;(schema[s(row.relname)] ??= []).push(s(row.attname))
  }
  return { database, schemas, truncated }
}

/** Children of a node, read from the catalog of the node's database. */
export async function children(sql: Sql, ref: NodeRef): Promise<TreeChildren> {
  switch (ref.kind) {
    case 'server':
      return databases(sql)
    case 'database':
      return schemas(sql, ref.db)
    case 'schema':
      return folders(sql, ref.db, ref.schema)
    case 'folder':
      if (ref.folder === 'tables') return relations(sql, ref.db, ref.schema, ['r', 'p'])
      if (ref.folder === 'views') return relations(sql, ref.db, ref.schema, ['v'])
      if (ref.folder === 'matviews') return relations(sql, ref.db, ref.schema, ['m'])
      if (ref.folder === 'foreign') return relations(sql, ref.db, ref.schema, ['f'])
      if (ref.folder === 'functions') return functions(sql, ref.schema)
      return sequences(sql, ref.schema)
    case 'relation':
      return relationFolders(ref)
    case 'relfolder':
      if (ref.folder === 'columns') return columns(sql, ref.schema, ref.name)
      if (ref.folder === 'indexes') return indexes(sql, ref.schema, ref.name)
      return constraints(sql, ref.schema, ref.name)
  }
}

/** Relations whose rows can be counted on request (views and foreign tables could run anything). */
export const COUNTABLE: readonly RelationKind[] = ['table', 'partitioned', 'matview']
export const COUNT_TIMEOUT_MS = 30_000

/**
 * The exact number of rows in a table, counted only when the person asks. The names are escaped by
 * the driver as identifiers, and the count runs read-only with a 30 s statement timeout.
 */
export async function countRows(sql: Sql, ref: NodeRef): Promise<string> {
  if (ref.kind !== 'relation' || !COUNTABLE.includes(ref.relkind)) throw new StudioError('invalid_profile', { field: 'ref' })
  const rows = await sql.begin('read only', async (tx) => {
    await tx`select set_config('statement_timeout', ${String(COUNT_TIMEOUT_MS)}, true)`
    return tx`select count(*)::text as n from ${tx(ref.schema)}.${tx(ref.name)}`
  })
  return s(rows[0]?.n ?? '0')
}
