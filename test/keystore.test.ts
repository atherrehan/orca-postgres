import { assert, test } from 'orca/testing'
import { KeyStore, validatePassword, type KeyringStatus, type SecretsPort } from '../src/worker/keystore.ts'
import { StudioError } from '../src/shared/errors.ts'

function port(protection: KeyringStatus = 'os-keyring') {
  const data = new Map<string, string>()
  const p: SecretsPort = {
    protection: async () => protection,
    get: async (k) => data.get(k) ?? null,
    set: async (k, v) => {
      data.set(k, v)
    },
    delete: async (k) => {
      data.delete(k)
    }
  }
  return { p, data }
}

test('passwords are saved per profile and only with the OS keyring', async () => {
  const { p, data } = port()
  const keys = new KeyStore(p)
  await keys.savePassword('id-1', 'secret')
  assert.equal(await keys.password('id-1'), 'secret')
  assert.equal(await keys.hasPassword('id-2'), false)
  await keys.forgetPassword('id-1')
  assert.equal(data.size, 0)

  const none = new KeyStore(port('unavailable').p)
  await assert.rejects(none.savePassword('id', 'secret'), (e: unknown) => e instanceof StudioError && e.code === 'keyring_unavailable')
})

test('password shape', () => {
  assert.equal(validatePassword(' spaces are fine '), ' spaces are fine ')
  for (const bad of ['', 'a\u0000b', 'x'.repeat(1025), 42, null]) {
    assert.throws(() => validatePassword(bad), (e: unknown) => e instanceof StudioError && e.code === 'password_required')
  }
})
