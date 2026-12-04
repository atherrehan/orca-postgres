// Display helpers shared by the panel views.
import type { PublicError } from '../shared/errors.ts'
import type { ConnectionTest, ProfileView } from '../shared/protocol.ts'

export function target(p: Pick<ProfileView, 'user' | 'host' | 'port' | 'database'>): string {
  return `${p.user}@${p.host}:${p.port}/${p.database}`
}

export function describeTest(t: ConnectionTest): string {
  const tls = t.tls ? `${t.tls.version}` : 'no TLS'
  return `Connected as ${t.user} to ${t.database} · ${t.serverVersion} · ${tls} · ${t.ms} ms`
}

export function describeError(e: PublicError): string {
  const parts = [e.message]
  if (e.detail) parts.push(e.detail)
  if (e.sqlstate) parts.push(`(SQLSTATE ${e.sqlstate})`)
  return parts.join(' ')
}
