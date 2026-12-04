// The plugin's worker: the only place that holds credentials or talks to PostgreSQL.
// Bundled by scripts/build.mjs into dist/worker.mjs. The status bar item keeps Orca from stopping
// this worker while the plugin is enabled, so open database sessions survive idle periods.
// This is the only file that imports third-party packages; everything else receives them.
import postgres from 'postgres'
import { PublicClientApplication } from '@azure/msal-node'
import type { OrcaWorkerApi } from 'orca/worker'
import { createRuntime, type Runtime } from './runtime.ts'

export { statusText } from './runtime.ts'

let runtime: Runtime | null = null

export default function activate(orca: OrcaWorkerApi): void {
  runtime = createRuntime(orca, {
    driver: postgres,
    msal: (config) => new PublicClientApplication(config)
  })
}

/** Orca awaits this before stopping the worker: close every database connection cleanly. */
export async function deactivate(): Promise<void> {
  await runtime?.close()
  runtime = null
}
