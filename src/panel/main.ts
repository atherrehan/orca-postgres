// Sidebar panel: object browser (M3) and connection manager (M1–M2). The panel never sees a saved
// password or a token; a password typed here is handed to the worker once and cleared.
import type { PublicError } from '../shared/errors.ts'
import type { ProfileView, Result, StudioState } from '../shared/protocol.ts'
import { el } from './dom.ts'
import { profileForm, type FormContext } from './views/form.ts'
import { connectionList, signInListeners } from './views/list.ts'
import { objectBrowser } from './views/tree.ts'

const root = document.getElementById('app')
const REQUEST_TIMEOUT = 60_000
type View = 'browser' | 'connections' | 'form'
let view: View = 'browser'
const footer = el('footer', { className: 'muted small' })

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
  return (await orca.shell.openExternal(url)).opened
}

function tabs(active: 'browser' | 'connections'): HTMLElement {
  const tab = (id: 'browser' | 'connections', label: string): HTMLElement =>
    el('button', {
      className: `tab${active === id ? ' selected' : ''}`,
      text: label,
      attrs: { type: 'button', role: 'tab', 'aria-selected': String(active === id) },
      on: { click: () => void (id === 'browser' ? renderBrowser() : renderList()) }
    })
  return el('nav', { className: 'tabs', attrs: { role: 'tablist' } }, [tab('browser', 'Browser'), tab('connections', 'Connections')])
}

function show(...nodes: Node[]): void {
  root?.replaceChildren(el('h1', { text: 'PostgreSQL Studio' }), ...nodes)
}

async function updateFooter(): Promise<StudioState | null> {
  try {
    const state = await orca.plugin.request('pg.state')
    footer.textContent = `v${state.version} · ${state.connected} open connection${state.connected === 1 ? '' : 's'}`
    footer.title = `Open right now: ${state.browser} for the object browser, ${state.tabs} for Query Tool tabs. Idle connections close after a minute.`
    return state
  } catch {
    return null
  }
}

async function load(): Promise<{ profiles: ProfileView[]; ctx: FormContext; connected: string[] } | null> {
  try {
    const [state, profiles, auth, connected] = await Promise.all([
      updateFooter(),
      orca.plugin.request('pg.profiles.list'),
      orca.plugin.request('pg.auth.info'),
      orca.plugin.request('pg.browser.connected')
    ])
    return { profiles, connected, ctx: { keyringOk: state?.keyring === 'os-keyring', browserConfigured: auth.browserConfigured } }
  } catch {
    show(el('p', { className: 'error', text: 'Could not reach the plugin worker.' }))
    return null
  }
}

async function renderBrowser(): Promise<void> {
  view = 'browser'
  const data = await load()
  if (!data) return
  show(
    tabs('browser'),
    objectBrowser(data.profiles, data.connected, {
      connect: (id, password) =>
        safely(orca.plugin.request('pg.browser.connect', password ? { id, password } : { id }, { timeoutMs: REQUEST_TIMEOUT })),
      disconnect: (id) => safely(orca.plugin.request('pg.browser.disconnect', { id })).finally(() => void updateFooter()),
      // Expanding or refreshing a node also re-reads the open-connection count in the footer.
      children: (id, ref) =>
        safely(orca.plugin.request('pg.browser.children', { id, ref }, { timeoutMs: REQUEST_TIMEOUT })).finally(() => void updateFooter()),
      count: (id, ref) => safely(orca.plugin.request('pg.browser.count', { id, ref }, { timeoutMs: REQUEST_TIMEOUT })),
      open: (id, ref, mode) => safely(orca.plugin.request('pg.editor.open', { id, ref, mode })),
      manage: () => void renderList()
    }),
    footer
  )
}

async function renderList(): Promise<void> {
  view = 'connections'
  const data = await load()
  if (!data) return
  show(
    tabs('connections'),
    connectionList(data.profiles, {
      add: () => renderForm(null, data.ctx),
      edit: (profile) => renderForm(profile, data.ctx),
      remove: (id) => safely(orca.plugin.request('pg.profiles.delete', { id })),
      test: (id, password) =>
        safely(orca.plugin.request('pg.profiles.test', password ? { id, password } : { id }, { timeoutMs: REQUEST_TIMEOUT })),
      signIn: (id) => safely(orca.plugin.request('pg.auth.signIn', { id }, { timeoutMs: REQUEST_TIMEOUT })),
      openExternal,
      signOut: () => safely(orca.plugin.request('pg.auth.signOut'))
    }),
    footer
  )
}

function renderForm(existing: ProfileView | null, ctx: FormContext): void {
  view = 'form'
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

orca.plugin.on('pg.changed', ({ reason }) => {
  // Opening or closing a connection only changes the count; redrawing would collapse the tree.
  if (reason === 'connections') {
    void updateFooter()
    return
  }
  if (view === 'browser') void renderBrowser()
  else if (view === 'connections') void renderList()
})
orca.plugin.on('pg.signin', (event) => signInListeners.get(event.profileId)?.(event.ok, event.message))
void renderBrowser()
