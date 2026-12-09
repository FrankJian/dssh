import assert from "node:assert/strict";
import test from "node:test";
import { fixtureDigest, fixtureRows, fixtureSeed, fixtureSql, serverMatrix } from "../../scripts/database-fixtures.mjs";

test("fixture stream is repeatable, bounded per row, and includes null/empty/unicode", () => {
  const options = { rows: 24, columns: 12, seed: fixtureSeed };
  assert.equal(fixtureDigest("postgres", options), fixtureDigest("postgres", options));
  assert.notEqual(fixtureDigest("postgres", options), fixtureDigest("postgres", { ...options, seed: fixtureSeed + 1 }));
  const rows = [...fixtureRows(options)];
  assert.equal(rows.length, 24);
  assert.equal(new Set(rows.map(r => r[0])).size, 24);
  assert.ok(rows.flat().includes(null));
  assert.ok(rows.flat().includes(""));
  assert.ok(rows.flat().some(v => v?.startsWith("合成-")));
  assert.ok([...fixtureSql("postgres", options)].every(fragment => Buffer.byteLength(fragment) < 4096));
});

test("fixture validation and server coverage are explicit", () => {
  assert.deepEqual(serverMatrix.map(e => e.engine), ["postgres", "mysql", "mariadb", "sqlite"]);
  for (const engine of serverMatrix) assert.match(fixtureSql(engine.engine).next().value, /^CREATE TABLE dssh_synthetic_fixture/);
  assert.throws(() => fixtureRows({ rows: 1_000_001 }));
  assert.throws(() => fixtureRows({ columns: 1 }));
  assert.throws(() => fixtureSql("unknown").next());
});
