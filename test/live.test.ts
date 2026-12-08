// Live end-to-end tests against a real PostgreSQL server, through the built bundle (dist/worker.mjs)
// exactly as Orca runs it. Skipped unless the git-ignored test/live.local.json exists:
//
//   { "url": "postgresql://user:password@host:5432/" , "database": "a_throwaway_test_db" }
// or
//   { "urlFromJson": { "file": "<path to a JSON file>", "path": ["key", "nested", "url"] }, "database": "..." }
//
// Use a dedicated test database. These tests only connect and read; they never write.
import { existsSync, readFileSync } from 'node:fs'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import type { OrcaWorkerApi } from 'orca/worker'
// @ts-ignore -- the bundle has no type declarations.
import * as bundle from '../dist/worker.mjs'

const main = bundle as { default: (orca: OrcaWorkerApi) => void }
const LOCAL = new URL('./live.local.json', import.meta.url)

type Live = { host: string; port: number; user: string; password: string; database: string }

function loadLive(): Live | null {
  if (!existsSync(LOCAL)) return null
  const cfg = JSON.parse(readFileSync(LOCAL, 'utf8')) as {
    url?: string
    urlFromJson?: { file: string; path: string[] }
    database: string
  }
  let raw = cfg.url
  if (!raw && cfg.urlFromJson) {
    let node: unknown = JSON.parse(readFileSync(cfg.urlFromJson.file, 'utf8'))
    for (const key of cfg.urlFromJson.path) node = (node as Record<string, unknown>)[key]
    raw = String(node)
  }
  if (!raw) return null
  const url = new URL(raw)
  return {
    host: url.hostname,
    port: Number(url.port || 5432),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database: cfg.database
  }
}

const live = loadLive()

if (!live) {
  test('live tests skipped (no test/live.local.json)', () => {})
} else {
  const profile = (over: Record<string, unknown> = {}) => ({
    name: 'live',
    host: live.host,
    port: live.port,
    database: live.database,
    user: live.user,
    auth: { kind: 'password', remember: true },
    tls: { mode: 'verify-full' },
    readOnly: true,
    production: false,
    color: 'none',
    ...over
  })

  const mount = async () => {
    const host = mockHost({ results: { 'secrets.protection': { status: 'os-keyring' } } })
    return { worker: await mountWorker(main, { host }), host }
  }

  test('live: saved profile connects with verify-full TLS using the keyring password', async () => {
    const { worker } = await mount()
    const saved = await worker.request('pg.profiles.save', { profile: profile() as never, password: live.password })
    assert.ok(saved.ok, JSON.stringify(saved))
    if (!saved.ok) return
    const result = await worker.request('pg.profiles.test', { id: saved.data.id })
    assert.ok(result.ok, JSON.stringify(result))
    if (!result.ok) return
    assert.equal(result.data.database, live.database)
    assert.match(result.data.serverVersion, /^PostgreSQL \d+/)
    assert.ok(result.data.tls, 'TLS must be on')
    assert.match(result.data.tls?.version ?? '', /^TLSv1\.[23]$/)
    await worker.deactivate()
  })

  test('live: wrong password is auth_failed and the password never appears in the answer', async () => {
    const { worker } = await mount()
    const wrong = 'definitely-wrong-password-123'
    const result = await worker.request('pg.profiles.test', { draft: profile({ auth: { kind: 'password', remember: false } }) as never, password: wrong })
    assert.equal(result.ok, false)
    if (!result.ok) assert.equal(result.error.code, 'auth_failed')
    assert.ok(!JSON.stringify(result).includes(wrong))
    await worker.deactivate()
  })

  test('live: unknown database is reported with its SQLSTATE', async () => {
    const { worker } = await mount()
    const result = await worker.request('pg.profiles.test', { draft: profile({ database: 'no_such_db_for_studio_tests', auth: { kind: 'password', remember: false } }) as never, password: live.password })
    assert.equal(result.ok, false)
    if (!result.ok) assert.equal(result.error.sqlstate, '3D000')
    await worker.deactivate()
  })

  test('live: Entra ID via the Azure CLI connects with a token (skipped if az is not signed in)', async () => {
    let upn = ''
    try {
      const { execFileSync } = await import('node:child_process')
      const shellArgs = ['account', 'show', '--query', 'user.name', '--output', 'tsv']
      upn = (process.platform === 'win32'
        ? execFileSync('cmd.exe', ['/d', '/s', '/c', 'az', ...shellArgs], { encoding: 'utf8', windowsHide: true })
        : execFileSync('az', shellArgs, { encoding: 'utf8' })
      ).trim()
    } catch {
      return
    }
    if (!upn) return
    const { worker } = await mount()
    const result = await worker.request('pg.profiles.test', {
      draft: profile({ user: upn, auth: { kind: 'entra', source: 'azure-cli', scope: 'azure-flexible' } }) as never
    })
    assert.ok(result.ok, JSON.stringify(result))
    if (!result.ok) return
    assert.equal(result.data.user.toLowerCase(), upn.toLowerCase())
    assert.ok(result.data.tls, 'TLS must be on')
    await worker.deactivate()
  })

  test('live: object browser walks server → database → schema → tables → columns, then disconnects', async () => {
    const { worker, host } = await mount()
    const saved = await worker.request('pg.profiles.save', { profile: profile({ name: 'browse' }) as never, password: live.password })
    assert.ok(saved.ok)
    if (!saved.ok) return
    const id = saved.data.id
    assert.ok((await worker.request('pg.browser.connect', { id })).ok)
    const ask = async (ref: unknown) => {
      const r = await worker.request('pg.browser.children', { id, ref: ref as never })
      assert.ok(r.ok, JSON.stringify(r))
      return r.ok ? r.data.nodes : []
    }
    const dbs = await ask({ kind: 'server' })
    assert.ok(dbs.some((n) => n.label === live.database))
    const schemas = await ask({ kind: 'database', db: live.database })
    assert.ok(schemas.length > 0)
    // A throwaway schema the spike created in the test database; skip the deep walk if absent.
    if (schemas.some((n) => n.label === 'spike')) {
      const tables = await ask({ kind: 'folder', db: live.database, schema: 'spike', folder: 'tables' })
      assert.ok(tables.some((n) => n.label === 'items'))
      const cols = await ask({ kind: 'relfolder', db: live.database, schema: 'spike', name: 'items', folder: 'columns' })
      assert.equal(cols.find((c) => c.label === 'id')?.icon, 'key')
      assert.equal(tables.find((n) => n.label === 'items')?.detail, undefined, 'no row estimates in the tree')
      const items = { kind: 'relation', db: live.database, schema: 'spike', name: 'items', relkind: 'table' }
      const counted = await worker.request('pg.browser.count', { id, ref: items as never })
      assert.ok(counted.ok && /^\d+$/.test(counted.data.count), JSON.stringify(counted))
    }
    const completion = await worker.request('pg.editor.schema', { id })
    assert.ok(completion.ok, JSON.stringify(completion))
    if (completion.ok && schemas.some((n) => n.label === 'spike')) {
      assert.deepEqual(completion.data.schemas.spike?.items, ['id', 'big', 'amount', 'label'])
    }
    assert.deepEqual(await worker.request('pg.browser.connected'), [id])
    // Live connections, as the server sees them: the browser pool holds one or two.
    const open = await worker.request('pg.state')
    assert.ok(open.browser >= 1 && open.browser <= 2 && open.tabs === 0, JSON.stringify(open))
    assert.equal((host.callsOf('statusBar.update') as { text?: string }[]).at(-1)?.text, `PG: ${open.connected} open`)
    await worker.request('pg.browser.disconnect', { id })
    assert.deepEqual(await worker.request('pg.browser.connected'), [])
    assert.equal((await worker.request('pg.state')).connected, 0, 'disconnect closes them all')
    await worker.deactivate()
  })

  // ----- Query Tool (M5). Only temporary objects are created; they vanish when the session closes.
  type Ev = { event: string; payload?: unknown }
  const TAB = '00000000-0000-4000-8000-000000000001'

  const queryWorker = async (settings: Record<string, unknown> = {}, over: Record<string, unknown> = {}) => {
    const host = mockHost({ results: { 'secrets.protection': { status: 'os-keyring' } }, settings: settings as never })
    const worker = await mountWorker(main, { host })
    const saved = await worker.request('pg.profiles.save', { profile: profile({ name: 'query', ...over }) as never, password: live.password })
    assert.ok(saved.ok)
    return { worker, id: saved.ok ? saved.data.id : '' }
  }

  const runAndWait = async (worker: Awaited<ReturnType<typeof queryWorker>>['worker'], id: string, sqlText: string, opts: { autocommit?: boolean; baseOffset?: number; onStart?: () => void } = {}) => {
    const started = await worker.request('pg.query.run', { tabId: TAB, profileId: id, sql: sqlText, baseOffset: opts.baseOffset ?? 0, autocommit: opts.autocommit ?? true })
    assert.ok(started.ok, JSON.stringify(started))
    if (!started.ok) return { runId: '', events: [] as Record<string, unknown>[] }
    opts.onStart?.()
    const runId = started.data.runId
    const mine = () => (worker.posts as Ev[]).filter((p) => p.event === 'pg.query.event').map((p) => p.payload as Record<string, unknown>).filter((e) => e.runId === runId)
    const deadline = Date.now() + 30_000
    while (!mine().some((e) => e.kind === 'done')) {
      if (Date.now() > deadline) throw new Error('run did not finish')
      await new Promise((r) => setTimeout(r, 50))
    }
    return { runId, events: mine() }
  }

  test('live: query tool runs a script — several result sets, exact text values, notices', async () => {
    const { worker, id } = await queryWorker()
    const { runId, events } = await runAndWait(
      worker,
      id,
      `select 9223372036854775807::bigint as big, 1.50::numeric as amt, null::text as nothing, 'a;b' as s;
       do $$ begin raise notice 'hello %', 42; end $$;
       select g from generate_series(1, 3) g`
    )
    const statements = events.filter((e) => e.kind === 'statement')
    assert.equal(statements.length, 3)
    const first = statements[0]?.result as { columns: { name: string; type: string }[]; rowCount: number }
    assert.deepEqual(first.columns.map((c) => `${c.name}:${c.type}`), ['big:bigint', 'amt:numeric', 'nothing:text', 's:text'])
    const page = await worker.request('pg.query.page', { tabId: TAB, runId, index: 0, offset: 0, limit: 10 })
    assert.ok(page.ok)
    if (page.ok) assert.deepEqual(page.data.rows, [['9223372036854775807', '1.50', null, 'a;b']])
    assert.ok(statements.some((e) => (e.notices as string[]).some((n) => n.includes('hello 42'))))
    const third = await worker.request('pg.query.page', { tabId: TAB, runId, index: 2, offset: 0, limit: 10 })
    if (third.ok) assert.deepEqual(third.data.rows, [['1'], ['2'], ['3']])
    await worker.request('pg.query.close', { tabId: TAB })
    await worker.deactivate()
  })

  test('live: the row limit stops a big result early and says so', async () => {
    const { worker, id } = await queryWorker({ rowLimit: 5 })
    const { events } = await runAndWait(worker, id, 'select g from generate_series(1, 100000) g')
    const result = events.find((e) => e.kind === 'statement')?.result as { rowCount: number; truncated: boolean }
    assert.deepEqual([result.rowCount, result.truncated], [5, true])
    await worker.request('pg.query.close', { tabId: TAB })
    await worker.deactivate()
  })

  test('live: an error stops the script and points at the line and column', async () => {
    const { worker, id } = await queryWorker()
    const doc = '-- connection: x\nselect 1;\nselect nosuchcol from pg_class;\nselect 3;'
    const { events } = await runAndWait(worker, id, doc)
    assert.equal(events.filter((e) => e.kind === 'statement').length, 1, 'stops at the failing statement')
    const error = events.find((e) => e.kind === 'error') as { at: number; error: { sqlstate: string } }
    assert.equal(error.error.sqlstate, '42703')
    assert.equal(doc.slice(error.at, error.at + 9), 'nosuchcol')
    await worker.request('pg.query.close', { tabId: TAB })
    await worker.deactivate()
  })

  test('live: Stop cancels a running statement', async () => {
    const { worker, id } = await queryWorker()
    const t0 = Date.now()
    const { events } = await runAndWait(worker, id, 'select pg_sleep(10)', {
      onStart: () => void setTimeout(() => void worker.request('pg.query.cancel', { tabId: TAB }), 700)
    })
    assert.ok(Date.now() - t0 < 8000, 'cancelled well before 10 s')
    assert.equal((events.find((e) => e.kind === 'done') as { cancelled: boolean }).cancelled, true)
    await worker.request('pg.query.close', { tabId: TAB })
    await worker.deactivate()
  })

  test('live: auto-commit off opens a transaction; Rollback ends it (temp table only)', async () => {
    const { worker, id } = await queryWorker({}, { readOnly: false })
    const a = await runAndWait(worker, id, 'create temp table studio_tx_test(x int); insert into studio_tx_test values (1)', { autocommit: false })
    assert.equal((a.events.find((e) => e.kind === 'done') as { tx: string }).tx, 'active')
    const rolled = await worker.request('pg.query.tx', { tabId: TAB, action: 'rollback' })
    assert.deepEqual(rolled, { ok: true, data: { tx: 'idle' } })
    const b = await runAndWait(worker, id, 'select count(*) from pg_class where relname = $$studio_tx_test$$')
    const page = await worker.request('pg.query.page', { tabId: TAB, runId: b.runId, index: 0, offset: 0, limit: 1 })
    if (page.ok) assert.deepEqual(page.data.rows, [['0']], 'the rolled-back temp table is gone')
    await worker.request('pg.query.close', { tabId: TAB })
    await worker.deactivate()
  })

  test('live: a read-only connection refuses writes from the Query Tool', async () => {
    const { worker, id } = await queryWorker()
    const { events } = await runAndWait(worker, id, 'create temp table studio_ro_test(x int)')
    const error = events.find((e) => e.kind === 'error') as { error: { sqlstate: string } } | undefined
    assert.equal(error?.error.sqlstate, '25006')
    await worker.request('pg.query.close', { tabId: TAB })
    await worker.deactivate()
  })

  test('live: production rail — unconfirmed TRUNCATE is refused; confirmed it reaches a read-only server that refuses it', async () => {
    const { worker, id } = await queryWorker({}, { production: true, readOnly: true })
    const refused = await worker.request('pg.query.run', { tabId: TAB, profileId: id, sql: 'truncate spike.items', baseOffset: 0, autocommit: true })
    assert.equal(refused.ok, false)
    if (!refused.ok) {
      assert.equal(refused.error.code, 'confirm_required')
      assert.match(refused.error.detail ?? '', /TRUNCATE/)
    }
    const confirmed = await worker.request('pg.query.run', { tabId: TAB, profileId: id, sql: 'truncate spike.items', baseOffset: 0, autocommit: true, confirm: true })
    assert.ok(confirmed.ok, 'confirmed scripts are accepted')
    const deadline = Date.now() + 20_000
    const events = () =>
      (worker.posts as { event: string; payload?: unknown }[])
        .filter((p) => p.event === 'pg.query.event')
        .map((p) => p.payload as Record<string, unknown>)
        .filter((e) => confirmed.ok && e.runId === confirmed.data.runId)
    while (!events().some((e) => e.kind === 'done') && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50))
    const error = events().find((e) => e.kind === 'error') as { error: { sqlstate: string } } | undefined
    assert.equal(error?.error.sqlstate, '25006', 'the read-only server refused it; nothing changed')
    await worker.request('pg.query.close', { tabId: TAB })
    await worker.deactivate()
  })

  test('live: review #4 — RETURNING streams and stops at the row limit (temp table only)', async () => {
    const { worker, id } = await queryWorker({ rowLimit: 3 }, { readOnly: false })
    const { events } = await runAndWait(worker, id, 'create temp table studio_ret(x int); insert into studio_ret select generate_series(1, 50) returning x')
    const results = events.filter((e) => e.kind === 'statement').map((e) => e.result as { command: string; rowCount: number; truncated: boolean })
    assert.deepEqual(results[1], { ...results[1], command: 'INSERT', rowCount: 3, truncated: true })
    await worker.request('pg.query.close', { tabId: TAB })
    await worker.deactivate()
  })

  test('live: re-check C — CALL of a procedure that COMMITs works, and FETCH from a cursor returns rows (temp objects only)', async () => {
    const { worker, id } = await queryWorker({}, { readOnly: false })
    const proc = await runAndWait(
      worker,
      id,
      `create procedure pg_temp.studio_commit_proc() language plpgsql as $$ begin perform 1; commit; end $$;
       call pg_temp.studio_commit_proc()`
    )
    assert.equal(proc.events.filter((e) => e.kind === 'error').length, 0, JSON.stringify(proc.events.filter((e) => e.kind === 'error')))
    const fetched = await runAndWait(
      worker,
      id,
      'begin; declare studio_c cursor for select g from generate_series(1, 5) g; fetch all from studio_c; commit'
    )
    const fetch = fetched.events.filter((e) => e.kind === 'statement').map((e) => e.result as { command: string; rowCount: number })[2]
    assert.equal(fetch?.rowCount, 5)
    assert.equal((fetched.events.find((e) => e.kind === 'done') as { tx: string }).tx, 'idle')
    await worker.request('pg.query.close', { tabId: TAB })
    await worker.deactivate()
  })

  test('live: the Query Tool runs in the chosen database, and switching reconnects', async () => {
    const { worker, id } = await queryWorker()
    const dbOf = async (database?: string): Promise<string | null> => {
      const started = await worker.request('pg.query.run', {
        tabId: TAB,
        profileId: id,
        ...(database ? { database } : {}),
        sql: 'select current_database()',
        baseOffset: 0,
        autocommit: true
      })
      assert.ok(started.ok, JSON.stringify(started))
      if (!started.ok) return null
      const deadline = Date.now() + 20_000
      const done = () =>
        (worker.posts as { event: string; payload?: unknown }[]).some(
          (p) => p.event === 'pg.query.event' && (p.payload as { runId: string; kind: string }).runId === started.data.runId && (p.payload as { kind: string }).kind === 'done'
        )
      while (!done() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50))
      const page = await worker.request('pg.query.page', { tabId: TAB, runId: started.data.runId, index: 0, offset: 0, limit: 1 })
      return page.ok ? (page.data.rows[0]?.[0] ?? null) : null
    }
    assert.equal(await dbOf(), live.database, 'default: the connection’s own database')
    assert.equal(await dbOf('postgres'), 'postgres', 'switched in the same tab')
    assert.equal(await dbOf(), live.database, 'and back')
    const bad = await worker.request('pg.query.run', { tabId: TAB, profileId: id, database: 'a\nb', sql: 'select 1', baseOffset: 0, autocommit: true })
    assert.equal(bad.ok, false, 'database names are validated')
    await worker.request('pg.query.close', { tabId: TAB })
    await worker.deactivate()
  })

  test('live: a host that does not exist is host_not_found', async () => {
    const { worker } = await mount()
    const result = await worker.request('pg.profiles.test', { draft: profile({ host: 'no-such-host.invalid', auth: { kind: 'password', remember: false } }) as never, password: 'x' })
    assert.equal(result.ok, false)
    if (!result.ok) assert.equal(result.error.code, 'host_not_found')
    await worker.deactivate()
  })
}
