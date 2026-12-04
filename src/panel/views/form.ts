// Add / edit a connection. A password typed here goes to the worker once (to save in the OS keyring,
// or to test) and the field is cleared straight after; the panel never reads a saved one. Entra ID
// connections have no password at all: the worker gets a token for each connection.
import type { PublicError } from '../../shared/errors.ts'
import {
  COLORS,
  type AuthConfig,
  type ConnectionTest,
  type EntraAuth,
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

export type FormContext = { keyringOk: boolean; browserConfigured: boolean }

const TLS_OPTIONS: { value: TlsMode; label: string }[] = [
  { value: 'verify-full', label: 'Verify certificate and host name (recommended)' },
  { value: 'verify-ca', label: 'Verify certificate only' },
  { value: 'disable', label: 'Disable TLS (insecure)' }
]

export function profileForm(existing: ProfileView | null, ctx: FormContext, actions: FormActions): HTMLElement {
  const entra = existing?.auth.kind === 'entra' ? existing.auth : null
  const name = input('text', existing?.name ?? '', { maxlength: '64', placeholder: 'e.g. Local dev' })
  const host = input('text', existing?.host ?? 'localhost', { maxlength: '253' })
  const port = input('number', String(existing?.port ?? 5432), { min: '1', max: '65535' })
  const database = input('text', existing?.database ?? 'postgres', { maxlength: '63' })
  const user = input('text', existing?.user ?? 'postgres', { maxlength: '128' })
  const userHint = el('p', { className: 'hint' })

  const authKind = select(
    [
      { value: 'password', label: 'User name and password' },
      { value: 'entra', label: 'Microsoft Entra ID' }
    ],
    existing?.auth.kind ?? 'password'
  )

  // Password section
  const password = input('password', '', { maxlength: '1024', placeholder: existing?.hasPassword ? '●●●●●●●● (saved)' : '' })
  const remember = checkbox('Remember in the OS keyring', ctx.keyringOk && (existing?.auth.kind === 'password' ? existing.auth.remember : true))
  remember.box.disabled = !ctx.keyringOk
  let forget = false
  const forgetButton = existing?.hasPassword
    ? button('Forget saved password', () => {
        forget = true
        password.placeholder = ''
        forgetButton?.remove()
      }, 'btn link')
    : null
  const passwordSection = el('div', { className: 'group' }, [
    field('Password', password, ctx.keyringOk ? undefined : 'No OS keyring is available, so the password is asked for each time.'),
    remember.row,
    forgetButton
  ])

  // Entra section
  const source = select(
    [
      { value: 'azure-cli', label: 'Azure CLI (uses your `az login`)' },
      { value: 'browser', label: 'Browser sign-in with Microsoft (MFA)' }
    ],
    entra?.source ?? 'azure-cli'
  )
  const scope = select(
    [
      { value: 'azure-flexible', label: 'Azure Database for PostgreSQL' },
      { value: 'cosmos', label: 'Azure Cosmos DB for PostgreSQL' },
      { value: 'custom', label: 'Custom scope' }
    ],
    entra?.scope ?? 'azure-flexible'
  )
  const customScope = input('text', entra?.customScope ?? '', { maxlength: '256', placeholder: 'https://…/.default' })
  const customRow = field('Custom scope', customScope, 'An https scope ending in /.default.')
  const browserNote = el('p', { className: 'hint warn' })
  const entraSection = el('div', { className: 'group' }, [field('Token from', source), browserNote, field('Service', scope), customRow])

  const tlsMode = select(TLS_OPTIONS, existing?.tls.mode ?? 'verify-full')
  const tlsWarning = el('p', { className: 'warn small' })
  const caPem = el('textarea', { className: 'input mono', attrs: { rows: '4', spellcheck: 'false', placeholder: '-----BEGIN CERTIFICATE-----' } })
  caPem.value = existing?.tls.caPem ?? ''
  const readOnly = checkbox('Read-only (the server refuses writes)', existing?.readOnly ?? false)
  const production = checkbox('Production (confirm dangerous statements)', existing?.production ?? false)
  const color = select(COLORS.map((c) => ({ value: c, label: c === 'none' ? 'No colour' : c[0]!.toUpperCase() + c.slice(1) })), existing?.color ?? 'none')
  const message = el('p', { className: 'form-message', attrs: { role: 'status' } })

  const sync = (): void => {
    const isEntra = authKind.value === 'entra'
    passwordSection.hidden = isEntra
    entraSection.hidden = !isEntra
    customRow.hidden = scope.value !== 'custom'
    userHint.textContent = isEntra ? 'Your Entra sign-in name (e.g. name@company.com), or the Entra group name the server knows.' : ''
    browserNote.textContent =
      isEntra && source.value === 'browser' && !ctx.browserConfigured
        ? 'Browser sign-in needs your Entra app (client) ID in PostgreSQL Studio settings first.'
        : ''
    if (isEntra && tlsMode.value === 'disable') tlsMode.value = 'verify-full'
    tlsWarning.textContent =
      tlsMode.value === 'disable'
        ? 'Without TLS, your password and data travel in plain text. Only use this for a local server.'
        : tlsMode.value === 'verify-ca'
          ? 'The certificate is checked, but not that it belongs to this host name.'
          : ''
  }
  for (const control of [authKind, source, scope, tlsMode]) control.addEventListener('change', sync)
  sync()

  const authConfig = (): AuthConfig => {
    if (authKind.value !== 'entra') return { kind: 'password', remember: remember.box.checked }
    const a: EntraAuth = { kind: 'entra', source: source.value as EntraAuth['source'], scope: scope.value as EntraAuth['scope'] }
    if (a.scope === 'custom') a.customScope = customScope.value.trim()
    return a
  }

  const draft = (): ProfileDraft => {
    const d: ProfileDraft = {
      name: name.value,
      host: host.value,
      port: Number(port.value),
      database: database.value,
      user: user.value,
      auth: authConfig(),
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
  const showError = (error: PublicError): void => show('error', describeError(error))
  const busy = (on: boolean): void => {
    for (const b of [saveButton, testButton]) b.disabled = on
  }

  const testButton = button('Test connection', () => {
    busy(true)
    show('muted', authKind.value === 'entra' ? 'Getting a Microsoft token and connecting…' : 'Connecting…')
    const typed = authKind.value === 'password' ? password.value || undefined : undefined
    void actions.test(draft(), typed).then((result) => {
      busy(false)
      if (result.ok) show('ok', `✓ ${describeTest(result.data)}`)
      else if (result.error.code === 'signin_required') show('error', 'Save first, then use “Sign in with Microsoft” on the connection.')
      else showError(result.error)
    })
  })

  const saveButton = button('Save', () => {
    busy(true)
    const typed = password.value
    password.value = ''
    const pw = authKind.value === 'entra' ? null : forget ? null : typed !== '' ? typed : undefined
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
    userHint,
    field('Authentication', authKind),
    passwordSection,
    entraSection,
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
