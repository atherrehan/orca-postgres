import { assert, test } from 'orca/testing'
import { azArgs, azCommand, azureCliToken, azWorkingDir, mapAzFailure, parseAzOutput } from '../src/worker/auth/azcli.ts'
import { scopeFor, tokenExpiry, validClientId, validTenant } from '../src/worker/auth/scopes.ts'
import { StudioError } from '../src/shared/errors.ts'

const FLEX = 'https://ossrdbms-aad.database.windows.net/.default'
const TENANT = '11111111-2222-3333-4444-555555555555'

test('az arguments are fixed; only a validated scope and tenant are added', () => {
  assert.deepEqual(azArgs(FLEX, null), ['account', 'get-access-token', '--scope', FLEX, '--output', 'json'])
  assert.deepEqual(azArgs(FLEX, TENANT).slice(-2), ['--tenant', TENANT])
  assert.deepEqual(azArgs(FLEX, 'organizations'), azArgs(FLEX, null))
  assert.deepEqual(azArgs(FLEX, 'x & del C:\\'), azArgs(FLEX, null), 'a bad tenant is dropped, never passed')
  for (const scope of ['https://x/.default & calc', 'https://x/.default"', 'http://x/.default', 'https://x/']) {
    assert.throws(() => azArgs(scope, null), (e: unknown) => e instanceof StudioError)
  }
})

test('on Windows az runs through the full path to cmd.exe, from System32, with constant switches', () => {
  assert.deepEqual(azCommand(['a', 'b'], 'win32', 'C:\\Windows'), {
    file: 'C:\\Windows\\System32\\cmd.exe',
    args: ['/d', '/s', '/c', 'az', 'a', 'b']
  })
  assert.equal(azWorkingDir('win32', 'C:\\Windows'), 'C:\\Windows\\System32', 'no planted az.cmd in the current folder')
  assert.deepEqual(azCommand(['a'], 'linux'), { file: 'az', args: ['a'] })
  assert.equal(azWorkingDir('linux'), undefined)
})

test('parses az output, preferring the POSIX expires_on', () => {
  const t = parseAzOutput(JSON.stringify({ accessToken: 'tok', expires_on: 1_900_000_000, expiresOn: '2000-01-01 00:00:00' }))
  assert.deepEqual(t, { token: 'tok', expiresAt: 1_900_000_000_000 })
  assert.throws(() => parseAzOutput('not json'), (e: unknown) => e instanceof StudioError && e.code === 'entra_failed')
  assert.throws(() => parseAzOutput('{}'), (e: unknown) => e instanceof StudioError && e.code === 'entra_failed')
})

test('az failures become clear errors', () => {
  assert.equal(mapAzFailure({ code: 'ENOENT' }).code, 'azcli_not_found')
  assert.equal(mapAzFailure({ stderr: "'az' is not recognized as an internal or external command" }).code, 'azcli_not_found')
  assert.equal(mapAzFailure({ stderr: "ERROR: Please run 'az login' to setup account." }).code, 'azcli_login_required')
  assert.equal(mapAzFailure({ stderr: 'AADSTS700082: The refresh token has expired' }).code, 'azcli_login_required')
  assert.equal(mapAzFailure({ stderr: 'Subscription not found' }).code, 'entra_failed')
})

test('azureCliToken runs the exact command and returns the token', async () => {
  const calls: { file: string; args: string[] }[] = []
  const token = await azureCliToken(FLEX, TENANT, async (file, args) => {
    calls.push({ file, args })
    return { stdout: JSON.stringify({ accessToken: 'tok', expires_on: 2_000_000_000 }), stderr: '' }
  })
  assert.equal(token.token, 'tok')
  assert.ok(calls[0]?.args.includes('--scope'))
  assert.ok(calls[0]?.args.includes(TENANT))
})

test('scopes, tenants, client ids', () => {
  assert.equal(scopeFor({ kind: 'entra', source: 'azure-cli', scope: 'azure-flexible' }), FLEX)
  assert.equal(scopeFor({ kind: 'entra', source: 'azure-cli', scope: 'cosmos' }), 'https://token.postgres.cosmos.azure.com/.default')
  assert.equal(scopeFor({ kind: 'entra', source: 'browser', scope: 'custom', customScope: 'https://a.example/.default' }), 'https://a.example/.default')
  assert.equal(validTenant(TENANT.toUpperCase()), TENANT)
  assert.equal(validTenant('organizations'), 'organizations')
  for (const bad of ['common', 'consumers', 'x', '', null]) assert.equal(validTenant(bad), null, String(bad))
  assert.equal(validClientId(TENANT), TENANT)
  assert.equal(validClientId('not-a-guid'), null)
})

test('tokenExpiry reads exp without trusting anything else', () => {
  const jwt = `x.${Buffer.from(JSON.stringify({ exp: 1_900_000_000 })).toString('base64url')}.y`
  assert.equal(tokenExpiry(jwt), 1_900_000_000_000)
  assert.equal(tokenExpiry('garbage'), null)
})
