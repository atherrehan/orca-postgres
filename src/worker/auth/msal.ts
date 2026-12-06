// Browser sign-in with Microsoft (MSAL, auth code + PKCE, loopback on 127.0.0.1). MSAL's cache, which
// holds the refresh token, is persisted only in Orca's encrypted secrets. The worker cannot open a
// browser, so MSAL's "open this URL" is handed to the panel, which opens it after the person clicks.
import type { AccountInfo, Configuration, ICachePlugin, PublicClientApplication } from '@azure/msal-node'
import { StudioError } from '../../shared/errors.ts'
import type { AccessToken } from './azcli.ts'

export type MsalFactory = (config: Configuration) => PublicClientApplication

export type CacheSecrets = {
  protection(): Promise<'os-keyring' | 'unavailable' | 'unknown'>
  get(key: string): Promise<string | null>
  set(key: string, value: string): Promise<void>
  delete(key: string): Promise<void>
}

export const MSAL_CACHE_KEY = 'msal-cache'

export function secretsCachePlugin(secrets: CacheSecrets): ICachePlugin {
  return {
    async beforeCacheAccess(context) {
      const data = await secrets.get(MSAL_CACHE_KEY)
      if (data) context.tokenCache.deserialize(data)
    },
    async afterCacheAccess(context) {
      // The refresh token is only persisted when the OS keyring protects it; otherwise it stays in memory.
      if (!context.cacheHasChanged) return
      if ((await secrets.protection()) !== 'os-keyring') return
      await secrets.set(MSAL_CACHE_KEY, context.tokenCache.serialize())
    }
  }
}

const PAGE = (title: string, body: string): string =>
  `<!doctype html><meta charset="utf-8"><title>${title}</title>` +
  `<body style="font:15px system-ui;padding:40px"><h2>${title}</h2><p>${body}</p></body>`

const SUCCESS = PAGE('Signed in to PostgreSQL Studio', 'You can close this tab and return to Orca.')
const FAILURE = PAGE('Sign-in failed', 'Return to Orca and try again.')

function isInteractionRequired(error: unknown): boolean {
  const e = error as { name?: unknown; errorCode?: unknown }
  return e?.name === 'InteractionRequiredAuthError' || e?.errorCode === 'no_tokens_found' || e?.errorCode === 'interaction_required'
}

function toToken(result: { accessToken?: string; expiresOn?: Date | null } | null): AccessToken {
  if (!result?.accessToken) throw new StudioError('entra_failed', { detail: 'Microsoft returned no token.' })
  return { token: result.accessToken, expiresAt: result.expiresOn?.getTime() ?? Date.now() + 5 * 60_000 }
}

export class BrowserAuth {
  readonly #factory: MsalFactory
  readonly #cache: ICachePlugin
  readonly #secrets: CacheSecrets
  #app: { key: string; pca: PublicClientApplication } | null = null

  constructor(factory: MsalFactory, secrets: CacheSecrets) {
    this.#factory = factory
    this.#secrets = secrets
    this.#cache = secretsCachePlugin(secrets)
  }

  #pca(clientId: string | null, tenant: string): PublicClientApplication {
    if (!clientId) throw new StudioError('entra_not_configured')
    const key = `${clientId}|${tenant}`
    if (this.#app?.key !== key) {
      const pca = this.#factory({
        auth: { clientId, authority: `https://login.microsoftonline.com/${tenant}` },
        cache: { cachePlugin: this.#cache },
        system: { loggerOptions: { piiLoggingEnabled: false, loggerCallback: () => {} } }
      })
      this.#app = { key, pca }
    }
    return this.#app.pca
  }

  async #account(pca: PublicClientApplication, username: string): Promise<AccountInfo | null> {
    const accounts = await pca.getTokenCache().getAllAccounts()
    const wanted = username.toLowerCase()
    return accounts.find((a) => a.username.toLowerCase() === wanted) ?? null
  }

  /** A token from the encrypted cache, refreshed silently if needed; never opens a browser. */
  async silent(clientId: string | null, tenant: string, scope: string, username: string): Promise<AccessToken> {
    const pca = this.#pca(clientId, tenant)
    const account = await this.#account(pca, username)
    if (!account) throw new StudioError('signin_required')
    try {
      return toToken(await pca.acquireTokenSilent({ account, scopes: [scope] }))
    } catch (error) {
      if (isInteractionRequired(error)) throw new StudioError('signin_required')
      throw new StudioError('entra_failed')
    }
  }

  /** Starts a browser sign-in. `openBrowser` receives the Microsoft URL; MSAL then waits on its loopback. */
  async interactive(
    clientId: string | null,
    tenant: string,
    scope: string,
    username: string,
    openBrowser: (url: string) => Promise<void>
  ): Promise<AccessToken> {
    const pca = this.#pca(clientId, tenant)
    try {
      return toToken(
        await pca.acquireTokenInteractive({
          scopes: [scope],
          loginHint: username,
          openBrowser,
          successTemplate: SUCCESS,
          errorTemplate: FAILURE
        })
      )
    } catch (error) {
      if (error instanceof StudioError) throw error
      throw new StudioError('entra_failed', { detail: 'The browser sign-in did not complete.' })
    }
  }

  /** Forgets one account (and its refresh token), e.g. after a sign-in that should not have happened. */
  async removeAccount(username: string): Promise<void> {
    if (!this.#app) return
    const cache = this.#app.pca.getTokenCache()
    const wanted = username.toLowerCase()
    for (const account of await cache.getAllAccounts()) {
      if (account.username.toLowerCase() === wanted) await cache.removeAccount(account)
    }
  }

  /** Forgets every Microsoft account and refresh token PostgreSQL Studio holds. */
  async signOut(): Promise<void> {
    if (this.#app) {
      const cache = this.#app.pca.getTokenCache()
      for (const account of await cache.getAllAccounts()) await cache.removeAccount(account)
    }
    await this.#secrets.delete(MSAL_CACHE_KEY)
    this.#app = null
  }
}
