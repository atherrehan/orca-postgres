// Counts the database connections that are really open, so the panel and status bar match what the
// server shows in pg_stat_activity. postgres.js opens a connection lazily and closes it when idle;
// its `debug` hook names the connection a query runs on, and `onclose` reports the close.
export type Owner = `browser:${string}` | `tab:${string}`

export type ConnectionHooks = {
  debug: (connection: number) => void
  onclose: (connection: number) => void
}

export class LiveConnections {
  readonly #open = new Map<Owner, Set<number>>()
  readonly #onChange: () => void

  constructor(onChange: () => void) {
    this.#onChange = onChange
  }

  /** Hooks for one pool or session; every connection it opens or closes is counted. */
  hooks(owner: Owner): ConnectionHooks {
    return {
      debug: (connection) => {
        const ids = this.#open.get(owner) ?? new Set<number>()
        if (ids.has(connection)) return
        ids.add(connection)
        this.#open.set(owner, ids)
        this.#onChange()
      },
      onclose: (connection) => {
        const ids = this.#open.get(owner)
        if (!ids?.delete(connection)) return
        if (ids.size === 0) this.#open.delete(owner)
        this.#onChange()
      }
    }
  }

  /** Drops an owner whose pool or session was ended (its close events may never arrive). */
  forget(owner: Owner): void {
    if (this.#open.delete(owner)) this.#onChange()
  }

  counts(): { browser: number; tabs: number; total: number } {
    let browser = 0
    let tabs = 0
    for (const [owner, ids] of this.#open) {
      if (owner.startsWith('browser:')) browser += ids.size
      else tabs += ids.size
    }
    return { browser, tabs, total: browser + tabs }
  }
}
