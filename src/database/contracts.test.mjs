import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { databaseContractFixture } from "./contracts.fixture.ts";
import { knownDatabaseEngine } from "../models/database.ts";

test("typed TypeScript ABI matches the golden consumed and serialized by Rust", async () => {
  const golden = JSON.parse(await readFile(new URL("../../tests/fixtures/database-contract.json", import.meta.url), "utf8"));
  assert.deepEqual(databaseContractFixture, golden);
  assert.equal(golden.ack.sequence, "9007199254740993");
  assert.equal(golden.profile.revision, "9007199254740993");
});

test("unknown engine identifiers remain intact and unavailable", () => {
  for (const engine of ["postgres", "mysql", "mariadb", "sqlite"]) assert.equal(knownDatabaseEngine(engine), engine);
  for (const engine of ["future-engine", "Postgres", "", "__proto__"]) assert.equal(knownDatabaseEngine(engine), null);
});

test("public fixture contains no credential fields and represents NULL independently", () => {
  const serialized = JSON.stringify(databaseContractFixture);
  for (const key of ["password", "secretRef", "privateKey"]) assert.ok(!serialized.includes(`"${key}":`));
  const column = databaseContractFixture.events.find(e => e.body.kind === "batch").body.batch.columns[0];
  assert.equal(Buffer.from(column.data, "base64").toString(), "9007199254740993");
  assert.equal(column.ends[1], column.ends[2]);
  assert.equal(column.nulls[0] & (1 << 1), 2);
  assert.equal(column.nulls[0] & (1 << 2), 0);
});
