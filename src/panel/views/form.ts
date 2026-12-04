// Add / edit a connection. The password typed here goes to the worker once (to save in the OS
// keyring, or to test) and the field is cleared straight after; the panel never reads a saved one.
import type { PublicError } from '../../shared/errors.ts'
import {
  COLORS,
  type ConnectionTest,
  type ProfileDraft,
  type ProfileView,
  type Result,
  type TlsMode
} from '../../shared/protocol.ts'
import { button, checkbox, el, field, input, select } from '../dom.ts'
import { describeError, describeTest } from '../format.ts'

export type FormActions = {
  save(profile: ProfileDraft, password: string | null | undefined): Promise<Result<ProfileView>>
  test(draft: ProfileDraft, password: string | undefined): Promise<Result<ConnectionTest>>
  done(): void
}

const TLS_OPTIONS: { value: TlsMode; label: string }[] = [
  { value: 'verify-full', label: 'Verify certificate and host name (recommended)' },
  { value: 'verify-ca', label: 'Verify certificate only' },
  { value: 'disable', label: 'Disable TLS (insecure)' }
]

export function profileForm(existing: ProfileView | null, keyringOk: boolean, actions: FormActions): HTMLElement {
  const name = input('text', existing?.name ?? '', { maxlength: '64', placeholder: 'e.g. Local dev' })
  const host = input('text', existing?.host ?? 'localhost', { maxlength: '253' })
  const port = input('number', String(existing?.port ?? 5432), { min: '1', max: '65535' })
  const database = input('text', existing?.database ?? 'postgres', { maxlength: '63' })
  const user = input('text', existing?.user ?? 'postgres', { maxlength: '128' })
  const authKind = select(
    [
      { value: 'password', label: 'User name and password' },
      { value: 'entra', label: 'Microsoft Entra ID (next version)', disabled: true }
    ],
    'password'
  )
  const password = input('password', '', { maxlength: '1024', placeholder: existing?.hasPassword ? '●●●●●●●● (saved)' : '' })
  const remember = checkbox('Remember in the OS keyring', keyringOk && (existing ? existing.auth.kind === 'password' && existing.auth.remember : true))
  remember.box.disabled = !keyringOk
  let forget = false
  const forgetButton = existing?.hasPassword
    ? button('Forget saved password', () => {
        forget = true
        password.placeholder = ''
        forgetButton?.remove()
      }, 'btn link')
    : null

  const tlsMode = select(TLS_OPTIONS, existing?.tls.mode ?? 'verify-full')
  const tlsWarning = el('p', { className: 'warn small' })
  const caPem = el('textarea', { className: 'input mono', attrs: { rows: '4', spellcheck: 'false', placeholder: '-----BEGIN CERTIFICATE-----' } })
  caPem.value = existing?.tls.caPem ?? ''
  const readOnly = checkbox('Read-only (the server refuses writes)', existing?.readOnly ?? false)
  const production = checkbox('Production (confirm dangerous statements)', existing?.production ?? false)
  const color = select(COLORS.map((c) => ({ value: c, label: c === 'none' ? 'No colour' : c[0]!.toUpperCase() + c.slice(1) })), existing?.color ?? 'none')
  const message = el('p', { className: 'form-message', attrs: { role: 'status' } })

  const updateTlsWarning = (): void => {
    tlsWarning.textContent =
      tlsMode.value === 'disable'
        ? 'Without TLS, your password and data travel in plain text. Only use this for a local server.'
        : tlsMode.value === 'verify-ca'
          ? 'The certificate is checked, but not that it belongs to this host name.'
          : ''
  }
  tlsMode.addEventListener('change', updateTlsWarning)
  updateTlsWarning()

  const draft = (): ProfileDraft => {
    const d: ProfileDraft = {
      name: name.value,
      host: host.value,
      port: Number(port.value),
      database: database.value,
      user: user.value,
      auth: { kind: 'password', remember: remember.box.checked },
      tls: caPem.value.trim() ? { mode: tlsMode.value as TlsMode, caPem: caPem.value } : { mode: tlsMode.value as TlsMode },
      readOnly: readOnly.box.checked,
      production: production.box.checked,
      color: color.value as ProfileDraft['color']
    }
    if (existing) d.id = existing.id
    return d
  }

  const show = (kind: 'ok' | 'error' | 'muted', text: string): void => {
    message.className = `form-message ${kind}`
    message.textContent = text
  }
  const showError = (error: PublicError): void => {
    show('error', describeError(error))
  }

  const busy = (on: boolean): void => {
    for (const b of [saveButton, testButton]) b.disabled = on
  }

  const testButton = button('Test connection', () => {
    busy(true)
    show('muted', 'Connecting…')
    const typed = password.value || undefined
    void actions.test(draft(), typed).then((result) => {
      busy(false)
      if (result.ok) show('ok', `✓ ${describeTest(result.data)}`)
      else showError(result.error)
    })
  })

  const saveButton = button('Save', () => {
    busy(true)
    const typed = password.value
    password.value = ''
    const pw = forget ? null : typed !== '' ? typed : undefined
    void actions.save(draft(), pw).then((result) => {
      busy(false)
      if (result.ok) actions.done()
      else showError(result.error)
    })
  }, 'btn primary')

  return el('section', { className: 'form' }, [
    el('h2', { text: existing ? `Edit ${existing.name}` : 'New connection' }),
    field('Name', name),
    field('Host', host, 'Host name or IP address only.'),
    el('div', { className: 'row2' }, [field('Port', port), field('Database', database)]),
    field('User', user),
    field('Authentication', authKind),
    field('Password', password, keyringOk ? undefined : 'No OS keyring is available, so the password is asked for each time.'),
    remember.row,
    forgetButton,
    field('TLS', tlsMode),
    tlsWarning,
    el('details', {}, [el('summary', { text: 'Custom CA certificate (optional)' }), caPem]),
    readOnly.row,
    production.row,
    field('Colour', color),
    el('div', { className: 'actions' }, [testButton, saveButton, button('Cancel', () => actions.done())]),
    message
  ])
}
