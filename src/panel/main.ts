// Sidebar panel: connection manager (M1–M2) and, later, the object browser (M3). The panel never sees
// a saved password or a token; a password typed here is handed to the worker once and cleared.
import type { PublicError } from '../shared/errors.ts'
import type { ProfileView, Result, StudioState } from '../shared/protocol.ts'
import { el } from './dom.ts'
import { profileForm, type FormContext } from './views/form.ts'
import { connectionList, signInListeners } from './views/list.ts'

const root = document.getElementById('app')
const REQUEST_TIMEOUT = 60_000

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

async function openExternal(url: string): Promise<boolean> {
  if (!orca.shell) return false
  const result = await orca.shell.openExternal(url)
  return result.opened
}

function show(...nodes: Node[]): void {
  root?.replaceChildren(el('h1', { text: 'PostgreSQL Studio' }), ...nodes)
}

async function renderList(): Promise<void> {
  let state: StudioState
  let profiles: ProfileView[]
  let ctx: FormContext
  try {
    const [s, p, auth] = await Promise.all([
      orca.plugin.request('pg.state'),
      orca.plugin.request('pg.profiles.list'),
      orca.plugin.request('pg.auth.info')
    ])
    state = s
    profiles = p
    ctx = { keyringOk: s.keyring === 'os-keyring', browserConfigured: auth.browserConfigured }
  } catch {
    show(el('p', { className: 'error', text: 'Could not reach the plugin worker.' }))
    return
  }
  show(
    connectionList(profiles, {
      add: () => renderForm(null, ctx),
      edit: (profile) => renderForm(profile, ctx),
      remove: (id) => safely(orca.plugin.request('pg.profiles.delete', { id })),
      test: (id, password) =>
        safely(orca.plugin.request('pg.profiles.test', password ? { id, password } : { id }, { timeoutMs: REQUEST_TIMEOUT })),
      signIn: (id) => safely(orca.plugin.request('pg.auth.signIn', { id }, { timeoutMs: REQUEST_TIMEOUT })),
      openExternal,
      signOut: () => safely(orca.plugin.request('pg.auth.signOut'))
    }),
    el('footer', { className: 'muted small', text: `v${state.version} · ${state.connected} connected` })
  )
}

function renderForm(existing: ProfileView | null, ctx: FormContext): void {
  show(
    profileForm(existing, ctx, {
      save: (profile, password) =>
        safely(orca.plugin.request('pg.profiles.save', password === undefined ? { profile } : { profile, password })),
      test: (draft, password) =>
        safely(orca.plugin.request('pg.profiles.test', password ? { draft, password } : { draft }, { timeoutMs: REQUEST_TIMEOUT })),
      done: () => void renderList()
    })
  )
}

orca.plugin.on('pg.changed', () => {
  if (!root?.querySelector('.form')) void renderList()
})
orca.plugin.on('pg.signin', (event) => signInListeners.get(event.profileId)?.(event.ok, event.message))
void renderList()
