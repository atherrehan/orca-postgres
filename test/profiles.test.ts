import { assert, test } from 'orca/testing'
import { ProfileStore, validateDraft, type StoragePort } from '../src/worker/profiles.ts'
import { StudioError } from '../src/shared/errors.ts'
import { GOOD } from './fixtures.ts'

function field(fn: () => unknown): string | undefined {
  try {
    fn()
  } catch (error) {
    assert.ok(error instanceof StudioError)
    return error.field ?? error.code
  }
  return undefined
}

test('a good profile passes and unknown fields are dropped', () => {
  const draft = validateDraft({ ...GOOD, password: 'should-not-be-kept', extra: 1 }) as Record<string, unknown>
  assert.equal(draft.password, undefined)
  assert.equal(draft.extra, undefined)
  assert.equal(draft.host, 'db.example.com')
})

test('hosts must be plain names or addresses', () => {
  for (const host of ['localhost', '127.0.0.1', 'my-db.postgres.database.azure.com', '::1', 'fe80::1']) {
    assert.equal(field(() => validateDraft({ ...GOOD, host })), undefined, host)
  }
  for (const host of ['postgres://x', 'user@host', 'host/db', 'host:5432', 'a b', '', '-bad.com', 'x'.repeat(254)]) {
    assert.equal(field(() => validateDraft({ ...GOOD, host })), 'host', host)
  }
})

test('every field is checked', () => {
  assert.equal(field(() => validateDraft({ ...GOOD, port: 0 })), 'port')
  assert.equal(field(() => validateDraft({ ...GOOD, port: 70000 })), 'port')
  assert.equal(field(() => validateDraft({ ...GOOD, port: '5432' })), 'port')
  assert.equal(field(() => validateDraft({ ...GOOD, name: '' })), 'name')
  assert.equal(field(() => validateDraft({ ...GOOD, name: 'a\nb' })), 'name')
  assert.equal(field(() => validateDraft({ ...GOOD, database: 'x'.repeat(64) })), 'database')
  assert.equal(field(() => validateDraft({ ...GOOD, user: '' })), 'user')
  assert.equal(field(() => validateDraft({ ...GOOD, tls: { mode: 'require' } })), 'tls.mode')
  assert.equal(field(() => validateDraft({ ...GOOD, tls: { mode: 'prefer' } })), 'tls.mode')
  assert.equal(field(() => validateDraft({ ...GOOD, tls: { mode: 'disable', caPem: '-----BEGIN CERTIFICATE-----x' } })), 'tls.caPem')
  assert.equal(field(() => validateDraft({ ...GOOD, tls: { mode: 'verify-full', caPem: 'not a cert' } })), 'tls.caPem')
  assert.equal(field(() => validateDraft({ ...GOOD, color: 'pink' })), 'color')
  assert.equal(field(() => validateDraft({ ...GOOD, readOnly: 'yes' })), 'readOnly')
  assert.equal(field(() => validateDraft({ ...GOOD, auth: { kind: 'kerberos' } })), 'auth.kind')
  assert.equal(field(() => validateDraft({ ...GOOD, id: '../x' })), 'id')
})

test('review #3: Entra ID profiles cannot turn TLS off (the token is a bearer credential)', () => {
  const entra = { kind: 'entra', source: 'azure-cli', scope: 'azure-flexible' }
  assert.equal(field(() => validateDraft({ ...GOOD, auth: entra, tls: { mode: 'disable' } })), 'tls.mode')
  assert.equal(field(() => validateDraft({ ...GOOD, auth: entra, tls: { mode: 'verify-full' } })), undefined)
})

test('Entra profiles: presets, or an https custom scope ending in /.default', () => {
  const ok = validateDraft({ ...GOOD, auth: { kind: 'entra', source: 'azure-cli', scope: 'azure-flexible' } })
  assert.equal(ok.auth.kind, 'entra')
  const custom = validateDraft({
    ...GOOD,
    auth: { kind: 'entra', source: 'browser', scope: 'custom', customScope: 'https://example.net/.default' }
  })
  assert.deepEqual(custom.auth, { kind: 'entra', source: 'browser', scope: 'custom', customScope: 'https://example.net/.default' })
  for (const customScope of ['http://example.net/.default', 'https://example.net/', 'https://x/.default?y=1', '']) {
    assert.equal(
      field(() => validateDraft({ ...GOOD, auth: { kind: 'entra', source: 'browser', scope: 'custom', customScope } })),
      'auth.customScope',
      customScope
    )
  }
})

function memoryStorage(): StoragePort & { data: Map<string, unknown> } {
  const data = new Map<string, unknown>()
  return {
    data,
    get: async (key) => data.get(key) ?? null,
    set: async (key, value) => {
      data.set(key, JSON.parse(JSON.stringify(value)))
    }
  }
}

test('store: save assigns an id, lists sorted, refuses duplicate names, deletes', async () => {
  const storage = memoryStorage()
  const store = new ProfileStore(storage)
  const b = await store.save({ ...GOOD, name: 'b' })
  const a = await store.save({ ...GOOD, name: 'a' })
  assert.match(a.id, /^[0-9a-f-]{36}$/)
  assert.deepEqual((await store.list()).map((p) => p.name), ['a', 'b'])
  await assert.rejects(store.save({ ...GOOD, name: 'B' }), (e: unknown) => e instanceof StudioError && e.code === 'duplicate_name')
  const renamed = await store.save({ ...b, name: 'b2' })
  assert.equal(renamed.id, b.id)
  await store.delete(a.id)
  assert.deepEqual((await store.list()).map((p) => p.name), ['b2'])
  await assert.rejects(store.get(a.id), (e: unknown) => e instanceof StudioError && e.code === 'not_found')
})

test('store: a corrupted stored profile is skipped, never used', async () => {
  const storage = memoryStorage()
  storage.data.set('profiles', [{ ...GOOD, id: '00000000-0000-0000-0000-000000000001' }, { ...GOOD, id: '00000000-0000-0000-0000-000000000002', host: 'evil/host' }])
  assert.equal((await new ProfileStore(storage).list()).length, 1)
})

test('review #3: a profile name cannot contain a line or paragraph separator', () => {
  for (const name of ['a\u2028b', 'a\u2029b']) {
    assert.throws(() => validateDraft({ ...GOOD, name }), (e: unknown) => e instanceof StudioError && e.field === 'name')
  }
})
