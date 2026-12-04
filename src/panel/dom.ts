// Tiny DOM helpers. Text is only ever set with textContent, never innerHTML.
export type Child = Node | string | null | undefined | false

export type Props = {
  className?: string
  text?: string
  attrs?: Record<string, string>
  on?: { [K in keyof HTMLElementEventMap]?: (event: HTMLElementEventMap[K]) => void }
}

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Props = {},
  children: Child[] = []
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (props.className) node.className = props.className
  if (props.text !== undefined) node.textContent = props.text
  for (const [name, value] of Object.entries(props.attrs ?? {})) node.setAttribute(name, value)
  for (const [name, handler] of Object.entries(props.on ?? {})) node.addEventListener(name, handler as EventListener)
  for (const child of children) if (child) node.append(child)
  return node
}

export function button(text: string, onClick: () => void, className = 'btn'): HTMLButtonElement {
  return el('button', { className, text, attrs: { type: 'button' }, on: { click: () => onClick() } })
}

/** A labelled form row. */
export function field(label: string, control: HTMLElement, hint?: string): HTMLElement {
  const id = control.id || `f-${Math.random().toString(36).slice(2, 9)}`
  control.id = id
  return el('div', { className: 'field' }, [
    el('label', { text: label, attrs: { for: id } }),
    control,
    hint ? el('p', { className: 'hint', text: hint }) : null
  ])
}

export function input(type: string, value: string, attrs: Record<string, string> = {}): HTMLInputElement {
  const node = el('input', { className: 'input', attrs: { type, spellcheck: 'false', autocomplete: 'off', ...attrs } })
  node.value = value
  return node
}

export function select<T extends string>(options: { value: T; label: string; disabled?: boolean }[], value: T): HTMLSelectElement {
  const node = el('select', { className: 'input' })
  for (const option of options) {
    const item = el('option', { text: option.label, attrs: { value: option.value } })
    item.disabled = option.disabled === true
    item.selected = option.value === value
    node.append(item)
  }
  return node
}

/** Copies through a hidden textarea: plugin frames refuse navigator.clipboard. */
export function copyText(text: string): boolean {
  const area = el('textarea', { attrs: { readonly: '', 'aria-hidden': 'true' } })
  area.value = text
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

export function checkbox(label: string, checked: boolean): { row: HTMLElement; box: HTMLInputElement } {
  const box = el('input', { attrs: { type: 'checkbox' } })
  box.checked = checked
  return { row: el('label', { className: 'check' }, [box, el('span', { text: label })]), box }
}
