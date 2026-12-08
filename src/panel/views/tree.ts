// The object browser: a lazy tree like pgAdmin's. Servers are the saved connections; everything below
// is loaded from the database catalog when expanded. Names are only ever shown with textContent.
import type { NodeIcon, NodeRef, ProfileView, RelationKind, Result, TreeChildren, TreeNode } from '../../shared/protocol.ts'

const COUNTABLE: readonly RelationKind[] = ['table', 'partitioned', 'matview']
import { selectTop } from '../../shared/sql.ts'
import { button, copyText, el, input } from '../dom.ts'
import { describeError } from '../format.ts'

export type TreeActions = {
  connect(id: string, password?: string): Promise<Result<{ serverVersion: string }>>
  disconnect(id: string): Promise<Result<null>>
  children(id: string, ref: NodeRef): Promise<Result<TreeChildren>>
  /** Opens a new Query Tool tab for a node: an empty query, or (`data`) its first 100 rows. */
  open(id: string, ref: NodeRef, mode: 'query' | 'data'): Promise<Result<{ path: string }>>
  /** Counts a table's rows exactly, only when asked. */
  count(id: string, ref: NodeRef): Promise<Result<{ count: string }>>
  manage(): void
}

const GLYPH: Record<NodeIcon | 'server', string> = {
  server: '🖥',
  database: '🛢',
  schema: '◇',
  folder: '▤',
  table: '▦',
  view: '◫',
  matview: '◩',
  foreign: '⇄',
  function: 'ƒ',
  sequence: '#',
  column: '·',
  key: '⚷',
  index: '⚡',
  constraint: '⛓'
}

type Row = { element: HTMLElement; childrenBox: HTMLElement; caret: HTMLElement; status: HTMLElement }

function rowShell(depth: number, glyph: string, label: string, detail: string | undefined, expandable: boolean): Row {
  const caret = el('span', { className: 'caret', text: expandable ? '▸' : '' })
  const status = el('div', { className: 'node-status' })
  const head = el('div', { className: 'node', attrs: { role: 'treeitem', tabindex: '0' } }, [
    caret,
    el('span', { className: 'glyph', text: glyph, attrs: { 'aria-hidden': 'true' } }),
    el('span', { className: 'label', text: label }),
    detail ? el('span', { className: 'detail', text: detail }) : null,
    el('span', { className: 'node-actions' })
  ])
  head.style.paddingLeft = `${4 + depth * 14}px`
  const childrenBox = el('div', { className: 'children', attrs: { role: 'group' } })
  childrenBox.hidden = true
  return { element: el('div', { className: 'branch' }, [head, status, childrenBox]), childrenBox, caret, status }
}

function setStatus(row: Row, kind: 'error' | 'muted' | '', text: string, depth: number): void {
  row.status.className = `node-status ${kind}`
  row.status.textContent = text
  row.status.style.paddingLeft = `${22 + depth * 14}px`
}

function nodeActions(row: Row): HTMLElement {
  return row.element.querySelector('.node-actions') as HTMLElement
}

/** A button that opens a Query Tool tab; a failure shows under the row. */
function openButton(label: string, row: Row, depth: number, open: () => Promise<Result<{ path: string }>>): HTMLElement {
  return button(label, () => {
    setStatus(row, 'muted', 'Opening…', depth)
    void open().then((result) => setStatus(row, result.ok ? '' : 'error', result.ok ? '' : describeError(result.error), depth))
  }, 'mini')
}

function childRow(profileId: string, node: TreeNode, depth: number, actions: TreeActions): HTMLElement {
  const row = rowShell(depth, GLYPH[node.icon], node.label, node.detail, node.ref !== undefined)
  const bar = nodeActions(row)
  const ref = node.ref
  if (ref && ref.kind === 'relation') {
    bar.append(
      openButton('View Data', row, depth, () => actions.open(profileId, ref, 'data')),
      openButton('Query Tool', row, depth, () => actions.open(profileId, ref, 'query'))
    )
  } else if (ref && (ref.kind === 'database' || ref.kind === 'schema')) {
    bar.append(openButton('Query Tool', row, depth, () => actions.open(profileId, ref, 'query')))
  }
  if (node.qualified) {
    bar.append(button('Copy name', () => copyText(node.qualified ?? ''), 'mini'))
  }
  if (ref && ref.kind === 'relation') {
    bar.append(button('Copy SELECT', () => copyText(selectTop(ref.schema, ref.name)), 'mini'))
    if (COUNTABLE.includes(ref.relkind)) {
      bar.append(
        button('Count rows', () => {
          setStatus(row, 'muted', 'Counting…', depth)
          void actions.count(profileId, ref).then((result) => {
            if (!result.ok) return setStatus(row, 'error', describeError(result.error), depth)
            const n = Number(result.data.count)
            setStatus(row, 'muted', `${Number.isFinite(n) ? n.toLocaleString('en-US') : result.data.count} rows (exact, counted now)`, depth)
          })
        }, 'mini')
      )
    }
  }
  if (ref) {
    const expander = wireExpand(row, depth, () => actions.children(profileId, ref), (n) => childRow(profileId, n, depth + 1, actions))
    // pgAdmin-style refresh: reload this level to see objects created since it was opened.
    if (ref.kind === 'database' || ref.kind === 'schema' || ref.kind === 'folder' || ref.kind === 'relfolder') {
      bar.append(button('Refresh', () => expander.reload(), 'mini'))
    }
  }
  return row.element
}

function wireExpand(
  row: Row,
  depth: number,
  load: () => Promise<Result<TreeChildren>>,
  render: (node: TreeNode) => HTMLElement,
  before?: () => Promise<boolean>
): { reload(): void } {
  let loaded = false
  const head = row.element.firstElementChild as HTMLElement

  const fill = async (): Promise<void> => {
    if (before && !(await before())) return
    setStatus(row, 'muted', 'Loading…', depth)
    const result = await load()
    if (!result.ok) {
      setStatus(row, 'error', describeError(result.error), depth)
      row.childrenBox.hidden = true
      row.caret.textContent = '▸'
      return
    }
    setStatus(row, '', '', depth)
    const nodes = result.data.nodes.map(render)
    row.childrenBox.replaceChildren(
      ...(nodes.length ? nodes : [el('div', { className: 'empty', text: 'Empty' })]),
      ...(result.data.truncated ? [el('div', { className: 'empty', text: 'Showing the first 2,000.' })] : [])
    )
    loaded = true
  }

  const toggle = (): void => {
    const opening = row.childrenBox.hidden
    row.childrenBox.hidden = !opening
    row.caret.textContent = opening ? '▾' : '▸'
    if (opening && !loaded) void fill()
  }

  head.addEventListener('click', (event) => {
    if ((event.target as HTMLElement).closest('.node-actions')) return
    toggle()
  })
  head.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      toggle()
    }
  })
  return {
    reload() {
      loaded = false
      row.childrenBox.replaceChildren()
      if (!row.childrenBox.hidden) void fill()
    }
  }
}

function serverRow(profile: ProfileView, connected: boolean, actions: TreeActions): HTMLElement {
  const detail = `${profile.host}${profile.production ? ' · production' : ''}${profile.readOnly ? ' · read-only' : ''}`
  const row = rowShell(0, GLYPH.server, profile.name, detail, true)
  row.element.classList.add(`server`, `color-${profile.color}`)
  if (connected) row.element.classList.add('connected')
  const ask = input('password', '', { placeholder: 'Password', maxlength: '1024' })
  const askRow = el('div', { className: 'ask' }, [ask])
  askRow.hidden = true
  row.element.insertBefore(askRow, row.childrenBox)

  let pending: ((ok: boolean) => void) | null = null
  const connect = async (password?: string): Promise<boolean> => {
    setStatus(row, 'muted', profile.auth.kind === 'entra' ? 'Getting a Microsoft token and connecting…' : 'Connecting…', 0)
    const result = await actions.connect(profile.id, password)
    if (result.ok) {
      askRow.hidden = true
      row.element.classList.add('connected')
      return true
    }
    setStatus(row, 'error', describeError(result.error), 0)
    if (result.error.code === 'password_required' || (result.error.code === 'auth_failed' && profile.auth.kind === 'password')) {
      askRow.hidden = false
      ask.focus()
    }
    if (result.error.code === 'signin_required') {
      row.status.append(' ', button('Open Connections to sign in', () => actions.manage(), 'mini'))
    }
    return false
  }

  ask.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return
    const typed = ask.value
    ask.value = ''
    void connect(typed).then((ok) => {
      pending?.(ok)
      pending = null
    })
  })

  const expander = wireExpand(
    row,
    0,
    () => actions.children(profile.id, { kind: 'server' }),
    (node) => childRow(profile.id, node, 1, actions),
    async () => {
      if (row.element.classList.contains('connected')) return true
      const ok = await connect()
      if (ok) return true
      // Waiting for a typed password: finish when the person presses Enter.
      if (!askRow.hidden) return new Promise<boolean>((resolve) => (pending = resolve))
      return false
    }
  )

  const bar = nodeActions(row)
  bar.append(
    openButton('Query Tool', row, 0, () => actions.open(profile.id, { kind: 'server' }, 'query')),
    button('Refresh', () => expander.reload(), 'mini'),
    button('Disconnect', () => {
      void actions.disconnect(profile.id).then(() => {
        row.element.classList.remove('connected')
        row.childrenBox.hidden = true
        row.childrenBox.replaceChildren()
        row.caret.textContent = '▸'
        setStatus(row, '', '', 0)
      })
    }, 'mini')
  )
  return row.element
}

export function objectBrowser(profiles: ProfileView[], connected: string[], actions: TreeActions): HTMLElement {
  return el('section', { className: 'browser' }, [
    profiles.length
      ? el('div', { className: 'tree', attrs: { role: 'tree' } }, profiles.map((p) => serverRow(p, connected.includes(p.id), actions)))
      : el('p', { className: 'muted', text: 'No connections yet.' }, [' ', button('Add one', () => actions.manage(), 'btn link')])
  ])
}
