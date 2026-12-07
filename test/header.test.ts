import { assert, test } from 'orca/testing'
import { databaseChange, headerChange, readConnectionName, readDatabaseName, writeConnectionName } from '../src/editor/header.ts'

const apply = (doc: string, c: { from: number; to: number; insert: string }) => doc.slice(0, c.from) + c.insert + doc.slice(c.to)

test('the database line is read from the header block only', () => {
  assert.equal(readDatabaseName('-- connection: dev\n-- database: sales\nselect 1;'), 'sales')
  assert.equal(readDatabaseName('-- connection: dev\nselect 1;\n-- database: nope'), null, 'not after the header')
  assert.equal(readDatabaseName('-- connection: dev\n-- database: \nselect 1'), null)
})

test('databaseChange inserts, replaces and removes the database line', () => {
  const base = '-- connection: dev\nselect 1;'
  const withDb = apply(base, databaseChange(base, 'sales'))
  assert.equal(withDb, '-- connection: dev\n-- database: sales\nselect 1;')
  const replaced = apply(withDb, databaseChange(withDb, 'hr'))
  assert.equal(replaced, '-- connection: dev\n-- database: hr\nselect 1;')
  assert.equal(apply(replaced, databaseChange(replaced, null)), base)
  const evil = apply(base, databaseChange(base, 'x\ndrop table t'))
  assert.equal(evil.split('\n').length, 3, 'a name can never add a line')
})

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

test('review #3: a line separator inside a name cannot fake a database line', () => {
  const doc = '-- connection: P\u2028-- database: other\n-- database: real\nselect 1'
  assert.equal(readDatabaseName(doc), 'real')
  assert.ok(!databaseChange('-- connection: a\n', 'x\u2028-- database: y').insert.includes('\u2028'))
})
