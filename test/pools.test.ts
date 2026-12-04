import { assert, test } from 'orca/testing'
import { Pools } from '../src/worker/db/pools.ts'
import type { Driver } from '../src/worker/db/connect.ts'
import type { ConnectionProfile } from '../src/shared/protocol.ts'

function fakeDriver(failFor?: string) {
  const opened: { database: string; ended: boolean }[] = []
  const driver = ((options: { database: string }) => {
    const entry = { database: options.database, ended: false }
    opened.push(entry)
    const sql = (() => (options.database === failFor ? Promise.reject(Object.assign(new Error('nope'), { code: 'ECONNREFUSED' })) : Promise.resolve([{ '?column?': 1 }]))) as unknown as {
      end: () => Promise<void>
    }
    sql.end = async () => {
      entry.ended = true
    }
    return sql
  }) as unknown as Driver
  return { driver, opened }
}

const profile = (id: string): ConnectionProfile => ({
  id,
  name: id,
  host: 'db.example.com',
  port: 5432,
  database: 'app',
  user: 'u',
  auth: { kind: 'password', remember: true },
  tls: { mode: 'verify-full' },
  readOnly: false,
  production: false,
  color: 'none'
})

const pw = async () => 'pw'

test('one pool per profile and database, reused, counted', async () => {
  const counts: number[] = []
  const { driver, opened } = fakeDriver()
  const pools = new Pools(driver, (n) => counts.push(n))
  const a = await pools.get(profile('p1'), 'app', pw)
  const b = await pools.get(profile('p1'), 'app', pw)
  assert.equal(a, b)
  await pools.get(profile('p1'), 'other', pw)
  assert.equal(pools.count, 2)
  assert.deepEqual(pools.profiles(), ['p1'])
  assert.deepEqual(counts, [1, 2])
  await pools.closeProfile('p1')
  assert.equal(pools.count, 0)
  assert.ok(opened.every((o) => o.ended))
})

test('the oldest pool is closed when the limit is reached', async () => {
  const { driver, opened } = fakeDriver()
  const pools = new Pools(driver, () => {}, 2)
  await pools.get(profile('p1'), 'a', pw)
  await pools.get(profile('p2'), 'b', pw)
  await pools.get(profile('p3'), 'c', pw)
  assert.equal(pools.count, 2)
  assert.equal(opened[0]?.ended, true)
  assert.deepEqual(pools.profiles().sort(), ['p2', 'p3'])
})

test('a pool that cannot connect is closed and not kept', async () => {
  const { driver, opened } = fakeDriver('bad')
  const pools = new Pools(driver, () => {})
  await assert.rejects(pools.get(profile('p1'), 'bad', pw))
  assert.equal(pools.count, 0)
  assert.equal(opened[0]?.ended, true)
})
