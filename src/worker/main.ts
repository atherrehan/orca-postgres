// The plugin's worker: the only place that holds credentials or talks to PostgreSQL.
// Bundled by scripts/build.mjs into dist/worker.mjs. The status bar item keeps Orca from stopping
// this worker while the plugin is enabled, so open database sessions survive idle periods.
// This is the only file that imports the database driver; everything else receives it.
import postgres from 'postgres'
import type { OrcaWorkerApi } from 'orca/worker'
import { createRuntime } from './runtime.ts'

export { statusText } from './runtime.ts'

export default function activate(orca: OrcaWorkerApi): void {
  createRuntime(orca, { driver: postgres })
}
