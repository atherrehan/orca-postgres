// Connection profiles: strict validation, then storage in the plugin's own storage (storage:own).
// Profiles hold no secrets. Anything not on the allow-list below is dropped, not stored.
import { randomUUID } from 'node:crypto'
import { StudioError } from '../shared/errors.ts'
import {
  COLORS,
  TLS_MODES,
  type AuthConfig,
  type ConnectionProfile,
  type ProfileDraft
} from '../shared/protocol.ts'

const STORAGE_KEY = 'profiles'
const MAX_PROFILES = 200
const MAX_CA_BYTES = 64 * 1024
// Control characters, plus the Unicode line and paragraph separators (a name must stay one line).
const CONTROL = /[\u0000-\u001f\u007f\u{2028}\u{2029}]/u
const HOSTNAME = /^(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*\.?$/
const IPV4 = /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)$/
const IPV6 = /^[0-9A-Fa-f:.]{2,45}$/
const SCOPE = /^https:\/\/[A-Za-z0-9.-]+(?::\d{1,5})?(?:\/[A-Za-z0-9._~-]+)*\/\.default$/

type Record_ = Record<string, unknown>

function bad(field: string, detail?: string): never {
  throw new StudioError('invalid_profile', detail === undefined ? { field } : { field, detail })
}

function text(input: Record_, field: string, max: number): string {
  const value = input[field]
  if (typeof value !== 'string') bad(field)
  const trimmed = value.trim()
  if (trimmed === '' || trimmed.length > max || CONTROL.test(trimmed)) bad(field)
  return trimmed
}

function bool(input: Record_, field: string): boolean {
  const value = input[field]
  if (typeof value !== 'boolean') bad(field)
  return value
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], field: string): T {
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) bad(field)
  return value as T
}

function host(input: Record_): string {
  const value = text(input, 'host', 253)
  if (HOSTNAME.test(value) || IPV4.test(value) || (value.includes(':') && IPV6.test(value))) return value
  bad('host', 'Use a host name or IP address only, without a scheme, path, user or port.')
}

function port(input: Record_): number {
  const value = input.port
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 65535) bad('port')
  return value
}

function auth(input: Record_): AuthConfig {
  const value = input.auth
  if (value === null || typeof value !== 'object') bad('auth')
  const a = value as Record_
  if (a.kind === 'password') return { kind: 'password', remember: bool(a, 'remember') }
  if (a.kind === 'entra') {
    const source = oneOf(a.source, ['azure-cli', 'browser'] as const, 'auth.source')
    const scope = oneOf(a.scope, ['azure-flexible', 'cosmos', 'custom'] as const, 'auth.scope')
    if (scope !== 'custom') return { kind: 'entra', source, scope }
    const customScope = typeof a.customScope === 'string' ? a.customScope.trim() : ''
    if (!SCOPE.test(customScope) || customScope.length > 256) bad('auth.customScope', 'Use an https scope ending in /.default.')
    return { kind: 'entra', source, scope, customScope }
  }
  bad('auth.kind')
}

function tls(input: Record_): ConnectionProfile['tls'] {
  const value = input.tls
  if (value === null || typeof value !== 'object') bad('tls')
  const t = value as Record_
  const mode = oneOf(t.mode, TLS_MODES, 'tls.mode')
  if (t.caPem === undefined || t.caPem === null || t.caPem === '') return { mode }
  if (mode === 'disable') bad('tls.caPem', 'A CA certificate needs TLS turned on.')
  if (typeof t.caPem !== 'string' || t.caPem.length > MAX_CA_BYTES || !t.caPem.includes('-----BEGIN CERTIFICATE-----')) {
    bad('tls.caPem', 'Paste one or more PEM certificates (-----BEGIN CERTIFICATE-----).')
  }
  return { mode, caPem: t.caPem.trim() }
}

/** Validates untrusted input from the panel and returns a clean draft with only known fields. */
export function validateDraft(input: unknown): ProfileDraft {
  if (input === null || typeof input !== 'object') bad('profile')
  const p = input as Record_
  const draft: ProfileDraft = {
    name: text(p, 'name', 64),
    host: host(p),
    port: port(p),
    database: text(p, 'database', 63),
    user: text(p, 'user', 128),
    auth: auth(p),
    tls: tls(p),
    readOnly: bool(p, 'readOnly'),
    production: bool(p, 'production'),
    color: oneOf(p.color, COLORS, 'color')
  }
  // An Entra token is a bearer credential for every server the person can reach: never send it in clear.
  if (draft.auth.kind === 'entra' && draft.tls.mode === 'disable') bad('tls.mode', 'Microsoft Entra ID sign-in needs TLS.')
  if (p.id !== undefined) {
    if (typeof p.id !== 'string' || !/^[0-9a-f-]{36}$/.test(p.id)) bad('id')
    draft.id = p.id
  }
  return draft
}

/** The slice of Orca storage the store needs, so tests can stand in for it. */
export type StoragePort = {
  get(key: string): Promise<unknown>
  set(key: string, value: unknown): Promise<void>
}

export class ProfileStore {
  readonly #storage: StoragePort

  constructor(storage: StoragePort) {
    this.#storage = storage
  }

  async list(): Promise<ConnectionProfile[]> {
    const raw = await this.#storage.get(STORAGE_KEY)
    if (!Array.isArray(raw)) return []
    const out: ConnectionProfile[] = []
    for (const item of raw) {
      try {
        const draft = validateDraft(item)
        if (draft.id) out.push({ ...draft, id: draft.id })
      } catch {
        // A stored profile that no longer validates is skipped, never used.
      }
    }
    return out.sort((a, b) => a.name.localeCompare(b.name))
  }

  async get(id: string): Promise<ConnectionProfile> {
    const found = (await this.list()).find((p) => p.id === id)
    if (!found) throw new StudioError('not_found')
    return found
  }

  async save(input: unknown): Promise<ConnectionProfile> {
    const draft = validateDraft(input)
    const all = await this.list()
    if (draft.id && !all.some((p) => p.id === draft.id)) throw new StudioError('not_found')
    const clash = all.find((p) => p.name.toLowerCase() === draft.name.toLowerCase() && p.id !== draft.id)
    if (clash) throw new StudioError('duplicate_name', { field: 'name' })
    if (!draft.id && all.length >= MAX_PROFILES) bad('profile', `At most ${MAX_PROFILES} connections.`)
    const profile: ConnectionProfile = { ...draft, id: draft.id ?? randomUUID() }
    const next = [...all.filter((p) => p.id !== profile.id), profile]
    await this.#storage.set(STORAGE_KEY, next)
    return profile
  }

  async delete(id: string): Promise<void> {
    const all = await this.list()
    if (!all.some((p) => p.id === id)) throw new StudioError('not_found')
    await this.#storage.set(STORAGE_KEY, all.filter((p) => p.id !== id))
  }
}
