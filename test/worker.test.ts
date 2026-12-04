import { assert, mockHost, mountWorker, test } from 'orca/testing'
import * as main from '../src/worker/main.ts'
import { VERSION } from '../src/shared/protocol.ts'

test('worker starts, answers pg.state and sets the status bar', async () => {
  const host = mockHost()
  const worker = await mountWorker(main, { host })
  assert.deepEqual(await worker.request('pg.state'), { version: VERSION, connected: 0 })
  const updates = host.callsOf('statusBar.update') as { text?: string }[]
  assert.equal(updates.at(-1)?.text, 'PG: 0 connected')
  assert.ok(worker.logs.some((line) => line.includes(VERSION)))
  await worker.deactivate()
})

test('status text', () => {
  assert.equal(main.statusText(2), 'PG: 2 connected')
})
