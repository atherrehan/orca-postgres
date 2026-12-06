// Entra ID tokens from the Azure CLI (`az account get-access-token`). Uses the person's existing
// `az login`; PostgreSQL Studio stores nothing. Arguments are fixed and validated: no user text ever
// reaches a shell. On Windows `az` is a .cmd script, so it runs via cmd.exe with constant arguments.
import { execFile } from 'node:child_process'
import { StudioError } from '../../shared/errors.ts'
import { validTenant } from './scopes.ts'

export type ExecFn = (file: string, args: string[]) => Promise<{ stdout: string; stderr: string }>

export type AccessToken = { token: string; expiresAt: number }

const SCOPE = /^https:\/\/[A-Za-z0-9.-]+(?::\d{1,5})?(?:\/[A-Za-z0-9._~-]+)*\/\.default$/

export function azArgs(scope: string, tenant: string | null): string[] {
  if (!SCOPE.test(scope)) throw new StudioError('invalid_profile', { field: 'auth.customScope' })
  const args = ['account', 'get-access-token', '--scope', scope, '--output', 'json']
  const t = validTenant(tenant)
  if (t && t !== 'organizations') args.push('--tenant', t)
  return args
}

/** The command line for this platform. */
export function azCommand(args: string[], platform = process.platform, systemRoot = process.env.SystemRoot ?? 'C:\\Windows'): { file: string; args: string[] } {
  // The full path to cmd.exe, so a cmd.exe in the current folder can never be picked up.
  return platform === 'win32'
    ? { file: `${systemRoot}\\System32\\cmd.exe`, args: ['/d', '/s', '/c', 'az', ...args] }
    : { file: 'az', args }
}

/** A fixed working folder, so cmd.exe's current-folder lookup can never find a planted az.cmd. */
export function azWorkingDir(platform = process.platform, systemRoot = process.env.SystemRoot ?? 'C:\\Windows'): string | undefined {
  return platform === 'win32' ? `${systemRoot}\\System32` : undefined
}

export function parseAzOutput(stdout: string): AccessToken {
  let parsed: { accessToken?: unknown; expires_on?: unknown; expiresOn?: unknown }
  try {
    parsed = JSON.parse(stdout) as typeof parsed
  } catch {
    throw new StudioError('entra_failed', { detail: 'The Azure CLI returned something unexpected.' })
  }
  const token = typeof parsed.accessToken === 'string' ? parsed.accessToken : ''
  if (!token) throw new StudioError('entra_failed', { detail: 'The Azure CLI returned no token.' })
  const epoch = Number(parsed.expires_on)
  const expiresAt = Number.isFinite(epoch) && epoch > 0 ? epoch * 1000 : Date.parse(String(parsed.expiresOn ?? ''))
  return { token, expiresAt: Number.isFinite(expiresAt) ? expiresAt : Date.now() + 5 * 60_000 }
}

export function mapAzFailure(error: { code?: unknown; stderr?: unknown; message?: unknown }): StudioError {
  const stderr = String(error.stderr ?? '')
  if (error.code === 'ENOENT' || /'az' is not recognized as an internal or external command|az: command not found/i.test(stderr)) {
    return new StudioError('azcli_not_found')
  }
  if (/az login|AADSTS|expired|interaction|refresh token/i.test(stderr)) {
    return new StudioError('azcli_login_required', { detail: 'Run `az login` in a terminal, then try again.' })
  }
  return new StudioError('entra_failed', { detail: 'The Azure CLI could not get a token.' })
}

const defaultExec: ExecFn = (file, args) =>
  new Promise((resolve, reject) => {
    const cwd = azWorkingDir()
    execFile(file, args, { timeout: 30_000, maxBuffer: 1024 * 1024, windowsHide: true, encoding: 'utf8', ...(cwd ? { cwd } : {}) }, (error, stdout, stderr) => {
      if (error) reject(Object.assign(error, { stderr }))
      else resolve({ stdout, stderr })
    })
  })

export async function azureCliToken(scope: string, tenant: string | null, exec: ExecFn = defaultExec): Promise<AccessToken> {
  const { file, args } = azCommand(azArgs(scope, tenant))
  let stdout: string
  try {
    ;({ stdout } = await exec(file, args))
  } catch (error) {
    throw mapAzFailure(error as { code?: unknown; stderr?: unknown })
  }
  return parseAzOutput(stdout)
}
