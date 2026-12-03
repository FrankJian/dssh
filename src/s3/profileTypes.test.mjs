import assert from "node:assert/strict";
import test from "node:test";
import { createEmptyS3ProfileDraft, s3RequestFromDraft, validateS3Draft } from "./profileTypes.ts";
import { reconcileS3Profiles } from "./profileSnapshot.ts";

test("S3 validation preserves port bounds and only permits an omitted secret when editing", () => {
  const draft = { ...createEmptyS3ProfileDraft(), name: "fixture", accessKeyId: "fixture-access" };
  assert.equal(validateS3Draft(draft, false), null);
  assert.ok(validateS3Draft(draft, true));
  for (const port of ["", "0", "65536", "443.5", "invalid"]) assert.ok(validateS3Draft({ ...draft, port }, false));
  for (const port of ["1", "65535"]) assert.equal(validateS3Draft({ ...draft, port }, false), null);
});

const profile = (id) => ({ id, name: id, host: "s3.example.test", port: 443, useTls: true, accessKeyId: "fixture-access", forcePathStyle: true,
  favorite: false, tags: ["备份"], hasSecretAccessKey: true, hasSessionToken: false });

test("equivalent S3 snapshots retain array and record identity regardless of object field order", () => {
  const previous = [profile("a"), profile("b")];
  const incoming = previous.map(item => Object.fromEntries(Object.entries({ ...item, description: undefined, tags: [...item.tags] }).reverse()));
  assert.equal(reconcileS3Profiles(previous, incoming), previous);
});

test("S3 snapshot reconciliation preserves authoritative ordering, additions and removals", () => {
  const previous = [profile("a"), profile("b")];
  const next = reconcileS3Profiles(previous, [profile("b"), profile("c")]);
  assert.deepEqual(next.map(item => item.id), ["b", "c"]);
  assert.equal(next[0], previous[1]);
  assert.notEqual(next, previous);
});

test("changed S3 credentials metadata, revisions, tags and endpoint settings are never reused", () => {
  const previous = [profile("a")];
  for (const change of [{ host: "new.example.test" }, { hasSessionToken: true }, { hasSecretAccessKey: false }, { updatedAt: "new-revision" }, { tags: ["生产"] }, { defaultBucket: "different" }]) {
    const changed = { ...profile("a"), ...change };
    assert.equal(reconcileS3Profiles(previous, [changed])[0], changed);
  }
});

test("shared S3 draft request preserves secret bytes and existing optional-field semantics", () => {
  const request = s3RequestFromDraft({ ...createEmptyS3ProfileDraft(), name: " fixture ", host: " s3.example.test ", accessKeyId: " fixture-access ", secretAccessKey: " fixture key ", tags: "备份, ,生产", description: " note " });
  assert.equal(request.secretAccessKey, " fixture key ");
  assert.equal(request.name, "fixture");
  assert.equal(request.host, "s3.example.test");
  assert.equal(request.accessKeyId, "fixture-access");
  assert.equal(request.sessionToken, undefined);
  assert.equal(request.defaultAcl, undefined);
  assert.deepEqual(request.tags, ["备份", "生产"]);
});
