import { assert, test } from 'orca/testing'
import { classify, dangers, mayReturnRows, needsConfirm, readOnlyBypass, writesIn } from '../src/shared/danger.ts'

test('review #2: bypasses of the production check are caught', () => {
  assert.equal(classify('with d as (delete from orders) select 1'), 'DELETE or UPDATE without WHERE inside WITH or a subquery')
  assert.equal(classify('with d as (update t set x = 1 returning *) select * from d'), 'DELETE or UPDATE without WHERE inside WITH or a subquery')
  assert.equal(classify('explain analyze delete from orders'), 'EXPLAIN ANALYZE runs it: DELETE without WHERE (deletes every row)')
  assert.equal(classify('EXPLAIN (ANALYZE, BUFFERS) truncate t'), 'EXPLAIN ANALYZE runs it: TRUNCATE (deletes every row)')
  assert.equal(classify('explain delete from orders'), null, 'plain EXPLAIN does not run the statement')
  assert.equal(classify('prepare p as delete from orders'), 'PREPARE of DELETE without WHERE (deletes every row)')
  assert.equal(classify('prepare p (int) as delete from orders where id = $1'), null)
  assert.equal(classify('execute p'), 'EXECUTE (runs code that cannot be checked in advance)')
  assert.equal(classify('merge into t using s on t.id = s.id when matched then delete'), 'MERGE (can change or delete rows)')
  assert.equal(classify('copy t from stdin'), 'COPY FROM (loads rows into a table)')
  assert.equal(classify('copy t to stdout'), null)
})

test('review #8: changing how strings are read is dangerous on production', () => {
  assert.equal(classify('set standard_conforming_strings = off'), 'Changes how strings are read (standard_conforming_strings / backslash_quote)')
  assert.equal(classify('SET SESSION backslash_quote = on'), 'Changes how strings are read (standard_conforming_strings / backslash_quote)')
  assert.ok(classify("select set_config('standard_conforming_strings', 'off', false)"), 're-check #8: via set_config too')
  assert.equal(classify('set search_path = app'), null)
})

test('review #1: statements that switch a read-only session back to read-write are found', () => {
  for (const sql of [
    'begin read write',
    'BEGIN ISOLATION LEVEL SERIALIZABLE, READ WRITE',
    'start transaction read write',
    'set transaction read write',
    'set session characteristics as transaction read write',
    'set default_transaction_read_only = off',
    'reset default_transaction_read_only',
    `select set_config('transaction_read_only', 'off', false)`,
    `do $$ begin perform set_config('default_transaction_read_only', 'off', false); end $$`
  ]) {
    assert.ok(readOnlyBypass(`select 1; ${sql}`), sql)
    assert.equal(readOnlyBypass(`select 1; ${sql}`)?.statementIndex, 1, sql)
  }
  assert.equal(readOnlyBypass(`select 'read write' as label; begin read only`), null)
  assert.equal(readOnlyBypass('select * from t'), null)
})

test('re-check #2: nested data changes are flagged whatever the main statement is', () => {
  assert.equal(classify('with d as (delete from a) update b set x = 1 where id = 1'), 'DELETE or UPDATE without WHERE inside WITH or a subquery')
  assert.equal(classify('with d as (delete from a returning id) insert into log select id from d'), 'DELETE or UPDATE without WHERE inside WITH or a subquery')
  assert.equal(classify('delete from t where id in (select id from u)'), null, 'a plain subquery is fine')
})

test('re-check #1: read-only refuses set_config and dynamic EXECUTE in DO, which text checks cannot see through', () => {
  assert.equal(readOnlyBypass(`select set_config('default_transaction_' || 'read_only', 'off', false)`)?.reason, 'Calls set_config (can turn off read-only mode)')
  assert.equal(
    readOnlyBypass(`do $$ begin execute 'set default_transaction_' || 'read_only = off'; end $$`)?.reason,
    'DO block with dynamic EXECUTE (can turn off read-only mode)',
    'the split name is invisible to the name check, but dynamic EXECUTE is refused'
  )
  assert.equal(readOnlyBypass(`do $$ begin execute 'set ' || x; end $$`)?.reason, 'DO block with dynamic EXECUTE (can turn off read-only mode)')
  assert.equal(readOnlyBypass(`do $$ begin raise notice 'hi'; end $$`), null, 'harmless DO blocks still run')
})

test('review #4: anything that can return rows streams through a cursor', () => {
  assert.ok(mayReturnRows('insert into t values (1) returning *'))
  assert.ok(mayReturnRows('update t set x = 1 returning id'))
  assert.ok(!mayReturnRows('call p()'), 'CALL stays on the plain path (procedures may COMMIT)')
  assert.ok(mayReturnRows('execute p'))
  assert.ok(mayReturnRows('fetch all from c'))
  assert.ok(!mayReturnRows('insert into t values (1)'))
  assert.ok(!mayReturnRows('create table t (x int)'))
  assert.ok(!mayReturnRows('begin'))
})
import { maskLiterals } from '../src/shared/splitter.ts'

test('dangerous statements are named', () => {
  assert.equal(classify('drop table users'), 'DROP TABLE')
  assert.equal(classify('DROP DATABASE app'), 'DROP DATABASE')
  assert.equal(classify('truncate orders'), 'TRUNCATE (deletes every row)')
  assert.equal(classify('alter table t add column x int'), 'ALTER TABLE')
  assert.equal(classify('delete from orders'), 'DELETE without WHERE (deletes every row)')
  assert.equal(classify('update users set active = false'), 'UPDATE without WHERE (changes every row)')
  assert.equal(classify('grant select on t to bob'), 'GRANT (changes permissions)')
  assert.equal(classify('revoke all on t from bob'), 'REVOKE (changes permissions)')
  assert.equal(classify('vacuum full t'), 'VACUUM FULL (locks tables)')
  assert.equal(classify('create or replace function f() returns int as $$ select 1 $$ language sql'), 'CREATE OR REPLACE (overwrites an existing object)')
  assert.equal(classify('do $$ begin perform 1; end $$'), 'DO (runs code that cannot be checked in advance)')
  assert.equal(classify('call my_proc()'), 'CALL (runs code that cannot be checked in advance)')
})

test('safe statements pass', () => {
  for (const sql of [
    'select * from users',
    'delete from orders where id = 1',
    'update users set active = false where id = 2',
    'insert into t values (1)',
    'vacuum t',
    'create table t (x int)',
    'explain analyze select 1',
    'with x as (select 1) select * from x'
  ]) {
    assert.equal(classify(sql), null, sql)
  }
})

test('strings, comments and quoted names never fool the check', () => {
  assert.equal(classify(`select 'drop table users'`), null)
  assert.equal(classify(`select 1 -- drop table users`), null)
  assert.equal(classify(`update t set note = 'where' `), 'UPDATE without WHERE (changes every row)', 'a WHERE inside a string does not count')
  assert.equal(classify(`update t set note = 1 /* where id = 1 */`), 'UPDATE without WHERE (changes every row)')
  assert.equal(classify(`update t set "where" = 1`), 'UPDATE without WHERE (changes every row)')
  assert.equal(classify(`update t set x = (select max(y) from u where u.id = 1)`), 'UPDATE without WHERE (changes every row)', 'a subquery WHERE does not count')
  assert.equal(classify(`delete from t where id in (select id from u)`), null)
})

test('data-modifying CTEs are checked by their main verb', () => {
  assert.equal(classify('with old as (select id from t) delete from t'), 'DELETE without WHERE (deletes every row)')
  assert.equal(classify('with old as (select 1) delete from t where id = 1'), null)
})

test('a script reports each dangerous statement with its position and a short snippet', () => {
  const found = dangers('select 1;\ndelete from orders;\nupdate t set x = 1 where id = 2;\ndrop table t')
  assert.deepEqual(
    found.map((d) => [d.statementIndex, d.reason]),
    [
      [1, 'DELETE without WHERE (deletes every row)'],
      [3, 'DROP TABLE']
    ]
  )
  assert.equal(found[0]?.snippet, 'delete from orders')
})

test('writes are counted for the read-only hint', () => {
  assert.equal(writesIn('select 1; set search_path = x; begin; commit'), 0)
  assert.equal(writesIn('insert into t values (1); create table x (a int); select 1'), 2)
})

test('maskLiterals keeps offsets', () => {
  const sql = `select 'a''b', "q", $$x$$ -- c`
  assert.equal(maskLiterals(sql).length, sql.length)
  assert.ok(!/[abqxc]/.test(maskLiterals(sql).slice(7)))
})

test('needsConfirm: wiping statements everywhere, every dangerous one on production', () => {
  const reasons = (script: string, production = false, on = true) => needsConfirm(script, production, on).map((d) => d.reason)
  assert.deepEqual(reasons('delete from orders'), ['DELETE without WHERE (deletes every row)'])
  assert.deepEqual(reasons('UPDATE t SET x = 1'), ['UPDATE without WHERE (changes every row)'])
  assert.deepEqual(reasons('truncate t; drop table u'), ['TRUNCATE (deletes every row)', 'DROP TABLE'])
  assert.deepEqual(reasons('explain analyze delete from orders'), ['EXPLAIN ANALYZE runs it: DELETE without WHERE (deletes every row)'])
  assert.deepEqual(reasons("delete from orders where id = 1; update t set x = 1 where y = 'where'"), [])
  assert.deepEqual(reasons("update t set note = 'no where here'"), ['UPDATE without WHERE (changes every row)'])
  assert.deepEqual(reasons('alter table t add c int; grant select on t to r'), [], 'only production asks for these')
  assert.deepEqual(reasons('alter table t add c int', true), ['ALTER TABLE'])
  assert.deepEqual(reasons('delete from orders', false, false), [], 'the setting turns it off')
  assert.deepEqual(reasons('delete from orders', true, false), ['DELETE without WHERE (deletes every row)'], 'never off on production')
})

test('review #3: wiping statements in WITH, and a RETURNING alias named "where"', () => {
  const reasons = (script: string) => needsConfirm(script, false, true).map((d) => d.reason)
  assert.deepEqual(reasons('with d as (delete from t) select 1'), ['DELETE or UPDATE without WHERE inside WITH or a subquery'])
  assert.deepEqual(reasons('with u as (update t set x = 1 returning *) select * from u'), ['DELETE or UPDATE without WHERE inside WITH or a subquery'])
  assert.deepEqual(reasons('with d as (delete from t where id = 1 returning *) select * from d'), [], 'a WHERE of its own is fine')
  assert.equal(classify('with d as (delete from t where id = 1) select 1'), 'Data-modifying statement inside WITH or a subquery', 'still asked on production')
  assert.deepEqual(reasons('with d as (delete from t where id in (select id from u)) select 1'), [])
  assert.deepEqual(reasons('delete from t returning id as where'), ['DELETE without WHERE (deletes every row)'])
  assert.deepEqual(reasons('update t set x = 1 returning x as where'), ['UPDATE without WHERE (changes every row)'])
  assert.deepEqual(reasons('delete from t where id = 1 returning id as where'), [])
})
