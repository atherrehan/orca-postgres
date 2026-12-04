import { assert, test } from 'orca/testing'
import { ident, qualified, quoteIdent, selectTop } from '../src/shared/sql.ts'

test('identifiers are quoted only when needed, and safely', () => {
  assert.equal(ident('users'), 'users')
  assert.equal(ident('Users'), '"Users"')
  assert.equal(ident('my table'), '"my table"')
  assert.equal(ident('select'), '"select"')
  assert.equal(ident('1abc'), '"1abc"')
  assert.equal(quoteIdent('a"b'), '"a""b"')
  assert.equal(quoteIdent('x"; drop table y; --'), '"x""; drop table y; --"')
  assert.equal(quoteIdent('nul\u0000byte'), '"nulbyte"')
})

test('qualified names and SELECT text', () => {
  assert.equal(qualified('public', 'Order Items'), 'public."Order Items"')
  assert.equal(selectTop('sales', 'orders'), 'SELECT * FROM sales.orders\nLIMIT 100;\n')
})
