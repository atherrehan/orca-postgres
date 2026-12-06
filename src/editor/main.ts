// Query Tool (custom editor for .pgsql, optional for .sql): CodeMirror with the PostgreSQL dialect,
// a connection picker that writes only the connection's name into the file's first line, and
// autocompletion from that connection's real schema. Running queries arrives in M5.
import { Compartment, EditorState, Prec } from '@codemirror/state'
import { EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter, drawSelection } from '@codemirror/view'
import { defaultKeymap, history, historyKeymap, toggleComment } from '@codemirror/commands'
import { bracketMatching, indentOnInput } from '@codemirror/language'
import { autocompletion, completionKeymap, closeBrackets } from '@codemirror/autocomplete'
import { highlightSelectionMatches, searchKeymap } from '@codemirror/search'
import { sql, PostgreSQL } from '@codemirror/lang-sql'
import type { ProfileView, Result, CompletionSchema } from '../shared/protocol.ts'
import { studioTheme } from './theme.ts'
import { headerChange, readConnectionName } from './header.ts'
import { defaultSchemaOf, describeSchema, toNamespace } from './completion.ts'

const $ = (id: string): HTMLElement | null => document.getElementById(id)
const picker = $('connection') as HTMLSelectElement | null
const badges = $('badges')
const statusEl = $('status')
const positionEl = $('position')
const messagesEl = $('messages')
const refreshButton = $('refresh-schema') as HTMLButtonElement | null

function setText(node: HTMLElement | null, text: string): void {
  if (node) node.textContent = text
}

function note(text: string, kind: '' | 'error' | 'ok' = ''): void {
  if (!messagesEl) return
  const line = document.createElement('div')
  line.className = kind
  line.textContent = `${new Date().toLocaleTimeString()}  ${text}`
  messagesEl.prepend(line)
}

function badge(text: string, kind: string): HTMLElement {
  const b = document.createElement('span')
  b.className = `badge ${kind}`
  b.textContent = text
  return b
}

async function request<T>(promise: Promise<Result<T>>): Promise<Result<T>> {
  try {
    return await promise
  } catch {
    return { ok: false, error: { code: 'internal', message: 'The plugin worker did not answer. Try again.' } }
  }
}

const language = new Compartment()
const sqlLanguage = (schema?: CompletionSchema) => {
  if (!schema) return sql({ dialect: PostgreSQL, upperCaseKeywords: false })
  const defaultSchema = defaultSchemaOf(schema)
  return sql({
    dialect: PostgreSQL,
    upperCaseKeywords: false,
    schema: toNamespace(schema),
    ...(defaultSchema ? { defaultSchema } : {})
  })
}

let profiles: ProfileView[] = []
let current: ProfileView | null = null
let schemaFor: string | null = null

async function main(): Promise<void> {
  const session = await orca.document!.session()

  const execute = (): boolean => {
    note(current ? `Running queries on “${current.name}” arrives in M5.` : 'Pick a connection first (toolbar, top left).')
    return true
  }

  const view = new EditorView({
    parent: $('editor')!,
    state: EditorState.create({
      doc: session.value,
      extensions: [
        lineNumbers(),
        highlightActiveLineGutter(),
        history(),
        drawSelection(),
        highlightActiveLine(),
        indentOnInput(),
        bracketMatching(),
        closeBrackets(),
        highlightSelectionMatches(),
        autocompletion({ activateOnTyping: true }),
        language.of(sqlLanguage()),
        studioTheme(),
        EditorState.readOnly.of(session.readOnly),
        Prec.highest(
          keymap.of([
            { key: 'F5', run: execute, preventDefault: true },
            { key: 'Mod-Enter', run: execute, preventDefault: true },
            { key: 'Mod-/', run: toggleComment }
          ])
        ),
        keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap, ...completionKeymap]),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            session.change(update.state.doc.toString())
            void bindConnection(update.state.doc.toString())
          }
          if (update.selectionSet || update.docChanged) {
            const head = update.state.selection.main.head
            const line = update.state.doc.lineAt(head)
            setText(positionEl, `Ln ${line.number}, Col ${head - line.from + 1}`)
          }
        })
      ]
    })
  })

  const loadSchema = async (force = false): Promise<void> => {
    if (!current || (!force && schemaFor === current.id)) return
    const target = current
    schemaFor = target.id
    setText(statusEl, 'Loading schema for autocomplete…')
    const result = await request(orca.plugin.request('pg.editor.schema', { id: target.id }, { timeoutMs: 60_000 }))
    if (current?.id !== target.id) return
    if (!result.ok) {
      schemaFor = null
      const hint =
        result.error.code === 'password_required' || result.error.code === 'signin_required'
          ? ' Connect to it in the PostgreSQL panel first.'
          : ''
      setText(statusEl, 'Autocomplete: keywords only')
      note(`${result.error.message}${hint}`, 'error')
      view.dispatch({ effects: language.reconfigure(sqlLanguage()) })
      return
    }
    view.dispatch({ effects: language.reconfigure(sqlLanguage(result.data)) })
    setText(statusEl, describeSchema(result.data))
  }

  const renderPicker = (): void => {
    if (!picker) return
    const wanted = readConnectionName(view.state.doc.toString())
    const options: HTMLOptionElement[] = [new Option('Choose a connection…', '')]
    for (const p of profiles) options.push(new Option(p.name, p.id, false, p.id === current?.id))
    if (wanted && !current) options.push(new Option(`Unknown: ${wanted}`, '__unknown__', false, true))
    picker.replaceChildren(...options)
    if (!current && !wanted) picker.value = ''
  }

  const renderBadges = (): void => {
    if (!badges) return
    const list: HTMLElement[] = []
    if (current?.production) list.push(badge('Production', 'danger'))
    if (current?.readOnly) list.push(badge('Read-only', ''))
    if (current) list.push(badge(`${current.database} @ ${current.host}`, 'muted'))
    badges.replaceChildren(...list)
    document.body.dataset.color = current?.color ?? 'none'
    document.body.classList.toggle('production', current?.production === true)
  }

  async function bindConnection(doc: string): Promise<void> {
    const wanted = readConnectionName(doc)
    const next = wanted ? profiles.find((p) => p.name.toLowerCase() === wanted.toLowerCase()) ?? null : null
    if (next?.id === current?.id && (next !== null || wanted === null)) return
    current = next
    renderPicker()
    renderBadges()
    if (wanted && !next) setText(statusEl, `No connection named “${wanted}”`)
    else if (!next) setText(statusEl, 'No connection')
    await loadSchema()
  }

  const loadProfiles = async (): Promise<void> => {
    try {
      profiles = await orca.plugin.request('pg.profiles.list')
    } catch {
      profiles = []
      note('Could not load connections.', 'error')
    }
    current = null
    schemaFor = null
    await bindConnection(view.state.doc.toString())
    renderPicker()
    if (!current) {
      const wanted = readConnectionName(view.state.doc.toString())
      setText(statusEl, wanted ? `No connection named “${wanted}”` : 'No connection: choose one in the toolbar')
    }
  }

  picker?.addEventListener('change', () => {
    const chosen = profiles.find((p) => p.id === picker.value)
    if (!chosen || session.readOnly) {
      renderPicker()
      return
    }
    // Only the connection's name goes into the file.
    view.dispatch({ changes: headerChange(view.state.doc.toString(), chosen.name) })
    view.focus()
  })

  refreshButton?.addEventListener('click', () => void loadSchema(true))
  $('run')?.addEventListener('click', () => execute())

  session.onReplace((value) => {
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: value } })
  })
  orca.plugin.on('pg.changed', ({ reason }) => {
    if (reason === 'profiles') void loadProfiles()
  })

  await loadProfiles()
  view.focus()
}

main().catch((error: unknown) => note(`Editor failed to start: ${String((error as Error)?.message ?? error)}`, 'error'))
