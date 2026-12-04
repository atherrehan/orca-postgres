// Sidebar panel: connection manager (M1) and, later, the object browser (M3). The panel never sees a
// saved password; a password typed here is handed to the worker once and the field is cleared.
import type { PublicError } from '../shared/errors.ts'
import type { ProfileView, Result, StudioState } from '../shared/protocol.ts'
import { el } from './dom.ts'
import { profileForm } from './views/form.ts'
import { connectionList } from './views/list.ts'

const root = document.getElementById('app')

async function safely<T>(request: Promise<Result<T>>): Promise<Result<T>> {
  try {
    return await request
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code
    const failure: PublicError = {
      code: 'internal',
      message: `The plugin worker did not answer${typeof code === 'string' ? ` (${code})` : ''}. Try again.`
    }
    return { ok: false, error: failure }
  }
}

function show(...nodes: Node[]): void {
  root?.replaceChildren(el('h1', { text: 'PostgreSQL Studio' }), ...nodes)
}

async function renderList(): Promise<void> {
  let state: StudioState
  let profiles: ProfileView[]
  try {
    ;[state, profiles] = await Promise.all([orca.plugin.request('pg.state'), orca.plugin.request('pg.profiles.list')])
  } catch {
    show(el('p', { className: 'error', text: 'Could not reach the plugin worker.' }))
    return
  }
  const keyringOk = state.keyring === 'os-keyring'
  show(
    connectionList(profiles, {
      add: () => renderForm(null, keyringOk),
      edit: (profile) => renderForm(profile, keyringOk),
      remove: (id) => safely(orca.plugin.request('pg.profiles.delete', { id })),
      test: (id, password) =>
        safely(orca.plugin.request('pg.profiles.test', password ? { id, password } : { id }, { timeoutMs: 60_000 }))
    }),
    el('footer', { className: 'muted small', text: `v${state.version} · ${state.connected} connected` })
  )
}

function renderForm(existing: ProfileView | null, keyringOk: boolean): void {
  show(
    profileForm(existing, keyringOk, {
      save: (profile, password) =>
        safely(orca.plugin.request('pg.profiles.save', password === undefined ? { profile } : { profile, password })),
      test: (draft, password) =>
        safely(orca.plugin.request('pg.profiles.test', password ? { draft, password } : { draft }, { timeoutMs: 60_000 })),
      done: () => void renderList()
    })
  )
}

orca.plugin.on('pg.changed', () => {
  if (!root?.querySelector('.form')) void renderList()
})
void renderList()
