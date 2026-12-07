// The confirmation before a risky run: lists each dangerous statement and why, before anything runs.
// Cancel is focused and Escape cancels, so Enter can never confirm by accident.
import type { Danger } from '../shared/danger.ts'

export function confirmDangers(connection: string, found: Danger[], production: boolean): Promise<boolean> {
  return new Promise((resolve) => {
    const overlay = document.createElement('div')
    overlay.className = 'overlay'
    const dialog = document.createElement('div')
    dialog.className = 'dialog'
    dialog.setAttribute('role', 'alertdialog')
    dialog.setAttribute('aria-modal', 'true')

    const title = document.createElement('h2')
    title.textContent = production ? `Run on production connection “${connection}”?` : 'Are you sure?'
    const intro = document.createElement('p')
    intro.textContent = production
      ? `${found.length} statement${found.length === 1 ? '' : 's'} need${found.length === 1 ? 's' : ''} a second look:`
      : `You are about to run ${found.length === 1 ? 'a statement' : `${found.length} statements`} on “${connection}” that cannot be undone once committed:`
    const list = document.createElement('ol')
    list.className = 'danger-list'
    for (const d of found) {
      const item = document.createElement('li')
      const reason = document.createElement('strong')
      reason.textContent = d.reason
      const where = document.createElement('span')
      where.className = 'muted'
      where.textContent = ` · statement ${d.statementIndex + 1}`
      const code = document.createElement('code')
      code.textContent = d.snippet
      item.append(reason, where, document.createElement('br'), code)
      list.append(item)
    }

    const cancel = document.createElement('button')
    cancel.type = 'button'
    cancel.textContent = 'Cancel'
    const run = document.createElement('button')
    run.type = 'button'
    run.className = 'danger'
    run.textContent = 'Run anyway'
    const actions = document.createElement('div')
    actions.className = 'dialog-actions'
    actions.append(cancel, run)

    dialog.append(title, intro, list, actions)
    overlay.append(dialog)
    document.body.append(overlay)

    const close = (ok: boolean): void => {
      document.removeEventListener('keydown', onKey, true)
      overlay.remove()
      resolve(ok)
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        close(false)
      }
    }
    document.addEventListener('keydown', onKey, true)
    cancel.addEventListener('click', () => close(false))
    run.addEventListener('click', () => close(true))
    overlay.addEventListener('click', (event) => {
      if (event.target === overlay) close(false)
    })
    cancel.focus()
  })
}
