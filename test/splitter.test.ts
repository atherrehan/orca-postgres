import { assert, test } from 'orca/testing'
import { firstKeyword, isRowQuery, splitStatements, statementAt, stripComments } from '../src/shared/splitter.ts'

const texts = (sql: string) => splitStatements(sql).map((s) => s.text)

test('splits on semicolons, trims, drops empties', () => {
  assert.deepEqual(texts('select 1; select 2 ;;\n\nselect 3'), ['select 1', 'select 2', 'select 3'])
  assert.deepEqual(texts('  ;  -- just a comment\n; /* c */ '), [])
})

test('semicolons inside strings, identifiers and comments do not split', () => {
  assert.deepEqual(texts(`select 'a;b', "x;y" from t; select 2`), [`select 'a;b', "x;y" from t`, 'select 2'])
  assert.deepEqual(texts(`select 'it''s; fine'; select 2`), [`select 'it''s; fine'`, 'select 2'])
  assert.deepEqual(texts(`select E'a\\';b'; select 2`), [`select E'a\\';b'`, 'select 2'])
  assert.deepEqual(texts(`select 1 -- a; b\n; select 2`), [`select 1 -- a; b`, 'select 2'])
  assert.deepEqual(texts(`select /* a; /* nested; */ b; */ 1; select 2`), [`select /* a; /* nested; */ b; */ 1`, 'select 2'])
})

test('dollar-quoted bodies keep their semicolons; $1 is a parameter, not a quote', () => {
  const fn = `create function f() returns int as $$ begin return 1; end; $$ language plpgsql`
  assert.deepEqual(texts(`${fn}; select 2`), [fn, 'select 2'])
  const tagged = `do $body$ begin perform 1; raise notice '$$'; end $body$`
  assert.deepEqual(texts(`${tagged}; select 3`), [tagged, 'select 3'])
  assert.deepEqual(texts(`select $1; select a$b$c from t`), ['select $1', 'select a$b$c from t'])
})

test('unterminated quotes swallow the rest instead of splitting wrongly', () => {
  assert.deepEqual(texts(`select 'open; select 2`), [`select 'open; select 2`])
})

test('offsets point back into the original script', () => {
  const sql = '-- header\nselect 1;\n  select 2;'
  const [a, b] = splitStatements(sql)
  assert.equal(sql.slice(a!.start, a!.end), a!.text)
  assert.equal(sql.slice(b!.start, b!.end), 'select 2')
})

test('statementAt finds the statement around the cursor', () => {
  const sql = 'select 1;\nselect 2;\n\nselect 3'
  assert.equal(statementAt(sql, 3)?.text, 'select 1')
  assert.equal(statementAt(sql, 12)?.text, 'select 2')
  assert.equal(statementAt(sql, 19)?.text, 'select 2', 'on the blank line after it')
  assert.equal(statementAt(sql, sql.length)?.text, 'select 3')
  assert.equal(statementAt('', 0), null)
})

test('keywords ignore comments and parentheses', () => {
  assert.equal(firstKeyword('/* x */ -- y\n  (SELECT 1)'), 'select')
  assert.equal(firstKeyword('With x as (select 1) select * from x'), 'with')
  assert.ok(isRowQuery('select 1'))
  assert.ok(isRowQuery('explain analyze select 1'))
  assert.ok(!isRowQuery('insert into t values (1)'))
  assert.ok(!isRowQuery('begin'))
  assert.equal(stripComments(`select '--keep' -- drop\n, 1`), `select '--keep'  , 1`)
})
