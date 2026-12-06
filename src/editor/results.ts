// The results area under the editor: Data Output (one grid per result set) and Messages.
import type { PublicError } from '../shared/errors.ts'
import type { Result, RowPage, StatementResult } from '../shared/protocol.ts'
import { Grid } from './grid.ts'

type PageLoad = (index: number, offset: number, limit: number) => Promise<Result<RowPage>>

const $ = (id: string): HTMLElement => document.getElementById(id) as HTMLElement

export class Results {
  readonly #dataTab = $('tab-data') as HTMLButtonElement
  readonly #messagesTab = $('tab-messages') as HTMLButtonElement
  readonly #dataPane = $('data')
  readonly #messagesPane = $('messages')
  readonly #picker = $('result-picker') as HTMLSelectElement
  readonly #gridHost = $('grid')
  readonly #loadPage: PageLoad
  #results: StatementResult[] = []
  #grid: Grid | null = null
  #shown = -1

  constructor(loadPage: PageLoad) {
    this.#loadPage = loadPage
    this.#dataTab.addEventListener('click', () => this.tab('data'))
    this.#messagesTab.addEventListener('click', () => this.tab('messages'))
    this.#picker.addEventListener('change', () => void this.show(Number(this.#picker.value)))
    $('copy')?.addEventListener('click', () => this.#grid?.copy(false))
    $('copy-headers')?.addEventListener('click', () => this.#grid?.copy(true))
  }

  tab(which: 'data' | 'messages'): void {
    const data = which === 'data'
    this.#dataTab.classList.toggle('selected', data)
    this.#messagesTab.classList.toggle('selected', !data)
    this.#dataTab.setAttribute('aria-selected', String(data))
    this.#messagesTab.setAttribute('aria-selected', String(!data))
    this.#dataPane.hidden = !data
    this.#messagesPane.hidden = data
  }

  reset(): void {
    this.#results = []
    this.#grid = null
    this.#shown = -1
    this.#picker.replaceChildren()
    this.#picker.hidden = true
    this.#gridHost.replaceChildren(placeholder('Running…'))
    this.#messagesPane.replaceChildren()
    this.#dataTab.disabled = false
  }

  message(text: string, kind: '' | 'ok' | 'error' | 'notice' | 'muted' = ''): void {
    const line = document.createElement('div')
    line.className = kind
    line.textContent = text
    this.#messagesPane.append(line)
    this.#messagesPane.scrollTop = this.#messagesPane.scrollHeight
  }

  error(error: PublicError, where: string): void {
    const parts = [`ERROR: ${error.detail ?? error.message}`]
    if (error.sqlstate) parts.push(`SQLSTATE ${error.sqlstate}`)
    if (where) parts.push(where)
    this.message(parts.join(' · '), 'error')
  }

  add(result: StatementResult): void {
    this.#results.push(result)
    if (result.columns.length === 0) return
    const option = new Option(`Result ${result.index + 1}: ${result.rowCount}${result.truncated ? '+' : ''} rows`, String(result.index))
    this.#picker.append(option)
    this.#picker.hidden = this.#picker.options.length < 2
    if (this.#shown === -1) void this.show(result.index)
  }

  /** Called when a run ends: shows Messages if nothing returned rows. */
  finish(): void {
    if (this.#shown === -1) {
      this.#gridHost.replaceChildren(placeholder('No rows returned. See Messages.'))
      this.tab('messages')
    }
  }

  async show(index: number): Promise<void> {
    const result = this.#results.find((r) => r.index === index)
    if (!result) return
    this.#shown = index
    this.#picker.value = String(index)
    this.tab('data')
    if (result.rowCount === 0) {
      this.#gridHost.replaceChildren(placeholder(`No rows. Columns: ${result.columns.map((c) => c.name).join(', ')}`))
      return
    }
    const first = await this.#loadPage(index, 0, 200)
    if (this.#shown !== index) return
    if (!first.ok) {
      this.#gridHost.replaceChildren(placeholder(first.error.message))
      return
    }
    this.#grid = new Grid(result.columns, result.rowCount, first.data, async (offset, limit) => {
      const page = await this.#loadPage(index, offset, limit)
      return page.ok ? page.data : null
    })
    this.#gridHost.replaceChildren(this.#grid.element)
  }
}

function placeholder(text: string): HTMLElement {
  const p = document.createElement('p')
  p.className = 'placeholder muted'
  p.textContent = text
  return p
}
