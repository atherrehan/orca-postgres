// The connection list: one card per saved profile, with test, edit and two-step delete.
import type { ConnectionTest, ProfileView, Result } from '../../shared/protocol.ts'
import { button, el, input } from '../dom.ts'
import { describeError, describeTest, target } from '../format.ts'

export type ListActions = {
  add(): void
  edit(profile: ProfileView): void
  remove(id: string): Promise<Result<null>>
  test(id: string, password: string | undefined): Promise<Result<ConnectionTest>>
}

function badge(text: string, kind = ''): HTMLElement {
  return el('span', { className: `badge ${kind}`, text })
}

function card(profile: ProfileView, actions: ListActions): HTMLElement {
  const status = el('p', { className: 'form-message', attrs: { role: 'status' } })
  const ask = input('password', '', { placeholder: 'Password for this test', maxlength: '1024' })
  const askRow = el('div', { className: 'ask' }, [ask])
  askRow.hidden = true

  const runTest = (): void => {
    const typed = ask.value || undefined
    ask.value = ''
    status.className = 'form-message muted'
    status.textContent = 'Connecting…'
    void actions.test(profile.id, typed).then((result) => {
      if (result.ok) {
        askRow.hidden = true
        status.className = 'form-message ok'
        status.textContent = `✓ ${describeTest(result.data)}`
        return
      }
      status.className = 'form-message error'
      status.textContent = describeError(result.error)
      if (result.error.code === 'password_required' || result.error.code === 'auth_failed') {
        askRow.hidden = false
        ask.focus()
      }
    })
  }
  ask.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') runTest()
  })

  let armed: ReturnType<typeof setTimeout> | undefined
  const del = button('Delete', () => {
    if (armed === undefined) {
      del.textContent = 'Click again to delete'
      del.classList.add('danger')
      armed = setTimeout(() => {
        armed = undefined
        del.textContent = 'Delete'
        del.classList.remove('danger')
      }, 4000)
      return
    }
    clearTimeout(armed)
    void actions.remove(profile.id).then((result) => {
      if (!result.ok) {
        status.className = 'form-message error'
        status.textContent = describeError(result.error)
      }
    })
  }, 'btn small')

  const badges = [
    profile.production ? badge('Production', 'danger') : null,
    profile.readOnly ? badge('Read-only') : null,
    profile.tls.mode === 'disable' ? badge('No TLS', 'danger') : profile.tls.mode === 'verify-ca' ? badge('TLS: CA only', 'warn') : null,
    profile.auth.kind === 'password' ? badge(profile.hasPassword ? 'Password saved' : 'Asks for password') : badge('Entra ID')
  ]

  return el('li', { className: `card color-${profile.color}` }, [
    el('div', { className: 'card-head' }, [el('strong', { text: profile.name })]),
    el('p', { className: 'muted small mono', text: target(profile) }),
    el('div', { className: 'badges' }, badges),
    el('div', { className: 'actions' }, [
      button('Test', runTest, 'btn small'),
      button('Edit', () => actions.edit(profile), 'btn small'),
      del
    ]),
    askRow,
    status
  ])
}

export function connectionList(profiles: ProfileView[], actions: ListActions): HTMLElement {
  return el('section', { className: 'list' }, [
    el('div', { className: 'list-head' }, [
      el('h2', { text: 'Connections' }),
      button('+ Add', () => actions.add(), 'btn small primary')
    ]),
    profiles.length
      ? el('ul', { className: 'cards' }, profiles.map((p) => card(p, actions)))
      : el('p', { className: 'muted', text: 'No connections yet. Add one to get started.' })
  ])
}
