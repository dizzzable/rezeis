import assert from 'node:assert/strict';
import { it } from 'node:test';
import { parseSql50 } from '../src/sql50.ts';

it('compiles one parameterized statement without interpreting values or templates', () => {
  const ref = { fact: 'principal' };
  assert.deepEqual(parseSql50('SELECT * FROM items WHERE id = $1', [ref]), { op: 'get', table: 'items', id: ref });
  assert.deepEqual(parseSql50('SELECT * FROM items WHERE owner = $1 AND tier = $2 ORDER BY tier DESC LIMIT 10', [ref, 2]),
    { op: 'list', table: 'items', where: { owner: ref, tier: 2 }, orderBy: 'tier', desc: true, limit: 10 });
  assert.deepEqual(parseSql50('upsert into items (id, name, owned) values ($2,$1,$3)', ["Ada's coin", 'a', false]),
    { op: 'put', table: 'items', id: 'a', values: { name: "Ada's coin", owned: false } });
  assert.deepEqual(parseSql50('update items set note=$2 where id=$1', ['key', null]),
    { op: 'patch', table: 'items', id: 'key', values: { note: null } });
  assert.deepEqual(parseSql50('delete from items where id=$1', [{ arg: 0 }]),
    { op: 'delete', table: 'items', id: { arg: 0 } });
});

it('refuses SQL outside the authoring subset and unused or missing bindings', () => {
  for (const sql of [
    'SELECT * FROM other.items', 'SELECT * FROM items LIMIT 101', 'SELECT principal FROM items',
    'SELECT * FROM items; SELECT * FROM items', 'SELECT * FROM items -- comment',
    'SELECT * FROM items WHERE id = 1', 'SELECT * FROM items WHERE id = $1',
    'SELECT * FROM items ORDER BY principal', 'DELETE FROM items', 'UPDATE items SET note=null',
  ]) assert.throws(() => parseSql50(sql), /SDK50_SQL_INVALID/);
  for (const sql of [
    'SELECT * FROM items', 'UPDATE items SET id=$1 WHERE id=$1', 'SELECT * FROM items WHERE id=$0',
    'DELETE FROM items WHERE name=$1', 'SELECT * FROM items WHERE id=$1 AND id=$1',
    'UPSERT INTO items(id,name,name) VALUES($1,$1,$1)', 'UPSERT INTO items(id) VALUES($1)',
  ]) assert.throws(() => parseSql50(sql, ['a']), /SDK50_SQL_INVALID/);
});
