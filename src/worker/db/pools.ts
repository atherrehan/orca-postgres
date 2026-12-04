// Connection pools for the object browser: one small pool per (profile, database). Passwords and
// tokens are fetched by the pool's password function on every new connection, never stored here.
import type { ConnectionProfile } from '../../shared/protocol.ts'
import { connectionOptions, mapError, type Driver, type PasswordSource } from './connect.ts'

export type Sql = ReturnType<Driver>

type Entry = { sql: Sql; profileId: string; lastUsed: number }

export class Pools {
  readonly #driver: Driver
  readonly #onChange: (count: number) => void
  readonly #max: number
  readonly #pools = new Map<string, Entry>()

  constructor(driver: Driver, onChange: (count: number) => void, max = 8) {
    this.#driver = driver
    this.#onChange = onChange
    this.#max = max
  }

  get count(): number {
    return this.#pools.size
  }

  profiles(): string[] {
    return [...new Set([...this.#pools.values()].map((e) => e.profileId))]
  }

  has(profileId: string): boolean {
    return [...this.#pools.values()].some((e) => e.profileId === profileId)
  }

  /** The pool for a profile and database, opened on first use (and checked with a round trip). */
  async get(profile: ConnectionProfile, database: string, password: PasswordSource): Promise<Sql> {
    const key = `${profile.id}\u0000${database}`
    const existing = this.#pools.get(key)
    if (existing) {
      existing.lastUsed = Date.now()
      return existing.sql
    }
    const sql = this.#driver(connectionOptions({ ...profile, database }, password, 2))
    try {
      await sql`select 1`
    } catch (error) {
      await sql.end({ timeout: 1 }).catch(() => {})
      throw mapError(error)
    }
    if (this.#pools.size >= this.#max) await this.#evictOldest()
    this.#pools.set(key, { sql, profileId: profile.id, lastUsed: Date.now() })
    this.#onChange(this.count)
    return sql
  }

  async #evictOldest(): Promise<void> {
    let oldest: [string, Entry] | null = null
    for (const item of this.#pools) if (!oldest || item[1].lastUsed < oldest[1].lastUsed) oldest = item
    if (!oldest) return
    this.#pools.delete(oldest[0])
    await oldest[1].sql.end({ timeout: 2 }).catch(() => {})
  }

  async closeProfile(profileId: string): Promise<void> {
    const closing: Sql[] = []
    for (const [key, entry] of this.#pools) {
      if (entry.profileId === profileId) {
        this.#pools.delete(key)
        closing.push(entry.sql)
      }
    }
    await Promise.all(closing.map((sql) => sql.end({ timeout: 2 }).catch(() => {})))
    if (closing.length) this.#onChange(this.count)
  }

  async closeAll(): Promise<void> {
    const all = [...this.#pools.values()]
    this.#pools.clear()
    await Promise.all(all.map((e) => e.sql.end({ timeout: 2 }).catch(() => {})))
    this.#onChange(0)
  }
}
