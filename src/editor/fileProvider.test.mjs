import test from "node:test";
import assert from "node:assert/strict";
import { EditorFileProvider } from "./fileProvider.ts";

test("file provider binds sources and does not leak profile IDs into write requests", async () => {
  const scope = { id: "opaque-1", source: { kind: "sftp", profileId: "host-1" }, rootPath: "/etc", initialFile: null };
  const calls = [];
  const provider = new EditorFileProvider(scope, {
    list: async (id, path) => { calls.push([id, path]); return { path, entries: [] }; },
    read: async (r) => ({ ...r, source: scope.source, content: "a", encoding: "utf-8", bom: false, lineEnding: "lf", versionToken: "v1", readOnly: false }),
    save: async (r) => { calls.push(r); return { source: scope.source, path: r.path, versionToken: "v2" }; },
    close: async (id) => { calls.push(id); },
  });
  const file = await provider.read("/etc/a");
  await provider.save({ ...file, expectedVersion: "v1" });
  assert.equal(calls[0].workspaceId, "opaque-1"); assert.equal("source" in calls[0], false);
  await assert.rejects(provider.save({ ...file, source: { kind: "local" }, expectedVersion: "v1" }), /不属于/);
  await provider.close(); await provider.close();
  await assert.rejects(provider.read("/etc/a"), /已关闭/);
  assert.equal(calls.filter((c) => c === "opaque-1").length, 1);
});

test("provider rejects wrong-source responses and late reads from closed scopes", async () => {
  const scope = { id: "one", source: { kind: "local" }, rootPath: null, initialFile: null };
  let complete;
  const io = { read: async () => new Promise((resolve) => { complete = resolve; }), close: async () => {}, list: async () => {}, save: async () => {} };
  const provider = new EditorFileProvider(scope, io);
  const pending = provider.read("/a"); await provider.close(); complete({ source: scope.source, path: "/a" });
  await assert.rejects(pending, /已关闭/);
  const other = new EditorFileProvider(scope, { ...io, read: async () => ({ source: { kind: "sftp", profileId: "other" } }) });
  await assert.rejects(other.read("/a"), /不属于/);
});

test('image preview coalesces reads, caches within scope and refresh bypasses cached bytes', async () => {
  const scope = { id: 'images', source: { kind: 'sftp', profileId: 'host' }, rootPath: '/root', initialFile: null };
  let calls = 0, complete;
  const provider = new EditorFileProvider(scope, { image: async () => { calls++; return new Promise(resolve => { complete = resolve; }); }, close: async () => {} });
  const a = provider.image('/root/a.png'), b = provider.image('/root/a.png');
  assert.equal(calls, 1); complete({ dataUrl: 'data:image/png;base64,first' });
  assert.deepEqual(await a, await b); await provider.image('/root/a.png'); assert.equal(calls, 1);
  const refresh = provider.image('/root/a.png', true); assert.equal(calls, 2);
  complete({ dataUrl: 'data:image/png;base64,second' }); await refresh;
  assert.equal(provider.cachedImage('/root/a.png').dataUrl, 'data:image/png;base64,second');
  await provider.close(); assert.throws(() => provider.cachedImage('/root/a.png'), /已关闭/);
});

test('image cache expires, evicts by entry and byte bounds, and does not cache failures', async () => {
  const scope = { id: 'bounded-images', source: { kind: 'local' }, rootPath: '/root', initialFile: null };
  let calls = 0, fail = true;
  const provider = new EditorFileProvider(scope, { image: async (_, path) => { calls++; if (fail) throw new Error('offline'); return { dataUrl: path === '/big' ? 'x'.repeat(17 * 1024 * 1024) : path }; }, close: async () => {} });
  await assert.rejects(provider.image('/a'), /offline/); fail = false; await provider.image('/a'); assert.equal(calls, 2);
  for (const path of ['/b','/c','/d','/e']) await provider.image(path);
  assert.equal(provider.cachedImage('/a'), undefined);
  await provider.image('/big'); assert.equal(provider.cachedImage('/big'), undefined);
  const now = Date.now; Date.now = () => now() + 31_000;
  try { assert.equal(provider.cachedImage('/e'), undefined); } finally { Date.now = now; }
});

test('late image responses cannot populate a closed provider', async () => {
  let complete;
  const provider = new EditorFileProvider({ id: 'gone', source: { kind: 'local' }, rootPath: '/', initialFile: null }, { image: () => new Promise(resolve => { complete = resolve; }), close: async () => {} });
  const pending = provider.image('/a'); await provider.close(); complete({ dataUrl: 'abc' });
  await assert.rejects(pending, /已关闭/);
});
test("PDF reads use the editor workspace and discard responses after close", async () => {
  let resolve;
  const provider = new EditorFileProvider({ id: "scope", source: { kind: "sftp", profileId: "host" } }, {
    pdf: (id, path) => {
      assert.deepEqual([id, path], ["scope", "/book.PDF"]);
      return new Promise(done => { resolve = done; });
    },
    close: async () => {},
  });
  const pending = provider.pdf("/book.PDF");
  await provider.close();
  resolve(new ArrayBuffer(4));
  await assert.rejects(pending, /已关闭/);
});
