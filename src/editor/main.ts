// Query Tool (custom editor for .pgsql, optional for .sql). M0: CodeMirror with the PostgreSQL
// dialect synced to the document, pgAdmin-style toolbar shell. Execution arrives in M5.
import { EditorState, Prec } from '@codemirror/state'
import { EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter, drawSelection } from '@codemirror/view'
import { defaultKeymap, history, historyKeymap, toggleComment } from '@codemirror/commands'
import { bracketMatching, indentOnInput } from '@codemirror/language'
import { autocompletion, completionKeymap, closeBrackets } from '@codemirror/autocomplete'
import { highlightSelectionMatches, searchKeymap } from '@codemirror/search'
import { sql, PostgreSQL } from '@codemirror/lang-sql'
import { studioTheme } from './theme.ts'
import { readConnectionName } from './header.ts'

const statusEl = document.getElementById('status')
const connectionEl = document.getElementById('connection')
const positionEl = document.getElementById('position')
const messagesEl = document.getElementById('messages')

function setText(node: HTMLElement | null, text: string): void {
  if (node) node.textContent = text
}

function note(text: string): void {
  if (!messagesEl) return
  const line = document.createElement('div')
  line.textContent = text
  messagesEl.prepend(line)
}

async function main(): Promise<void> {
  const session = await orca.document!.session()

  const execute = (): boolean => {
    note('Running queries arrives in M5. Connections arrive in M1.')
    return true
  }

  const view = new EditorView({
    parent: document.getElementById('editor')!,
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
        autocompletion(),
        sql({ dialect: PostgreSQL, upperCaseKeywords: false }),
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
            setText(connectionEl, readConnectionName(update.state.doc.toString()) ?? 'No connection')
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

  session.onReplace((value) => {
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: value } })
  })

  setText(connectionEl, readConnectionName(session.value) ?? 'No connection')
  setText(statusEl, session.readOnly ? 'Read-only file' : 'Ready')
  document.getElementById('run')?.addEventListener('click', () => execute())
  view.focus()
}

main().catch((error: unknown) => note(`Editor failed to start: ${String((error as Error)?.message ?? error)}`))
