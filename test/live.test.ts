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
    }
    const completion = await worker.request('pg.editor.schema', { id })
    assert.ok(completion.ok, JSON.stringify(completion))
    if (completion.ok && schemas.some((n) => n.label === 'spike')) {
      assert.deepEqual(completion.data.schemas.spike?.items, ['id', 'big', 'amount', 'label'])
    }
    assert.deepEqual(await worker.request('pg.browser.connected'), [id])
    assert.equal((host.callsOf('statusBar.update') as { text?: string }[]).at(-1)?.text, 'PG: 1 connected')
    await worker.request('pg.browser.disconnect', { id })
    assert.deepEqual(await worker.request('pg.browser.connected'), [])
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
