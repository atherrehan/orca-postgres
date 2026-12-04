// Passwords live only in Orca's encrypted secrets (OS keyring), keyed by profile id. Nothing here
// ever returns a password to the panel; only the worker's connection code reads it.
import { StudioError } from '../shared/errors.ts'

export type KeyringStatus = 'os-keyring' | 'unavailable' | 'unknown'

export type SecretsPort = {
  protection(): Promise<KeyringStatus>
  get(key: string): Promise<string | null>
  set(key: string, value: string): Promise<void>
  delete(key: string): Promise<void>
}

const MAX_PASSWORD = 1024

const passwordKey = (profileId: string): string => `pw:${profileId}`

export function validatePassword(value: unknown): string {
  if (typeof value !== 'string' || value === '' || value.length > MAX_PASSWORD || value.includes('\u0000')) {
    throw new StudioError('password_required')
  }
  return value
}

export class KeyStore {
  readonly #port: SecretsPort

  constructor(port: SecretsPort) {
    this.#port = port
  }

  protection(): Promise<KeyringStatus> {
    return this.#port.protection()
  }

  async savePassword(profileId: string, password: unknown): Promise<void> {
    const value = validatePassword(password)
    if ((await this.#port.protection()) !== 'os-keyring') throw new StudioError('keyring_unavailable')
    await this.#port.set(passwordKey(profileId), value)
  }

  async password(profileId: string): Promise<string | null> {
    try {
      return await this.#port.get(passwordKey(profileId))
    } catch {
      return null
    }
  }

  async hasPassword(profileId: string): Promise<boolean> {
    return (await this.password(profileId)) !== null
  }

  async forgetPassword(profileId: string): Promise<void> {
    await this.#port.delete(passwordKey(profileId))
  }
}
