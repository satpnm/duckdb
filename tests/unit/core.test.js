import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readConfig } from '../../src/config/env.js';
import { quoteIdentifier } from '../../src/database/identifiers.js';
import { compileVisualFilter } from '../../src/database/visual-filter.js';
import { ResultCache } from '../../src/database/result-cache.js';
import { sqlStatementSpans, sqlWithParameters } from '../../public/js/sql-statements.js';
import { hashPassword, verifyPassword } from '../../src/auth/password.js';

test('environment validation rejects inconsistent limits and missing passwords', () => {
  const credentials = {
    AUTH_PASSWORD: 'unit test password',
  };
  assert.throws(() => readConfig({ ...credentials, AUTH_PASSWORD: undefined }), /AUTH_PASSWORD/);
  assert.throws(() => readConfig({ ...credentials, AUTH_PASSWORD: '' }), /AUTH_PASSWORD/);
  assert.throws(
    () => readConfig({ ...credentials, DEFAULT_PAGE_SIZE: '200', MAX_PAGE_SIZE: '100' }),
    /DEFAULT_PAGE_SIZE/,
  );
  assert.equal(readConfig({ ...credentials, DUCKDB_READ_ONLY: 'false' }).DUCKDB_READ_ONLY, false);
});

test('identifiers and values in generated visual filters are quoted and bound separately', () => {
  assert.equal(quoteIdentifier('sales."quarter"'), '"sales.""quarter"""');
  assert.throws(() => quoteIdentifier('null\0byte'));
  assert.deepEqual(compileVisualFilter({ column: 'weird"name', operator: 'contains', value: "a'b" }), {
    expression: 'contains(CAST("weird""name" AS VARCHAR), $1)',
    bindings: ["a'b"],
  });
  assert.throws(() => compileVisualFilter({ column: 'unknown', operator: 'notBetween', value: '1' }));
});

test('SQL source spans handle quoted statement separators, nested comments, dollar strings and escaped literals', () => {
  const sql = "/* comment /* nested ; */ etc */ SELECT $$a;b$$; SELECT E'a\\\'b;c'; -- ;\n SELECT 1";
  const spans = sqlStatementSpans(sql);
  assert.deepEqual(
    spans.map(({ keyword }) => keyword),
    ['SELECT', 'SELECT', 'SELECT'],
  );
  assert.equal(sql.slice(spans[1].start, spans[1].end).trim(), "SELECT E'a\\\'b;c'");
});

test('copyable SQL renders parameters without altering literals, identifiers, comments or dollar strings', () => {
  const source = String.raw`SELECT '$1', "$2", $$ $1 $$, $tag$ $3 $tag$, E'a\'$1', col$1, é$2, $1, $2, $10 /* $3 */ -- $4
LIMIT $3 OFFSET $4`;
  const expected = String.raw`SELECT '$1', "$2", $$ $1 $$, $tag$ $3 $tag$, E'a\'$1', col$1, é$2, 'O''Reilly', concat('a', chr(0), 'b'), 'end' /* $3 */ -- $4
LIMIT 101 OFFSET 0`;
  assert.equal(
    sqlWithParameters(source, ["O'Reilly", 'a\0b', 101, 0, null, null, null, null, null, 'end']),
    expected,
  );
  assert.throws(() => sqlWithParameters('SELECT $2', [1]), /Missing SQL parameter/);
});

test('result cache enforces ownership, FIFO eviction, and explicit connection cleanup', () => {
  const cache = new ResultCache({
    MAX_TOTAL_RESULT_CACHE_MB: 1,
    MAX_SESSION_RESULT_CACHE_MB: 1,
    QUERY_RESULT_RETENTION_MINUTES: 1,
  });
  const first = { queryId: 'first', value: 'a'.repeat(600000) };
  const second = { queryId: 'second', value: 'a'.repeat(600000) };
  cache.remember('owner-a', 'tab-a', first);
  assert.equal(cache.read('owner-b', first.queryId), undefined);
  cache.remember('owner-a', 'tab-a', second);
  assert.equal(cache.read('owner-a', first.queryId), undefined);
  assert.equal(cache.read('owner-a', second.queryId), second);
  cache.clear('owner-a', 'tab-a');
  assert.equal(cache.read('owner-a', second.queryId), undefined);
});

test('password hashes are salted and verify the exact credential', async () => {
  const password = 'unit test password';
  const first = await hashPassword(password);
  const second = await hashPassword(password);
  assert.notEqual(first, second);
  assert.equal(await verifyPassword(password, first), true);
  assert.equal(await verifyPassword('other password', first), false);
});
