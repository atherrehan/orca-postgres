// Entra ID access tokens for connections: from the Azure CLI or from browser sign-in (MSAL).
// Tokens are kept in memory only, and reused until five minutes before they expire. A token is the
// connection's password; postgres.js asks for it on every new connection, so refresh is automatic.
import { StudioError } from '../../shared/errors.ts'
import type { ConnectionProfile, EntraAuth } from '../../shared/protocol.ts'
import { azureCliToken, type AccessToken } from './azcli.ts'
import type { BrowserAuth } from './msal.ts'
import { scopeFor, validClientId, validTenant } from './scopes.ts'

const REFRESH_MARGIN_MS = 5 * 60_000
const URL_WAIT_MS = 30_000

export type EntraSettings = { clientId: string | null; tenant: string }
export type CliTokenFn = typeof azureCliToken

export type SignInOutcome = { profileId: string; ok: boolean; message?: string }

export class TokenService {
  readonly #settings: () => Promise<Record<string, unknown>>
  readonly #cli: CliTokenFn
  readonly #browser: BrowserAuth | null
  readonly #now: () => number
  readonly #cache = new Map<string, AccessToken>()

  constructor(options: {
    settings: () => Promise<Record<string, unknown>>
    cli?: CliTokenFn
    browser: BrowserAuth | null
    now?: () => number
  }) {
    this.#settings = options.settings
    this.#cli = options.cli ?? azureCliToken
    this.#browser = options.browser
    this.#now = options.now ?? Date.now
  }

  async entraSettings(): Promise<EntraSettings> {
    const s = await this.#settings().catch(() => ({}) as Record<string, unknown>)
    return { clientId: validClientId(s.entraClientId), tenant: validTenant(s.entraTenant) ?? 'organizations' }
  }

  #key(profile: ConnectionProfile, scope: string, tenant: string): string {
    const auth = profile.auth as EntraAuth
    return `${auth.source}|${tenant}|${scope}|${profile.user.toLowerCase()}`
  }

  /** The current token for an Entra profile: cached, refreshed silently, never interactive. */
  async token(profile: ConnectionProfile): Promise<string> {
    if (profile.auth.kind !== 'entra') throw new StudioError('internal')
    const scope = scopeFor(profile.auth)
    const { clientId, tenant } = await this.entraSettings()
    const key = this.#key(profile, scope, tenant)
    const cached = this.#cache.get(key)
    if (cached && cached.expiresAt - this.#now() > REFRESH_MARGIN_MS) return cached.token

    let fresh: AccessToken
    if (profile.auth.source === 'azure-cli') fresh = await this.#cli(scope, tenant === 'organizations' ? null : tenant)
    else {
      if (!this.#browser) throw new StudioError('entra_not_configured')
      fresh = await this.#browser.silent(clientId, tenant, scope, profile.user)
    }
    this.#cache.set(key, fresh)
    return fresh.token
  }

  /**
   * Starts a browser sign-in for a profile. Resolves with the Microsoft URL as soon as MSAL produces
   * it; the sign-in itself finishes later and is reported through `onDone`.
   */
  async startBrowserSignIn(profile: ConnectionProfile, onDone: (outcome: SignInOutcome) => void): Promise<string> {
    if (profile.auth.kind !== 'entra' || profile.auth.source !== 'browser') throw new StudioError('invalid_profile', { field: 'auth.source' })
    if (!this.#browser) throw new StudioError('entra_not_configured')
    const browser = this.#browser
    const scope = scopeFor(profile.auth)
    const { clientId, tenant } = await this.entraSettings()
    if (!clientId) throw new StudioError('entra_not_configured')

    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new StudioError('entra_failed', { detail: 'Microsoft sign-in did not start.' })), URL_WAIT_MS)
      let refused = false
      browser
        .interactive(clientId, tenant, scope, profile.user, async (url) => {
          clearTimeout(timer)
          if (!url.startsWith('https://login.microsoftonline.com/')) {
            refused = true
            reject(new StudioError('entra_failed', { detail: 'Unexpected sign-in address.' }))
            return
          }
          resolve(url)
        })
        .then((token) => {
          // A sign-in whose address was refused is discarded even if it somehow completes: its account
          // (and refresh token) is removed from MSAL's cache too, so it can never be used silently.
          if (refused) {
            void browser.removeAccount(profile.user).catch(() => {})
            return
          }
          this.#cache.set(this.#key(profile, scope, tenant), token)
          onDone({ profileId: profile.id, ok: true })
        })
        .catch((error: unknown) => {
          clearTimeout(timer)
          const message = error instanceof StudioError ? error.message : 'Sign-in failed.'
          reject(error instanceof StudioError ? error : new StudioError('entra_failed'))
          onDone({ profileId: profile.id, ok: false, message })
        })
    })
  }

  async signOut(): Promise<void> {
    this.#cache.clear()
    await this.#browser?.signOut()
  }

  clear(): void {
    this.#cache.clear()
  }
}
