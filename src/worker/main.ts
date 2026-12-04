// The plugin's worker: the only place that will hold credentials or talk to PostgreSQL.
// Bundled by scripts/build.mjs into dist/worker.mjs. The status bar item keeps Orca from stopping
// this worker while the plugin is enabled, so open database sessions survive idle periods.
import type { OrcaWorkerApi } from 'orca/worker'
import { VERSION, type StudioState } from '../shared/protocol.ts'

export function statusText(connected: number): string {
  return `PG: ${connected} connected`
}

export default function activate(orca: OrcaWorkerApi): void {
  const state: StudioState = { version: VERSION, connected: 0 }

  const refreshStatusBar = async (): Promise<void> => {
    try {
      await orca.host.call('statusBar.update', {
        id: 'connections',
        text: statusText(state.connected),
        tone: state.connected > 0 ? 'success' : 'neutral',
        tooltip: `PostgreSQL Studio ${VERSION}`
      })
    } catch {
      // The status bar is desktop-only; elsewhere this is a no-op.
    }
  }

  orca.panels.handle('pg.state', () => ({ ...state }))

  void refreshStatusBar()
  orca.log(`PostgreSQL Studio worker ${VERSION} started`)
}
