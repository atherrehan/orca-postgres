import { assert, test } from 'orca/testing'
import { connectionOptions, mapError, tlsOption } from '../src/worker/db/connect.ts'
import { validateDraft } from '../src/worker/profiles.ts'
import { GOOD } from './fixtures.ts'

const profile = (over: Record<string, unknown> = {}) => ({ ...validateDraft({ ...GOOD, ...over }), id: 'x' })

test('TLS modes map to verifying options only', () => {
  assert.equal(tlsOption(profile()), 'verify-full')
  assert.equal(tlsOption(profile({ tls: { mode: 'disable' } })), false)
  const pem = '-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----'
  const full = tlsOption(profile({ tls: { mode: 'verify-full', caPem: pem } }))
  assert.deepEqual(full, { ca: pem, rejectUnauthorized: true, servername: 'db.example.com' })
  const ca = tlsOption(profile({ tls: { mode: 'verify-ca' } }))
  assert.ok(typeof ca === 'object' && ca.rejectUnauthorized === true && typeof ca.checkServerIdentity === 'function')
  for (const mode of ['verify-full', 'verify-ca', 'disable']) {
    const option = tlsOption(profile({ tls: { mode } }))
    assert.ok(!['require', 'prefer', 'allow'].includes(String(option)), mode)
  }
})

test('connection options: app name, read-only server setting, password as a function', async () => {
  const options = connectionOptions(profile({ readOnly: true }), async () => 'pw')
  assert.equal(options.connection.application_name, 'PostgreSQL Studio')
  assert.equal(options.connection.default_transaction_read_only, 'on')
  assert.equal(await options.password(), 'pw')
  assert.equal(connectionOptions(profile(), async () => 'pw').connection.default_transaction_read_only, undefined)
})

test('errors are mapped and secrets scrubbed', () => {
  const server = (code: string, message: string) => Object.assign(new Error(message), { name: 'PostgresError', code, severity: 'FATAL' })
  assert.equal(mapError(server('28P01', 'password authentication failed for user "u"')).code, 'auth_failed')
  assert.equal(mapError(server('3D000', 'database "x" does not exist')).code, 'server_error')
  assert.equal(mapError(server('3D000', 'database "x" does not exist')).sqlstate, '3D000')
  assert.equal(mapError(server('57014', 'canceling statement')).code, 'cancelled')
  assert.equal(mapError(Object.assign(new Error('getaddrinfo ENOTFOUND x'), { code: 'ENOTFOUND' })).code, 'host_not_found')
  assert.equal(mapError(Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })).code, 'connection_refused')
  assert.equal(mapError(Object.assign(new Error('write CONNECT_TIMEOUT'), { code: 'CONNECT_TIMEOUT' })).code, 'timeout')
  assert.equal(mapError(Object.assign(new Error('self-signed certificate'), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' })).code, 'tls_failed')
  assert.equal(mapError(Object.assign(new Error("Hostname/IP does not match certificate's altnames"), { code: 'ERR_TLS_CERT_ALTNAME_INVALID' })).code, 'tls_failed')
  const leaky = mapError(server('XX000', 'oops hunter2-secret here'), ['hunter2-secret'])
  assert.ok(!String(leaky.detail).includes('hunter2-secret'))
  assert.equal(mapError('weird').code, 'server_error')
})
