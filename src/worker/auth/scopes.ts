// Entra ID token scopes for PostgreSQL services, and the tenant format we accept.
import { StudioError } from '../../shared/errors.ts'
import type { EntraAuth } from '../../shared/protocol.ts'

export const SCOPE_PRESETS = {
  'azure-flexible': 'https://ossrdbms-aad.database.windows.net/.default',
  cosmos: 'https://token.postgres.cosmos.azure.com/.default'
} as const

export function scopeFor(auth: EntraAuth): string {
  if (auth.scope === 'custom') {
    if (!auth.customScope) throw new StudioError('invalid_profile', { field: 'auth.customScope' })
    return auth.customScope
  }
  return SCOPE_PRESETS[auth.scope]
}

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** A tenant is a GUID or 'organizations'; anything else is refused before it reaches a command. */
export function validTenant(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const v = value.trim()
  if (v === 'organizations' || GUID.test(v)) return v.toLowerCase()
  return null
}

export function validClientId(value: unknown): string | null {
  return typeof value === 'string' && GUID.test(value.trim()) ? value.trim().toLowerCase() : null
}

/** Reads `exp` from a JWT without trusting it for anything but cache timing. */
export function tokenExpiry(token: string): number | null {
  try {
    const payload = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')) as { exp?: unknown }
    return typeof payload.exp === 'number' ? payload.exp * 1000 : null
  } catch {
    return null
  }
}
