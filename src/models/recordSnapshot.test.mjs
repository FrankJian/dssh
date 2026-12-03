import test from "node:test";
import assert from "node:assert/strict";
import { reconcileRecords } from "./recordSnapshot.ts";

const fixture = () => [{ id: "a", tags: ["one"], authMethod: { type: "privateKey", keyName: "fixture-key" }, proxy: { host: "proxy.example.test", port: 1080 }, credentialId: "credential-a", updatedAt: "1" }, { id: "b", tags: [], authMethod: { type: "password" } }];

test("deserialized nested DTOs reuse both records and the list", () => {
  const previous = fixture();
  const incoming = structuredClone(previous);
  incoming[0].description = undefined;
  assert.equal(reconcileRecords(previous, incoming), previous);
});

test("authentication, credential, route, revision and tag changes retain incoming records", () => {
  for (const change of [record => { record.authMethod.keyName = "changed-key"; }, record => { record.credentialId = "credential-b"; },
    record => { record.proxy.port = 1081; }, record => { record.updatedAt = "2"; }, record => { record.tags.push("two"); }]) {
    const previous = fixture();
    const incoming = structuredClone(previous);
    change(incoming[0]);
    const next = reconcileRecords(previous, incoming);
    assert.equal(next[0], incoming[0]);
    assert.equal(next[1], previous[1]);
  }
});

test("ordering, addition and deletion follow the incoming snapshot without mutation", () => {
  const previous = fixture();
  const incoming = [structuredClone(previous[1]), { id: "c", tags: [] }];
  const original = structuredClone(incoming);
  const next = reconcileRecords(previous, incoming);
  assert.deepEqual(next.map(record => record.id), ["b", "c"]);
  assert.equal(next[0], previous[1]);
  assert.equal(next[1], incoming[1]);
  assert.deepEqual(incoming, original);
  assert.equal(previous.length, 2);
});

test("field removal and null differ from a previous value", () => {
  for (const patch of [undefined, null]) {
    const previous = fixture();
    const incoming = structuredClone(previous);
    incoming[0].proxy = patch;
    assert.equal(reconcileRecords(previous, incoming)[0], incoming[0]);
  }
});
