import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_NAVIGATION_ICONS, parseNavigationIcons, navigationActivityFallback } from './navigationPreferences.ts';

test('only sessions, connections, tools and assistant are visible by default', () => {
  assert.deepEqual(DEFAULT_NAVIGATION_ICONS, ['sessions', 'connections', 'tools', 'assistant']);
  for (const raw of [null, 'broken', '[]', '["unknown"]']) {
    for (const version of ['legacy', 'v3', 'v4']) {
      assert.deepEqual(parseNavigationIcons(raw, version), DEFAULT_NAVIGATION_ICONS);
    }
  }
  assert.deepEqual(parseNavigationIcons('["sessions","connections","browser"]'), ['sessions', 'connections', 'browser']);
});

test('editor visibility defaults off for new profiles and preserves existing explicit choices', () => {
  assert.ok(!DEFAULT_NAVIGATION_ICONS.includes('editor'));
  assert.deepEqual(parseNavigationIcons('["sessions","editor","editor","assistant"]'), ['sessions', 'editor', 'assistant']);
  assert.deepEqual(parseNavigationIcons('["sessions","connections"]'), ['sessions', 'connections']);
  assert.deepEqual(parseNavigationIcons(JSON.stringify(parseNavigationIcons('["sessions","editor"]'))), ['sessions', 'editor']);
});

test('opening editor workspace content does not require the sessions rail icon', () => {
  assert.equal(navigationActivityFallback('sessions', ['connections', 'editor']), null);
  assert.equal(navigationActivityFallback('tools', ['connections', 'editor']), null);
  assert.equal(navigationActivityFallback('connections', ['sftp', 'editor']), 'sftp');
  assert.equal(navigationActivityFallback('sftp', ['connections', 'sftp', 'editor']), null);
});

test('an explicit SFTP visibility choice is preserved alongside other icons', () => {
  assert.deepEqual(parseNavigationIcons('["sessions","sftp","assistant"]'), ['sessions', 'sftp', 'assistant']);
  assert.deepEqual(parseNavigationIcons('["sftp","sftp","unknown"]'), ['sftp']);
});

test('Artifactory is hidden by default and an explicit visibility choice is preserved', () => {
  assert.ok(!DEFAULT_NAVIGATION_ICONS.includes('artifactory'));
  assert.deepEqual(parseNavigationIcons('["sessions","artifactory","assistant"]'), ['sessions', 'artifactory', 'assistant']);
  assert.deepEqual(parseNavigationIcons('["artifactory","artifactory"]'), ['artifactory']);
});

test('database is hidden for new installs and existing visibility choices are not rewritten', () => {
  assert.ok(!DEFAULT_NAVIGATION_ICONS.includes('database'));
  assert.deepEqual(parseNavigationIcons('["sessions","connections"]'),['sessions','connections']);
  assert.deepEqual(parseNavigationIcons('["sessions","database","database"]'),['sessions','database']);
  assert.equal(navigationActivityFallback('database',['sessions','connections']),null);
});

test('valid legacy navigation retains the tools and API migrations', () => {
  assert.deepEqual(parseNavigationIcons('["sessions","connections","sftp"]', 'legacy'), ['sessions', 'connections', 'tools', 'sftp', 'api']);
  assert.deepEqual(parseNavigationIcons('["s3","assistant"]', 'legacy'), ['tools', 's3', 'assistant', 'api']);
  assert.deepEqual(parseNavigationIcons('["sftp","tools"]', 'legacy'), ['sftp', 'tools', 'api']);
  assert.deepEqual(parseNavigationIcons('["sessions","connections","sftp"]'), ['sessions', 'connections', 'sftp']);
});

test("API is a first-class activity and remains reachable from the palette",()=>{assert.ok(!DEFAULT_NAVIGATION_ICONS.includes("api"));assert.deepEqual(parseNavigationIcons('["api","tools","api"]'),["api","tools"]);assert.equal(navigationActivityFallback("api",["sessions"]),null);});
