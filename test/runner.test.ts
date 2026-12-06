import { assert, test } from 'orca/testing'
import { MemoryBudget, nextTxState } from '../src/worker/db/runner.ts'

test('re-check #4: one memory budget is shared and released', () => {
  const budget = new MemoryBudget(100)
  assert.ok(budget.reserve(60))
  assert.ok(!budget.reserve(50), 'over the shared limit')
  budget.release(60)
  assert.ok(budget.reserve(100))
  budget.release(1000)
  assert.equal(budget.used, 0, 'never below zero')
})
import { columnWidths, toTsv } from '../src/editor/grid.ts'

test('transaction state follows command tags', () => {
  assert.equal(nextTxState('idle', 'BEGIN', 'begin'), 'active')
  assert.equal(nextTxState('idle', 'START TRANSACTION', 'start transaction'), 'active')
  assert.equal(nextTxState('active', 'INSERT', 'insert into t values (1)'), 'active')
  assert.equal(nextTxState('active', 'COMMIT', 'commit'), 'idle')
  assert.equal(nextTxState('active', 'COMMIT', 'end'), 'idle')
  assert.equal(nextTxState('active', 'ROLLBACK', 'rollback'), 'idle')
  assert.equal(nextTxState('failed', 'ROLLBACK', 'abort'), 'idle')
  assert.equal(nextTxState('failed', 'ROLLBACK', 'ROLLBACK TO SAVEPOINT s1'), 'failed', 'rolling back to a savepoint keeps the transaction')
  assert.equal(nextTxState('active', 'ROLLBACK', 'rollback transaction to s1'), 'active')
  assert.equal(nextTxState('active', 'PREPARE TRANSACTION', "prepare transaction 'x'"), 'idle')
  assert.equal(nextTxState('idle', 'SELECT', 'select 1'), 'idle')
})

test('copied cells are tab-separated, with tabs and newlines in values flattened', () => {
  const cols = [
    { name: 'id', type: 'integer' },
    { name: 'note', type: 'text' }
  ]
  assert.equal(toTsv(cols, [['1', 'a\tb\nc'], ['2', null]], true), 'id\tnote\n1\ta b c\n2\t')
  assert.equal(toTsv(cols, [['1', 'x']], false), '1\tx')
})

test('column widths fit names and values within bounds', () => {
  const widths = columnWidths(
    [
      { name: 'id', type: 'integer' },
      { name: 'description', type: 'text' }
    ],
    [['1', 'x'.repeat(500)]]
  )
  assert.ok((widths[0] ?? 0) >= 64)
  assert.equal(widths[1], 360, 'long values are capped')
})
