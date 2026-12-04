// Sidebar panel: connection manager and object browser (M1, M3). Text is only ever set with
// textContent; the panel never sees credentials.
import type { StudioState } from '../shared/protocol.ts'

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text) node.textContent = text
  return node
}

async function render(): Promise<void> {
  const root = document.getElementById('app')
  if (!root) return
  let state: StudioState
  try {
    state = await orca.plugin.request('pg.state')
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code
    root.replaceChildren(el('p', 'error', `Could not reach the plugin worker${typeof code === 'string' ? ` (${code})` : ''}.`))
    return
  }
  root.replaceChildren(
    el('h1', '', 'PostgreSQL Studio'),
    el('p', 'muted', 'No connections yet. Connection manager arrives in M1.'),
    el('footer', 'muted small', `v${state.version} · ${state.connected} connected`)
  )
}

orca.plugin.on('pg.changed', () => void render())
void render()
