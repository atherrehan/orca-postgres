// A plain-DOM data grid that draws only the rows in view, so large results stay fast. Rows are
// fetched from the worker page by page as the person scrolls. Values are set with textContent only.
import type { ResultColumn, RowPage } from '../shared/protocol.ts'

const ROW_H = 22
const PAGE = 200
const OVERSCAN = 8
const NUM_W = 52

type PageLoader = (offset: number, limit: number) => Promise<RowPage | null>
type Cell = { row: number; col: number }

export function columnWidths(columns: ResultColumn[], sample: (string | null)[][]): number[] {
  return columns.map((c, i) => {
    let chars = Math.max(c.name.length, c.type.length * 0.8)
    for (const row of sample.slice(0, 100)) chars = Math.max(chars, Math.min((row[i] ?? 'NULL').length, 60))
    return Math.round(Math.min(360, Math.max(64, chars * 7.4 + 18)))
  })
}

/** Tab-separated text for a block of rows, optionally with a header line. Tabs/newlines are flattened. */
export function toTsv(columns: ResultColumn[], rows: (string | null)[][], withHeaders: boolean): string {
  const clean = (v: string | null): string => (v === null ? '' : v.replace(/[\t\r\n]+/g, ' '))
  const lines = rows.map((r) => r.map(clean).join('\t'))
  return (withHeaders ? [columns.map((c) => c.name).join('\t'), ...lines] : lines).join('\n')
}

export class Grid {
  readonly element: HTMLElement
  readonly #viewport: HTMLElement
  readonly #head: HTMLElement
  readonly #body: HTMLElement
  readonly #loadPage: PageLoader
  readonly #columns: ResultColumn[]
  readonly #rowCount: number
  readonly #cache = new Map<number, (string | null)[]>()
  readonly #loading = new Set<number>()
  #widths: number[]
  #anchor: Cell | null = null
  #focus: Cell | null = null
  #frame = 0

  constructor(columns: ResultColumn[], rowCount: number, first: RowPage, loadPage: PageLoader) {
    this.#columns = columns
    this.#rowCount = rowCount
    this.#loadPage = loadPage
    first.rows.forEach((row, i) => this.#cache.set(first.offset + i, row))
    this.#widths = columnWidths(columns, first.rows)

    this.#head = document.createElement('div')
    this.#head.className = 'grid-head'
    this.#body = document.createElement('div')
    this.#body.className = 'grid-body'
    this.#viewport = document.createElement('div')
    this.#viewport.className = 'grid-viewport'
    this.#viewport.tabIndex = 0
    this.#viewport.append(this.#head, this.#body)
    this.element = this.#viewport

    const total = NUM_W + this.#widths.reduce((a, b) => a + b, 0)
    this.#head.style.width = `${total}px`
    this.#body.style.width = `${total}px`
    this.#body.style.height = `${rowCount * ROW_H}px`
    this.#renderHead()

    this.#viewport.addEventListener('scroll', () => this.#schedule())
    this.#viewport.addEventListener('mousedown', (e) => this.#select(e))
    this.#viewport.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c') {
        e.preventDefault()
        this.copy(false)
      }
    })
    new ResizeObserver(() => this.#schedule()).observe(this.#viewport)
    this.#schedule()
  }

  #renderHead(): void {
    const cells: HTMLElement[] = [this.#cell('#', NUM_W, 'num head')]
    this.#columns.forEach((c, i) => {
      const cell = this.#cell('', this.#widths[i] ?? 80, 'head')
      const name = document.createElement('span')
      name.className = 'col-name'
      name.textContent = c.name
      const type = document.createElement('span')
      type.className = 'col-type'
      type.textContent = c.type
      cell.append(name, type)
      cell.title = `${c.name} (${c.type})`
      cells.push(cell)
    })
    this.#head.replaceChildren(...cells)
  }

  #cell(text: string, width: number, className: string): HTMLElement {
    const cell = document.createElement('div')
    cell.className = `cell ${className}`
    cell.style.width = `${width}px`
    if (text) cell.textContent = text
    return cell
  }

  #schedule(): void {
    if (this.#frame) return
    this.#frame = requestAnimationFrame(() => {
      this.#frame = 0
      this.#render()
    })
  }

  #inSelection(row: number, col: number): boolean {
    if (!this.#anchor || !this.#focus) return false
    const [r0, r1] = [Math.min(this.#anchor.row, this.#focus.row), Math.max(this.#anchor.row, this.#focus.row)]
    const [c0, c1] = [Math.min(this.#anchor.col, this.#focus.col), Math.max(this.#anchor.col, this.#focus.col)]
    return row >= r0 && row <= r1 && col >= c0 && col <= c1
  }

  #render(): void {
    const headH = this.#head.offsetHeight
    const top = Math.max(0, this.#viewport.scrollTop - headH)
    const first = Math.max(0, Math.floor(top / ROW_H) - OVERSCAN)
    const last = Math.min(this.#rowCount, Math.ceil((top + this.#viewport.clientHeight) / ROW_H) + OVERSCAN)
    const rows: HTMLElement[] = []
    for (let r = first; r < last; r++) {
      const data = this.#cache.get(r)
      if (!data) this.#load(r)
      const row = document.createElement('div')
      row.className = 'grid-row'
      row.style.top = `${r * ROW_H}px`
      row.append(this.#cell(String(r + 1), NUM_W, 'num'))
      this.#columns.forEach((_, c) => {
        const value = data ? data[c] ?? null : undefined
        const cell = this.#cell('', this.#widths[c] ?? 80, value === null ? 'null' : '')
        cell.textContent = value === undefined ? '…' : value === null ? 'NULL' : value
        cell.dataset.row = String(r)
        cell.dataset.col = String(c)
        if (this.#inSelection(r, c)) cell.classList.add('selected')
        row.append(cell)
      })
      rows.push(row)
    }
    this.#body.replaceChildren(...rows)
  }

  #load(row: number): void {
    const page = Math.floor(row / PAGE)
    if (this.#loading.has(page)) return
    this.#loading.add(page)
    void this.#loadPage(page * PAGE, PAGE).then((result) => {
      result?.rows.forEach((r, i) => this.#cache.set(result.offset + i, r))
      this.#schedule()
    })
  }

  #select(event: MouseEvent): void {
    const target = (event.target as HTMLElement).closest<HTMLElement>('.cell[data-row]')
    if (!target) return
    const cell = { row: Number(target.dataset.row), col: Number(target.dataset.col) }
    if (event.shiftKey && this.#anchor) this.#focus = cell
    else {
      this.#anchor = cell
      this.#focus = cell
    }
    this.#viewport.focus()
    this.#schedule()
  }

  /** Copies the selected cells (or every loaded row when nothing is selected) as TSV. */
  copy(withHeaders: boolean): string {
    let rows: (string | null)[][]
    let columns = this.#columns
    if (this.#anchor && this.#focus) {
      const [r0, r1] = [Math.min(this.#anchor.row, this.#focus.row), Math.max(this.#anchor.row, this.#focus.row)]
      const [c0, c1] = [Math.min(this.#anchor.col, this.#focus.col), Math.max(this.#anchor.col, this.#focus.col)]
      columns = this.#columns.slice(c0, c1 + 1)
      rows = []
      for (let r = r0; r <= r1; r++) rows.push((this.#cache.get(r) ?? []).slice(c0, c1 + 1))
    } else {
      rows = [...this.#cache.keys()].sort((a, b) => a - b).map((k) => this.#cache.get(k) ?? [])
    }
    const tsv = toTsv(columns, rows, withHeaders)
    copyToClipboard(tsv)
    return tsv
  }
}

/** Copies through a hidden textarea: plugin frames refuse navigator.clipboard. */
export function copyToClipboard(text: string): boolean {
  const area = document.createElement('textarea')
  area.value = text
  area.setAttribute('readonly', '')
  area.style.position = 'fixed'
  area.style.opacity = '0'
  document.body.append(area)
  area.select()
  let ok = false
  try {
    ok = document.execCommand('copy')
  } catch {
    ok = false
  }
  area.remove()
  return ok
}
