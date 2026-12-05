import { test } from 'node:test';
import assert from 'node:assert/strict';
import { switchWorkspaceRoot } from './switchWorkspaceRoot.ts';

function fixture() {
  const events = []; let allowed = true; let valid = true; let frozenValid = true;
  const plan = { documents: [] };
  const options = {
    allowed: () => allowed,
    handle: {
      prepareClose: async () => { events.push('prepare'); return plan; },
      validClose: () => valid,
      validFrozenClose: () => frozenValid,
      freeze: () => events.push('freeze'), thaw: () => events.push('thaw'),
    },
    open: async () => { events.push('open'); return { id: 'new', rootPath: '/root/nested' }; },
    replace: (workspace) => { events.push(`replace:${workspace.id}`); return true; },
    release: async id => { events.push(`release:${id}`); },
  };
  return { options, events, allow: value => { allowed = value; }, valid: value => { valid = value; }, frozenValid: value => { frozenValid = value; } };
}

test('root switch replaces only after directory validation and an unchanged frozen close plan', async () => {
  const f = fixture();
  assert.equal(await switchWorkspaceRoot(f.options), true);
  assert.deepEqual(f.events, ['open', 'prepare', 'freeze', 'replace:new']);
});

test('cancel, concurrent edits, lock and stale tab preserve the original workspace', async () => {
  for (const mode of ['cancel', 'edit', 'lock', 'stale', 'frozenEdit']) {
    const f = fixture();
    if (mode === 'cancel') f.options.handle.prepareClose = async () => null;
    if (mode === 'edit') f.valid(false);
    if (mode === 'lock') f.options.handle.prepareClose = async () => { f.allow(false); return { documents: [] }; };
    if (mode === 'stale') f.options.replace = () => false;
    if (mode === 'frozenEdit') f.frozenValid(false);
    assert.equal(await switchWorkspaceRoot(f.options), false);
    assert.equal(f.events.includes('replace:new'), false);
    assert.equal(f.events.at(-1), 'release:new');
    if (['stale', 'frozenEdit'].includes(mode)) assert.ok(f.events.includes('thaw'));
  }
});

test('opening failure does not prompt and replacement exceptions thaw and clean up', async () => {
  const f = fixture(); f.options.open = async () => { throw new Error('denied'); };
  await assert.rejects(switchWorkspaceRoot(f.options), /denied/); assert.deepEqual(f.events, []);
  const g = fixture(); g.options.replace = () => { throw new Error('stale'); };
  await assert.rejects(switchWorkspaceRoot(g.options), /stale/);
  assert.deepEqual(g.events.slice(-2), ['thaw', 'release:new']);
});
