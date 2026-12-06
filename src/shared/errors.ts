// Typed errors shared by worker, panel and editor. Messages are fixed text, plus — for errors the
// PostgreSQL server reports — the server's own message and SQLSTATE. Connection strings, passwords
// and tokens never appear in an error.
export type StudioErrorCode =
  | 'invalid_profile'
  | 'not_found'
  | 'duplicate_name'
  | 'keyring_unavailable'
  | 'password_required'
  | 'not_supported_yet'
  | 'entra_not_configured'
  | 'signin_required'
  | 'entra_failed'
  | 'azcli_not_found'
  | 'azcli_login_required'
  | 'auth_failed'
  | 'tls_failed'
  | 'host_not_found'
  | 'connection_refused'
  | 'timeout'
  | 'server_error'
  | 'cancelled'
  | 'busy'
  | 'confirm_required'
  | 'read_only_violation'
  | 'too_many_sessions'
  | 'no_session'
  | 'no_workspace'
  | 'workspace_unsupported'
  | 'permission_needed'
  | 'internal'

export const ERROR_MESSAGES: Readonly<Record<StudioErrorCode, string>> = {
  invalid_profile: 'The connection settings are not valid.',
  not_found: 'That connection no longer exists.',
  duplicate_name: 'Another connection already has that name.',
  keyring_unavailable: 'This machine has no OS keyring available to Orca, so passwords cannot be saved. Enter it each time instead.',
  password_required: 'Enter the password for this connection.',
  not_supported_yet: 'This sign-in method is not available yet.',
  entra_not_configured: 'Browser sign-in needs your Entra app (client) ID in PostgreSQL Studio settings.',
  signin_required: 'Sign in with Microsoft to use this connection.',
  entra_failed: 'Microsoft Entra ID sign-in failed.',
  azcli_not_found: 'The Azure CLI (az) was not found. Install it, or use browser sign-in.',
  azcli_login_required: 'The Azure CLI is not signed in.',
  auth_failed: 'The server rejected the user name or password.',
  tls_failed: 'The server certificate could not be verified.',
  host_not_found: 'The server name could not be found.',
  connection_refused: 'The server refused the connection.',
  timeout: 'The server did not answer in time.',
  server_error: 'The server returned an error.',
  cancelled: 'Cancelled.',
  busy: 'A query is already running in this tab. Stop it first.',
  confirm_required: 'This production script has statements that need confirming first.',
  read_only_violation: 'This connection is read-only, so statements that turn read-only mode off are refused.',
  too_many_sessions: 'Too many Query Tool tabs are connected. Close some first.',
  no_session: 'This tab has no open session. Run a query first.',
  no_workspace: 'Open a workspace in Orca first: query files are created in it.',
  workspace_unsupported: 'Query files can only be created in a workspace on this computer.',
  permission_needed: 'Opening query tabs needs the workspace permission. Approve PostgreSQL Studio again in the Orca plugin settings.',
  internal: 'Something went wrong inside the plugin.'
}

export type PublicError = {
  code: StudioErrorCode
  message: string
  /** Which field is wrong, for invalid_profile. */
  field?: string
  /** PostgreSQL SQLSTATE, for errors the server reported. */
  sqlstate?: string
  /** The server's (or TLS layer's) own explanation, when it is safe to show. */
  detail?: string
}

export class StudioError extends Error {
  readonly code: StudioErrorCode
  readonly field: string | undefined
  readonly sqlstate: string | undefined
  readonly detail: string | undefined

  constructor(code: StudioErrorCode, extra: { field?: string; sqlstate?: string; detail?: string } = {}) {
    super(ERROR_MESSAGES[code])
    this.name = 'StudioError'
    this.code = code
    this.field = extra.field
    this.sqlstate = extra.sqlstate
    this.detail = extra.detail
  }
}

export function toPublicError(error: unknown): PublicError {
  if (!(error instanceof StudioError)) return { code: 'internal', message: ERROR_MESSAGES.internal }
  const out: PublicError = { code: error.code, message: ERROR_MESSAGES[error.code] }
  if (error.field !== undefined) out.field = error.field
  if (error.sqlstate !== undefined) out.sqlstate = error.sqlstate
  if (error.detail !== undefined) out.detail = error.detail
  return out
}
