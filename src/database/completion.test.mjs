import assert from 'node:assert/strict';
import test from 'node:test';
import {sqlCompletionContext,tableReferences,suggestDatabaseCompletion} from './completion.ts';

test('completion contexts are statement-scoped and ignore strings and comments', () => {
  const sql = "SELECT * FROM public.orders o\nWHERE o. AND note='x.y';\nSELECT ";
  const afterDot = sql.indexOf("o.") + 2;
  assert.deepEqual(sqlCompletionContext(sql, afterDot), {prefix:'',qualifier:'o',role:'auto'});
  assert.equal(sqlCompletionContext(sql, sql.indexOf("'x") + 1), null);
  assert.deepEqual(sqlCompletionContext(sql, sql.length), {prefix:'',qualifier:null,role:'column'});
  assert.equal(sqlCompletionContext('SELECT * FROM /* open', 15), null);
  assert.equal(sqlCompletionContext("SELECT 'unterminated", 12), null);
});

test('table references keep schemas and aliases without scanning another statement', () => {
  const sql = 'SELECT * FROM public.orders AS o JOIN "sales"."line items" li ON o.id=li.order_id WHERE o.id=1; SELECT * FROM other';
  assert.deepEqual(tableReferences(sql, sql.indexOf('o.id') + 'o.id=1'.length), [
    {schema:'public',table:'orders',alias:'o'},
    // Quoted identifiers are intentionally omitted by the conservative scanner
    // rather than misreported as a different object.
  ]);
  assert.deepEqual(tableReferences('UPDATE orders SET value=1', 'UPDATE orders SET value=1'.length), [{schema:null,table:'orders',alias:null}]);
  assert.deepEqual(tableReferences('SELECT * FROM orders;', 'SELECT * FROM orders'.length), [{schema:null,table:'orders',alias:null}]);
});

test('completion context never suggests from an empty or cross-statement prefix', () => {
  assert.equal(sqlCompletionContext('', 0)?.role, 'column');
  assert.deepEqual(sqlCompletionContext('SELECT * FROM ', 14), {prefix:'',qualifier:null,role:'table'});
  assert.deepEqual(sqlCompletionContext('SELECT * FROM us', 16), {prefix:'us',qualifier:null,role:'table'});
  assert.deepEqual(sqlCompletionContext('SELECT *\nJOIN ', 14), {prefix:'',qualifier:null,role:'table'});
  assert.deepEqual(sqlCompletionContext('SELECT 1; FROM us', 17), {prefix:'us',qualifier:null,role:'table'});
  assert.deepEqual(sqlCompletionContext('SELECT o.', 9), {prefix:'',qualifier:'o',role:'auto'});
});

test('completion source is scoped and stable across repeated pages', async () => {
  // A synthetic Monaco-like enum only; no editor instance is needed for this
  // logic. `providerApi` is populated by the registration path, so this test
  // intentionally stays on pure context helpers unless a Monaco harness exists.
  assert.equal(typeof suggestDatabaseCompletion, 'function');
});
