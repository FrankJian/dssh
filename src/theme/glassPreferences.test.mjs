import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMaterialController, parseGlassPreferences } from './glassPreferences.ts';
const supported = { windowMode: true, kind: 'liquidGlass', reducedTransparency: false, reason: null };
const request = { enabled: true, dark: true, reducedTransparency: false };
const tick = () => new Promise(resolve => setImmediate(resolve));

test('missing or damaged preferences keep native material off without losing valid intensity', () => {
  assert.deepEqual(parseGlassPreferences(null, null), { mode: 'off', intensity: 'medium' });
  assert.deepEqual(parseGlassPreferences('true', 'extreme'), { mode: 'off', intensity: 'medium' });
  assert.deepEqual(parseGlassPreferences('window', 'low'), { mode: 'window', intensity: 'low' });
});
test('slow enable cannot overwrite a newer disable and native calls remain serial', async () => {
  let release;
  const calls = [], published = [];
  const controller = createMaterialController(async value => {
    calls.push(value.enabled);
    if (calls.length === 1) await new Promise(resolve => { release = resolve; });
    return supported;
  }, (...value) => published.push(value));
  controller.request(request);
  controller.request({ ...request, enabled: false });
  assert.deepEqual(calls, [true]);
  release(); await tick();
  assert.deepEqual(calls, [true, false]);
  assert.deepEqual(published.map(value => value[0]), [false]);
});
test('native failure publishes a safe error, clears partial material, and can retry', async () => {
  const calls = [], published = [];
  let fail = true;
  const controller = createMaterialController(async value => {
    calls.push(value.enabled);
    if (fail && value.enabled) throw new Error('synthetic native detail');
    return supported;
  }, (...value) => published.push(value));
  controller.request(request); await tick();
  assert.deepEqual(calls, [true, false]);
  assert.equal(published[0][0], false);
  assert.doesNotMatch(published[0][2], /synthetic/);
  fail = false; controller.request(request); await tick();
  assert.equal(published.at(-1)[0], true);
});
test('system preferences and unsupported platforms prevent transparent HTML', async () => {
  for (const [support, reduced] of [[supported, true], [{ ...supported, windowMode: false }, false]]) {
    const published = [];
    const controller = createMaterialController(async () => support, enabled => published.push(enabled));
    controller.request({ ...request, reducedTransparency: reduced }); await tick();
    assert.deepEqual(published, [false]);
  }
});
test('unmounted controllers never publish late responses', async () => {
  let release;
  const published = [];
  const controller = createMaterialController(() => new Promise(resolve => { release = resolve; }), value => published.push(value));
  controller.request(request); controller.dispose(); release(supported); await tick();
  assert.deepEqual(published, []);
});
