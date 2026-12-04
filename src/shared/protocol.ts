// The panel/editor <-> worker contract, declared once and read by every side.
export const VERSION = '0.1.0'

export type StudioState = {
  version: string
  /** Open database sessions (Query Tool tabs plus object-browser pools). */
  connected: number
}

declare module 'orca' {
  interface PluginRequests {
    /** Overall plugin state for first render. */
    'pg.state': { output: StudioState }
  }
  interface PluginPanelEvents {
    /** Something changed (connections, profiles); panels and editors reload what they show. */
    'pg.changed': { reason: string }
  }
}
