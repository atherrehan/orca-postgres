import { assert, test } from 'orca/testing'
import { headerChange, readConnectionName, writeConnectionName } from '../src/editor/header.ts'

test('headerChange edits only the first-line header, or inserts one', () => {
  assert.deepEqual(headerChange('-- connection: old\nselect 1;', 'new'), { from: 0, to: 18, insert: '-- connection: new' })
  assert.deepEqual(headerChange('select 1;', 'dev'), { from: 0, to: 0, insert: '-- connection: dev\n' })
  const evil = headerChange('select 1;', 'x\ndrop table t;')
  assert.equal(evil.insert.split('\n').filter(Boolean).length, 1, 'a name can never add a line')
})

test('reads the connection name from the first line', () => {
  assert.equal(readConnectionName('-- connection: Local dev\nselect 1;'), 'Local dev')
  assert.equal(readConnectionName('--connection:prod\n'), 'prod')
  assert.equal(readConnectionName('-- connection: \nselect 1;'), null)
  assert.equal(readConnectionName('select 1;'), null)
  assert.equal(readConnectionName('select 1;\n-- connection: later'), null, 'only the first line counts')
})

test('writes or replaces the header, keeping the rest', () => {
  assert.equal(writeConnectionName('select 1;', 'dev'), '-- connection: dev\nselect 1;')
  assert.equal(writeConnectionName('-- connection: old\nselect 1;', 'new'), '-- connection: new\nselect 1;')
})

test('a name can never inject a second line', () => {
  const doc = writeConnectionName('select 1;', 'a\r\ndrop table x;')
  assert.equal(doc.split('\n').length, 2)
  assert.equal(readConnectionName(doc), 'a  drop table x;')
})
