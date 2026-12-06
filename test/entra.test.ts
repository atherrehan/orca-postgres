import { assert, test } from 'orca/testing'
import type { Configuration, PublicClientApplication } from '@azure/msal-node'
import { TokenService } from '../src/worker/auth/entra.ts'
import { BrowserAuth, MSAL_CACHE_KEY, secretsCachePlugin, type CacheSecrets } from '../src/worker/auth/msal.ts'
import { StudioError } from '../src/shared/errors.ts'
import type { ConnectionProfile } from '../src/shared/protocol.ts'

const CLIENT = '11111111-2222-3333-4444-555555555555'

const profile = (source: 'azure-cli' | 'browser', user = 'Person@Example.com'): ConnectionProfile => ({
  id: 'p1',
  name: 'entra',
  host: 'db.example.com',
  port: 5432,
  database: 'app',
  user,
  auth: { kind: 'entra', source, scope: 'azure-flexible' },
  tls: { mode: 'verify-full' },
  readOnly: false,
  production: false,
  color: 'none'
})

function memorySecrets(protection: 'os-keyring' | 'unavailable' = 'os-keyring'): CacheSecrets & { data: Map<string, string> } {
  const data = new Map<string, string>()
  return {
    data,
    protection: async () => protection,
    get: async (k) => data.get(k) ?? null,
    set: async (k, v) => {
      data.set(k, v)
    },
    delete: async (k) => {
      data.delete(k)
    }
  }
}

/** A stand-in for MSAL's PublicClientApplication with just what BrowserAuth uses. */
function fakeMsal(options: { accounts?: { username: string }[]; silentFails?: boolean; url?: string } = {}) {
  const seen: { config?: Configuration; interactive?: Record<string, unknown> } = {}
  const accounts = [...(options.accounts ?? [])]
  const factory = (config: Configuration) => {
    seen.config = config
    return {
      getTokenCache: () => ({
        getAllAccounts: async () => accounts,
        removeAccount: async (a: { username: string }) => {
          accounts.splice(accounts.indexOf(a), 1)
        }
      }),
      acquireTokenSilent: async () => {
        if (options.silentFails) throw Object.assign(new Error('x'), { name: 'InteractionRequiredAuthError' })
        return { accessToken: 'silent-token', expiresOn: new Date(Date.now() + 3600_000) }
      },
      acquireTokenInteractive: async (req: Record<string, unknown> & { openBrowser: (u: string) => Promise<void> }) => {
        seen.interactive = req
        await req.openBrowser(options.url ?? 'https://login.microsoftonline.com/organizations/oauth2/v2.0/authorize?x=1')
        return { accessToken: 'interactive-token', expiresOn: new Date(Date.now() + 3600_000) }
      }
    } as unknown as PublicClientApplication
  }
  return { factory, seen, accounts }
}

test('Azure CLI tokens are cached in memory until five minutes before expiry', async () => {
  let now = 1_000_000
  let calls = 0
  const service = new TokenService({
    settings: async () => ({}),
    browser: null,
    now: () => now,
    cli: async () => {
      calls++
      return { token: `tok-${calls}`, expiresAt: now + 30 * 60_000 }
    }
  })
  assert.equal(await service.token(profile('azure-cli')), 'tok-1')
  assert.equal(await service.token(profile('azure-cli')), 'tok-1')
  now += 26 * 60_000
  assert.equal(await service.token(profile('azure-cli')), 'tok-2', 'refreshed inside the 5-minute margin')
})

test('Azure CLI gets the tenant from settings only when it is a GUID', async () => {
  const tenants: (string | null)[] = []
  const make = (entraTenant: string) =>
    new TokenService({
      settings: async () => ({ entraTenant }),
      browser: null,
      cli: async (_scope, tenant) => {
        tenants.push(tenant)
        return { token: 't', expiresAt: Date.now() + 3600_000 }
      }
    })
  await make(CLIENT).token(profile('azure-cli'))
  await make('organizations').token(profile('azure-cli'))
  await make('evil; rm -rf').token(profile('azure-cli'))
  assert.deepEqual(tenants, [CLIENT, null, null])
})

test('browser profiles without a client id say what is missing', async () => {
  const { factory } = fakeMsal()
  const service = new TokenService({ settings: async () => ({}), browser: new BrowserAuth(factory, memorySecrets()) })
  await assert.rejects(service.token(profile('browser')), (e: unknown) => e instanceof StudioError && e.code === 'entra_not_configured')
})

test('silent browser tokens need a matching signed-in account', async () => {
  const none = fakeMsal()
  const s1 = new TokenService({ settings: async () => ({ entraClientId: CLIENT }), browser: new BrowserAuth(none.factory, memorySecrets()) })
  await assert.rejects(s1.token(profile('browser')), (e: unknown) => e instanceof StudioError && e.code === 'signin_required')

  const match = fakeMsal({ accounts: [{ username: 'person@example.com' }] })
  const s2 = new TokenService({ settings: async () => ({ entraClientId: CLIENT }), browser: new BrowserAuth(match.factory, memorySecrets()) })
  assert.equal(await s2.token(profile('browser')), 'silent-token')
  assert.equal(match.seen.config?.auth.authority, 'https://login.microsoftonline.com/organizations')
  assert.equal(match.seen.config?.system?.loggerOptions?.piiLoggingEnabled, false)

  const expired = fakeMsal({ accounts: [{ username: 'person@example.com' }], silentFails: true })
  const s3 = new TokenService({ settings: async () => ({ entraClientId: CLIENT }), browser: new BrowserAuth(expired.factory, memorySecrets()) })
  await assert.rejects(s3.token(profile('browser')), (e: unknown) => e instanceof StudioError && e.code === 'signin_required')
})

test('browser sign-in hands over the Microsoft URL, then reports completion', async () => {
  const msal = fakeMsal()
  const service = new TokenService({ settings: async () => ({ entraClientId: CLIENT }), browser: new BrowserAuth(msal.factory, memorySecrets()) })
  const done: { ok: boolean }[] = []
  const url = await service.startBrowserSignIn(profile('browser'), (o) => done.push(o))
  assert.match(url, /^https:\/\/login\.microsoftonline\.com\//)
  await new Promise((r) => setTimeout(r, 10))
  assert.deepEqual(done, [{ profileId: 'p1', ok: true }])
  assert.equal(msal.seen.interactive?.loginHint, 'Person@Example.com')
  assert.deepEqual(msal.seen.interactive?.scopes, ['https://ossrdbms-aad.database.windows.net/.default'])
})

test('a sign-in URL that is not Microsoft is refused, and its account is removed if it completes anyway', async () => {
  const msal = fakeMsal({ url: 'https://evil.example/login', accounts: [{ username: 'person@example.com' }] })
  const done: unknown[] = []
  const service = new TokenService({ settings: async () => ({ entraClientId: CLIENT }), browser: new BrowserAuth(msal.factory, memorySecrets()) })
  await assert.rejects(service.startBrowserSignIn(profile('browser'), (o) => done.push(o)), (e: unknown) => e instanceof StudioError && e.code === 'entra_failed')
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(msal.accounts.length, 0, 're-check #9: the refused sign-in leaves no account behind')
  assert.deepEqual(done, [], 'no success is reported')
})

test('MSAL cache is stored only in encrypted secrets, and sign-out deletes it', async () => {
  const secrets = memorySecrets()
  const plugin = secretsCachePlugin(secrets)
  const cache = { serialize: () => '{"refresh":"r"}', deserialize: (d: string) => (loaded = d) }
  let loaded = ''
  await plugin.afterCacheAccess({ cacheHasChanged: true, tokenCache: cache } as never)
  assert.equal(secrets.data.get(MSAL_CACHE_KEY), '{"refresh":"r"}')
  await plugin.beforeCacheAccess({ tokenCache: cache } as never)
  assert.equal(loaded, '{"refresh":"r"}')

  const unprotected = memorySecrets('unavailable')
  await secretsCachePlugin(unprotected).afterCacheAccess({ cacheHasChanged: true, tokenCache: cache } as never)
  assert.equal(unprotected.data.size, 0, 'without the OS keyring the refresh token stays in memory only')

  const msal = fakeMsal({ accounts: [{ username: 'person@example.com' }] })
  const auth = new BrowserAuth(msal.factory, secrets)
  await auth.silent(CLIENT, 'organizations', 'https://ossrdbms-aad.database.windows.net/.default', 'person@example.com')
  await auth.signOut()
  assert.equal(secrets.data.has(MSAL_CACHE_KEY), false)
  assert.equal(msal.accounts.length, 0)
})
