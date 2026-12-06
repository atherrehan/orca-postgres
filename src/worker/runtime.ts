// Wires the worker together. main.ts calls createRuntime with Orca's real API; tests pass fakes.
import type { OrcaWorkerApi } from 'orca/worker'
import { StudioError, toPublicError } from '../shared/errors.ts'
import {
  VERSION,
  type ConnectionProfile,
  type ConnectionTest,
  type ProfileView,
  type Result,
  type StudioState
} from '../shared/protocol.ts'
import type { CliTokenFn } from './auth/entra.ts'
import { TokenService } from './auth/entra.ts'
import { BrowserAuth, type MsalFactory } from './auth/msal.ts'
import { children, completionSchema, databaseOf, validateRef } from './db/catalog.ts'
import { mapError, testConnection, type Driver } from './db/connect.ts'
import { Pools } from './db/pools.ts'
import { KeyStore, type SecretsPort } from './keystore.ts'
import { ProfileStore, validateDraft } from './profiles.ts'

export type RuntimeDeps = {
  /** postgres.js; main.ts passes the real one, tests pass nothing or a fake. */
  driver?: Driver
  /** MSAL's PublicClientApplication factory; main.ts passes the real one. */
  msal?: MsalFactory
  /** Replaces the Azure CLI token call (unit tests). */
  cliToken?: CliTokenFn
  /** Replaces the connection test entirely (unit tests). */
  testConnection?: (profile: ConnectionProfile, password: string) => Promise<ConnectionTest>
}

export function statusText(connected: number): string {
  return `PG: ${connected} connected`
}

/** True when an edit would send credentials to a different server or as a different user. */
export function destinationChanged(
  before: Pick<ConnectionProfile, 'host' | 'port' | 'user'>,
  after: Pick<ConnectionProfile, 'host' | 'port' | 'user'>
): boolean {
  return (
    before.host.toLowerCase() !== after.host.toLowerCase() || before.port !== after.port || before.user !== after.user
  )
}

async function settle<T>(task: () => Promise<T>): Promise<Result<T>> {
  try {
    return { ok: true, data: await task() }
  } catch (error) {
    return { ok: false, error: toPublicError(error) }
  }
}

function secretsPort(orca: OrcaWorkerApi): SecretsPort {
  const granted = (): boolean => orca.grantedCapabilities.includes('secrets:own')
  return {
    async protection() {
      if (!granted()) return 'unavailable'
      try {
        return (await orca.host.call('secrets.protection')).status
      } catch {
        return 'unknown'
      }
    },
    get: async (key) => (granted() ? orca.secrets.get(key) : null),
    set: async (key, value) => {
      if (!granted()) throw new StudioError('keyring_unavailable')
      await orca.secrets.set(key, value)
    },
    delete: async (key) => {
      if (granted()) await orca.secrets.delete(key)
    }
  }
}

export type Runtime = { close(): Promise<void> }

export function createRuntime(orca: OrcaWorkerApi, deps: RuntimeDeps = {}): Runtime {
  const runTest =
    deps.testConnection ??
    ((profile: ConnectionProfile, password: string): Promise<ConnectionTest> => {
      if (!deps.driver) throw new StudioError('internal')
      return testConnection(deps.driver, profile, password)
    })
  const secrets = secretsPort(orca)
  const keys = new KeyStore(secrets)
  const tokens = new TokenService({
    settings: async () =>
      orca.grantedCapabilities.includes('settings:own') ? ((await orca.settings.get()) as Record<string, unknown>) : {},
    ...(deps.cliToken ? { cli: deps.cliToken } : {}),
    browser: deps.msal ? new BrowserAuth(deps.msal, secrets) : null
  })
  const profiles = new ProfileStore({
    get: (key) => orca.storage.get(key),
    set: (key, value) => orca.storage.set(key, value as never)
  })
  const state = { connected: 0 }
  const pools = deps.driver
    ? new Pools(deps.driver, (count) => {
        state.connected = count
        void refreshStatusBar()
        changed('connections')
      })
    : null
  /** Passwords typed for "ask each time" profiles, kept in memory for the open session only. */
  const sessionPasswords = new Map<string, string>()
  const closeProfile = async (id: string): Promise<void> => {
    sessionPasswords.delete(id)
    await pools?.closeProfile(id)
  }

  const view = async (profile: ConnectionProfile): Promise<ProfileView> => ({
    ...profile,
    hasPassword: profile.auth.kind === 'password' && (await keys.hasPassword(profile.id))
  })
  const changed = (reason: string): void => orca.panels.post('pg.changed', { reason })

  const refreshStatusBar = async (): Promise<void> => {
    try {
      await orca.host.call('statusBar.update', {
        id: 'connections',
        text: statusText(state.connected),
        tone: state.connected > 0 ? 'success' : 'neutral',
        tooltip: `PostgreSQL Studio ${VERSION}`
      })
    } catch {
      // Desktop only.
    }
  }

  /**
   * The secret for one connection attempt: an Entra access token, or a password given now or
   * remembered in the keyring. Never returned to the panel.
   */
  const passwordFor = async (profile: ConnectionProfile, given: unknown): Promise<string> => {
    if (profile.auth.kind === 'entra') return tokens.token(profile)
    if (typeof given === 'string' && given !== '') return given
    const saved = profile.id ? await keys.password(profile.id) : null
    if (saved === null) throw new StudioError('password_required')
    return saved
  }

  orca.panels.handle('pg.state', async (): Promise<StudioState> => ({
    version: VERSION,
    connected: state.connected,
    keyring: await keys.protection()
  }))

  orca.panels.handle('pg.profiles.list', async () => Promise.all((await profiles.list()).map(view)))

  orca.panels.handle('pg.profiles.save', (input) =>
    settle(async () => {
      const draft = validateDraft(input?.profile)
      const remember = draft.auth.kind === 'password' && draft.auth.remember
      const newPassword = input?.password
      // Check the keyring before writing anything, so a failed save leaves no half state.
      if (remember && typeof newPassword === 'string') {
        if ((await keys.protection()) !== 'os-keyring') throw new StudioError('keyring_unavailable')
      }
      // Pointing a profile at another server or user drops its remembered password, so it is never
      // sent somewhere it was not saved for.
      const before = draft.id ? await profiles.get(draft.id) : null
      const moved = before !== null && destinationChanged(before, draft)
      const saved = await profiles.save(draft)
      if (!remember || newPassword === null || (moved && typeof newPassword !== 'string')) {
        await keys.forgetPassword(saved.id)
      }
      else if (typeof newPassword === 'string') await keys.savePassword(saved.id, newPassword)
      // Settings changed: open connections reconnect with the new ones next time.
      await closeProfile(saved.id)
      changed('profiles')
      return view(saved)
    })
  )

  orca.panels.handle('pg.profiles.delete', (input) =>
    settle(async () => {
      const id = typeof input?.id === 'string' ? input.id : ''
      await profiles.delete(id)
      await keys.forgetPassword(id)
      await closeProfile(id)
      changed('profiles')
      return null
    })
  )

  orca.panels.handle('pg.profiles.test', (input) =>
    settle(async () => {
      let profile: ConnectionProfile
      const given = input?.password
      if (typeof input?.id === 'string') profile = await profiles.get(input.id)
      else {
        const draft = validateDraft(input?.draft)
        profile = { ...draft, id: draft.id ?? '' }
        // A remembered password is only ever sent to the server it was saved for. If an edit
        // changes where it would go, the person has to type it again.
        if (draft.id && draft.auth.kind === 'password' && typeof given !== 'string') {
          const saved = await profiles.get(draft.id)
          if (destinationChanged(saved, draft)) {
            throw new StudioError('password_required', {
              detail: 'The server or user changed, so the saved password is not sent. Enter it to test.'
            })
          }
        }
      }
      const password = await passwordFor(profile, given)
      return runTest(profile, password)
    })
  )

  orca.panels.handle('pg.auth.info', async () => {
    const { clientId, tenant } = await tokens.entraSettings()
    return { browserConfigured: clientId !== null && deps.msal !== undefined, tenant }
  })

  orca.panels.handle('pg.auth.signIn', (input) =>
    settle(async () => {
      const profile = await profiles.get(typeof input?.id === 'string' ? input.id : '')
      const url = await tokens.startBrowserSignIn(profile, (outcome) => {
        orca.panels.post('pg.signin', outcome.message === undefined ? { profileId: outcome.profileId, ok: outcome.ok } : outcome)
        orca.log(`Microsoft sign-in ${outcome.ok ? 'completed' : 'failed'}`)
      })
      return { url }
    })
  )

  orca.panels.handle('pg.auth.signOut', () =>
    settle(async () => {
      await tokens.signOut()
      for (const p of await profiles.list()) {
        if (p.auth.kind === 'entra' && p.auth.source === 'browser') await closeProfile(p.id)
      }
      changed('signout')
      return null
    })
  )

  const openPool = async (profileId: unknown, database: string | null, given?: unknown) => {
    if (!pools) throw new StudioError('internal')
    const profile = await profiles.get(typeof profileId === 'string' ? profileId : '')
    if (typeof given === 'string' && given !== '') sessionPasswords.set(profile.id, given)
    const secret = (): Promise<string> => passwordFor(profile, sessionPasswords.get(profile.id))
    // Fail early (and without a network round trip) when a password is needed but missing.
    await secret()
    return { profile, sql: await pools.get(profile, database ?? profile.database, secret) }
  }

  orca.panels.handle('pg.browser.connect', (input) =>
    settle(async () => {
      try {
        const { sql } = await openPool(input?.id, null, input?.password)
        const [row] = await sql`select version() as v`
        return { serverVersion: String(row?.v ?? '').split(',')[0] ?? '' }
      } catch (error) {
        if (error instanceof StudioError && error.code === 'auth_failed' && typeof input?.id === 'string') {
          sessionPasswords.delete(input.id)
        }
        throw error
      }
    })
  )

  orca.panels.handle('pg.browser.disconnect', (input) =>
    settle(async () => {
      if (typeof input?.id === 'string') await closeProfile(input.id)
      return null
    })
  )

  orca.panels.handle('pg.browser.connected', () => pools?.profiles() ?? [])

  orca.panels.handle('pg.browser.children', (input) =>
    settle(async () => {
      const ref = validateRef(input?.ref)
      const { sql } = await openPool(input?.id, databaseOf(ref))
      try {
        return await children(sql, ref)
      } catch (error) {
        throw mapError(error)
      }
    })
  )

  orca.panels.handle('pg.editor.schema', (input) =>
    settle(async () => {
      const { profile, sql } = await openPool(input?.id, null)
      try {
        return await completionSchema(sql, profile.database)
      } catch (error) {
        throw mapError(error)
      }
    })
  )

  void refreshStatusBar()
  orca.log(`PostgreSQL Studio worker ${VERSION} started`)

  return {
    async close() {
      sessionPasswords.clear()
      await pools?.closeAll()
    }
  }
}
