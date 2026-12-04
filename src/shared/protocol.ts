// The panel/editor <-> worker contract, declared once and read by every side.
import type { PublicError } from './errors.ts'

export const VERSION = '0.1.0'

export type Result<T> = { ok: true; data: T } | { ok: false; error: PublicError }

export type StudioState = {
  version: string
  /** Open database sessions (Query Tool tabs plus object-browser pools). */
  connected: number
  /** How Orca protects secrets on this machine; passwords can only be remembered with os-keyring. */
  keyring: 'os-keyring' | 'unavailable' | 'unknown'
}

export const TLS_MODES = ['verify-full', 'verify-ca', 'disable'] as const
export type TlsMode = (typeof TLS_MODES)[number]

export const COLORS = ['none', 'blue', 'green', 'orange', 'red', 'purple'] as const
export type ProfileColor = (typeof COLORS)[number]

export type PasswordAuth = { kind: 'password'; remember: boolean }
export type EntraAuth = {
  kind: 'entra'
  source: 'azure-cli' | 'browser'
  scope: 'azure-flexible' | 'cosmos' | 'custom'
  customScope?: string
}
export type AuthConfig = PasswordAuth | EntraAuth

/** A saved connection. Holds no secrets: passwords live in the OS keyring, keyed by id. */
export type ConnectionProfile = {
  id: string
  name: string
  host: string
  port: number
  database: string
  user: string
  auth: AuthConfig
  tls: { mode: TlsMode; caPem?: string }
  readOnly: boolean
  production: boolean
  color: ProfileColor
}

/** What the panel sends to create or update a profile (no id when new). */
export type ProfileDraft = Omit<ConnectionProfile, 'id'> & { id?: string }

export type ProfileView = ConnectionProfile & {
  /** A password is saved in the OS keyring for this profile. */
  hasPassword: boolean
}

export type ConnectionTest = {
  serverVersion: string
  user: string
  database: string
  tls: { version: string; cipher: string } | null
  ms: number
}

/** `password`: a new password to remember (when auth.remember), null to forget it, absent to keep. */
export type SaveProfileInput = { profile: ProfileDraft; password?: string | null }

/** Test a saved profile by id, or an unsaved draft; `password` is used once and never stored. */
export type TestProfileInput = { id?: string; draft?: ProfileDraft; password?: string }

declare module 'orca' {
  interface PluginRequests {
    'pg.state': { output: StudioState }
    'pg.profiles.list': { output: ProfileView[] }
    'pg.profiles.save': { input: SaveProfileInput; output: Result<ProfileView> }
    'pg.profiles.delete': { input: { id: string }; output: Result<null> }
    'pg.profiles.test': { input: TestProfileInput; output: Result<ConnectionTest> }
    /** Starts Microsoft browser sign-in for a profile; answers the URL for the panel to open. */
    'pg.auth.signIn': { input: { id: string }; output: Result<{ url: string }> }
    /** Forgets every Microsoft account and refresh token the plugin holds. */
    'pg.auth.signOut': { output: Result<null> }
    /** Which Entra options are configured (no secrets). */
    'pg.auth.info': { output: { browserConfigured: boolean; tenant: string } }
  }
  interface PluginPanelEvents {
    /** Something changed (connections, profiles); panels and editors reload what they show. */
    'pg.changed': { reason: string }
    /** A browser sign-in finished. */
    'pg.signin': { profileId: string; ok: boolean; message?: string }
  }
}
