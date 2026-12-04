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
import { testConnection, type Driver } from './db/connect.ts'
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

export function createRuntime(orca: OrcaWorkerApi, deps: RuntimeDeps = {}): void {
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
      changed('profiles')
      return view(saved)
    })
  )

  orca.panels.handle('pg.profiles.delete', (input) =>
    settle(async () => {
      const id = typeof input?.id === 'string' ? input.id : ''
      await profiles.delete(id)
      await keys.forgetPassword(id)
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
      changed('signout')
      return null
    })
  )

  void refreshStatusBar()
  orca.log(`PostgreSQL Studio worker ${VERSION} started`)
}
