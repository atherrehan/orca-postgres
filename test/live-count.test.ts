// The open-connection count follows postgres.js's own open and close events.
import { assert, test } from 'orca/testing'
import { LiveConnections } from '../src/worker/db/live.ts'

test('LiveConnections counts each open connection once, per browser pool and per tab', () => {
  let changes = 0
  const live = new LiveConnections(() => changes++)
  const pool = live.hooks('browser:p1\u0000app')
  const tab = live.hooks('tab:t1')
  pool.debug(1)
  pool.debug(1) // more queries on the same connection
  pool.debug(2)
  tab.debug(1) // connection numbers are per pool: tab 1 is a different connection
  assert.deepEqual(live.counts(), { browser: 2, tabs: 1, total: 3 })
  assert.equal(changes, 3, 'only opening a new connection is a change')

  pool.onclose(2) // idle timeout
  pool.onclose(2) // a second close event is ignored
  assert.deepEqual(live.counts(), { browser: 1, tabs: 1, total: 2 })
  pool.debug(2) // reconnects on the next query
  assert.deepEqual(live.counts(), { browser: 2, tabs: 1, total: 3 })

  live.forget('tab:t1') // tab closed
  live.forget('tab:t1')
  assert.deepEqual(live.counts(), { browser: 2, tabs: 0, total: 2 })
  live.forget('browser:p1\u0000app')
  assert.deepEqual(live.counts(), { browser: 0, tabs: 0, total: 0 })
  assert.equal(changes, 7)
})
