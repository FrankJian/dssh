import assert from 'node:assert/strict';
import { test } from 'node:test';
import { reconcileWorkspaceTabOrder as reconcile, moveWorkspaceTab as move, terminalTabConnection, hasConnectionBoundary } from './workspaceTabOrder.ts';
const tab = (id, group = id[0]) => ({ id, connectionKey: group ? `ssh:${group}` : undefined });

test('interleaved creation groups only newly seen tabs and keeps batch order', () => {
  assert.deepEqual(reconcile([], ['A1', 'B1', 'A2', 'A3'].map(id => tab(id))), ['A1', 'A2', 'A3', 'B1']);
  assert.deepEqual(reconcile(['A1', 'B1'], ['A1', 'B1', 'A2', 'A3'].map(id => tab(id))), ['A1', 'A2', 'A3', 'B1']);
});
test('manual splits stay put, new siblings follow last matching anchor, and reconciliation is idempotent', () => {
  const tabs = ['A1', 'B1', 'A2', 'A3'].map(id => tab(id));
  const order = reconcile(['A1', 'B1', 'A2'], tabs);
  assert.deepEqual(order, ['A1', 'B1', 'A2', 'A3']);
  assert.deepEqual(reconcile(order, tabs), order);
});
test('closed, detached, duplicate and unknown IDs are removed; restored visible order wins', () => {
  const tabs = ['A1', 'B1', 'A2', 'C1'].map(id => tab(id));
  assert.deepEqual(reconcile(['B1', 'gone', 'A1', 'A1'], tabs), ['B1', 'A1', 'A2', 'C1']);
  assert.deepEqual(reconcile(['A1', 'B1'], [tab('B1'), tab('A2')]), ['B1', 'A2']);
  assert.deepEqual(reconcile(['A1'], []), []);
});
test('other surfaces append once and keep position when SSH siblings arrive', () => {
  const tabs = [tab('A1'), tab('browser', null), tab('local', null), tab('sftp', null), tab('editor', null), tab('A2')];
  assert.deepEqual(reconcile(['A1', 'browser', 'local', 'sftp', 'editor'], tabs), ['A1', 'A2', 'browser', 'local', 'sftp', 'editor']);
});
test('before/after moves reach first and last positions without changing other tabs', () => {
  const ids = ['A1', 'A2', 'B1'];
  assert.deepEqual(move(ids, 'A1', 'B1', 'after'), ['A2', 'B1', 'A1']);
  assert.deepEqual(move(ids, 'B1', 'A1', 'before'), ['B1', 'A1', 'A2']);
  assert.deepEqual(move(ids, 'A1', 'B1', 'before'), ['A2', 'A1', 'B1']);
  for (const [source, target] of [['A1', 'A1'], ['gone', 'A1'], ['A1', 'gone']]) assert.deepEqual(move(ids, source, target), ids);
  assert.deepEqual(ids, ['A1', 'A2', 'B1']);
});
test('connection identity survives title, status, pane focus and profile name changes; equal addresses remain separate', () => {
  const session = { id: 'root', kind: 'ssh', profileId: 'profile-a', title: 'Terminal 1', status: 'connected', focusedPane: 'child-1' };
  const profile = { name: 'server', username: 'user', host: 'example.test', port: 22 };
  const first = terminalTabConnection(session, profile);
  const changed = terminalTabConnection({ ...session, title: 'custom', status: 'reconnecting', focusedPane: 'child-2' }, { ...profile, name: 'renamed' });
  assert.equal(first.connectionKey, changed.connectionKey);
  assert.match(changed.sourceLabel, /renamed · user@example.test:22/);
  assert.notEqual(first.connectionKey, terminalTabConnection({ ...session, profileId: 'profile-b' }, profile).connectionKey);
  assert.equal(terminalTabConnection(session).connectionKey, first.connectionKey);
  assert.deepEqual(terminalTabConnection({ ...session, kind: 'local' }), {});
});
test('only transitions involving distinct SSH sources get boundaries', () => {
  assert.equal(hasConnectionBoundary(undefined, tab('A1')), false);
  assert.equal(hasConnectionBoundary(tab('A1'), tab('A2')), false);
  assert.equal(hasConnectionBoundary(tab('A1'), tab('B1')), true);
  assert.equal(hasConnectionBoundary(tab('A1'), tab('browser', null)), true);
  assert.equal(hasConnectionBoundary(tab('editor', null), tab('A1')), true);
  assert.equal(hasConnectionBoundary(tab('editor', null), tab('browser', null)), false);
});


test('live preview requires strictly more than 50 percent overlap from either direction', async () => {
  const { overlapsTabMajority: overlaps } = await import('./workspaceTabOrder.ts');
  assert.equal(overlaps(40, 120, 100, 120), false);
  assert.equal(overlaps(40.1, 120, 100, 120), true);
  assert.equal(overlaps(160, 120, 100, 120), false);
  assert.equal(overlaps(159.9, 120, 100, 120), true);
  assert.equal(overlaps(-100, 120, 100, 120), false);
});

test('one-click regroup keeps first-seen connection order, sibling order and independent surfaces', async () => {
  const { groupWorkspaceTabs: group } = await import('./workspaceTabOrder.ts');
  const tabs = [tab('A2'), tab('browser', null), tab('B2'), tab('A1'), tab('editor', null), tab('B1'), tab('local', null), tab('sftp', null)];
  assert.deepEqual(group(tabs), ['A2', 'A1', 'browser', 'B2', 'B1', 'editor', 'local', 'sftp']);
  const byId = new Map(tabs.map(t => [t.id, t]));
  assert.deepEqual(group(group(tabs).map(id => byId.get(id))), group(tabs));
  assert.deepEqual(group([tab('B2'), tab('A1'), tab('B1')]), ['B2', 'B1', 'A1']);
  assert.deepEqual(group([]), []);
  assert.deepEqual(group([tab('editor', null), tab('local', null)]), ['editor', 'local']);
});
