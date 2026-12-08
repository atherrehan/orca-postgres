// Turning a profile into a postgres.js connection, and its errors into StudioErrors.
// TLS: 'verify-full' checks the certificate chain AND the host name; 'verify-ca' checks the chain
// only; 'disable' is plain TCP and only ever set deliberately. postgres.js's require/prefer/allow
// modes (encryption without verification, or silent fallback) are never used.
import type postgres from 'postgres'
import { StudioError } from '../../shared/errors.ts'
import type { ConnectionProfile, ConnectionTest } from '../../shared/protocol.ts'
import type { ConnectionHooks } from './live.ts'

export type PasswordSource = () => Promise<string>
/** The postgres.js factory. Passed in (not imported) so unbundled tests never load the package. */
export type Driver = typeof postgres
export type TlsOption = false | 'verify-full' | { ca?: string; rejectUnauthorized: true; servername?: string; checkServerIdentity?: () => undefined }

export const APPLICATION_NAME = 'PostgreSQL Studio'

export function tlsOption(profile: Pick<ConnectionProfile, 'host' | 'tls'>): TlsOption {
  const { mode, caPem } = profile.tls
  if (mode === 'disable') return false
  if (mode === 'verify-full') {
    return caPem ? { ca: caPem, rejectUnauthorized: true, servername: profile.host } : 'verify-full'
  }
  // verify-ca: the chain must be trusted (your CA, or the system's), the host name is not checked.
  return caPem
    ? { ca: caPem, rejectUnauthorized: true, checkServerIdentity: () => undefined }
    : { rejectUnauthorized: true, checkServerIdentity: () => undefined }
}

export function connectionOptions(profile: ConnectionProfile, password: PasswordSource, max = 1, hooks?: ConnectionHooks) {
  const params: Record<string, string> = { application_name: APPLICATION_NAME }
  if (profile.readOnly) params.default_transaction_read_only = 'on'
  return {
    host: profile.host,
    port: profile.port,
    database: profile.database,
    username: profile.user,
    password,
    ssl: tlsOption(profile),
    max,
    idle_timeout: 60,
    connect_timeout: 15,
    max_lifetime: 30 * 60,
    connection: params,
    onnotice: (_notice: { severity?: string; message?: string }) => {},
    // Only the connection number is used: never the query text or its parameters.
    ...(hooks ? { debug: (connection: number) => hooks.debug(connection), onclose: (connection: number) => hooks.onclose(connection) } : {})
  }
}

const TLS_CODE = /CERT|SELF_SIGNED|UNABLE_TO_VERIFY|ERR_TLS|ERR_SSL|HOSTNAME|ALTNAME/i

/** Maps driver, network and server errors to StudioErrors. `secrets` are scrubbed from details. */
export function mapError(error: unknown, secrets: readonly string[] = []): StudioError {
  if (error instanceof StudioError) return error
  const e = (error ?? {}) as { code?: unknown; message?: unknown; name?: unknown; severity?: unknown }
  const code = typeof e.code === 'string' ? e.code : ''
  let message = typeof e.message === 'string' ? e.message : ''
  for (const secret of secrets) if (secret && secret.length >= 4) message = message.split(secret).join('[redacted]')
  const detail = message.slice(0, 500)

  const fromServer = e.name === 'PostgresError' || typeof e.severity === 'string'
  if (fromServer) {
    if (code === '28P01' || code === '28000') return new StudioError('auth_failed', { sqlstate: code, detail })
    if (code === '57014') return new StudioError('cancelled', { sqlstate: code })
    return new StudioError('server_error', { sqlstate: code, detail })
  }
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return new StudioError('host_not_found')
  if (code === 'ECONNREFUSED') return new StudioError('connection_refused')
  if (code === 'CONNECT_TIMEOUT' || code === 'ETIMEDOUT') return new StudioError('timeout')
  if (TLS_CODE.test(code) || /certificate|self.signed|altnames/i.test(message)) {
    return new StudioError('tls_failed', { detail: code || detail })
  }
  return new StudioError('server_error', { detail: detail || code || 'Connection failed.' })
}

/** Opens a one-off connection, reads who/where/TLS, and closes it. */
export async function testConnection(driver: Driver, profile: ConnectionProfile, password: string): Promise<ConnectionTest> {
  const started = Date.now()
  const sql = driver(connectionOptions(profile, async () => password))
  try {
    const [row] = await sql`select version() as v, current_user as u, current_database() as d`
    let tls: ConnectionTest['tls'] = null
    try {
      const [s] = await sql`select ssl, version, cipher from pg_stat_ssl where pid = pg_backend_pid()`
      if (s?.ssl) tls = { version: String(s.version), cipher: String(s.cipher) }
    } catch {
      // pg_stat_ssl is not readable everywhere; TLS state is then unknown.
    }
    return {
      serverVersion: String(row?.v ?? '').split(',')[0] ?? '',
      user: String(row?.u ?? ''),
      database: String(row?.d ?? ''),
      tls,
      ms: Date.now() - started
    }
  } catch (error) {
    throw mapError(error, [password])
  } finally {
    await sql.end({ timeout: 2 }).catch(() => {})
  }
}
