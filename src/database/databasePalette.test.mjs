import assert from 'node:assert/strict';
import test from 'node:test';
import {databasePaletteItems,mergeDatabaseObjectGroups,searchPaletteCatalog} from './databasePalette.ts';
import {filterPaletteItems} from '../app/paletteSearch.ts';
import {databaseContractFixture} from './contracts.fixture.ts';
import {databaseCapabilitiesFixture} from './capabilities.fixture.ts';

const profile = (id, name, database) => ({
  ...structuredClone(databaseContractFixture.profile),
  id,
  config: {
    ...structuredClone(databaseContractFixture.profile.config),
    name,
    target: {
      ...structuredClone(databaseContractFixture.profile.config.target),
      database,
    },
  },
});
const session = (id, profileId) => ({
  ...structuredClone(databaseContractFixture.session),
  id,
  profileId,
  generation: `generation-${id}`,
});

function source() {
  const first = profile('profile-a', 'Alpha', 'alpha_db');
  const second = profile('profile-b', 'Beta', 'beta_db');
  const firstSession = session('session-a', first.id);
  const secondSession = session('session-b', second.id);
  return {
    profiles: [first, second],
    sessions: [firstSession, secondSession],
    spaces: [],
    selectedSessionId: secondSession.id,
    objects: [
      {session: firstSession, schema: 'public', objects: [{name: 'orders', kind: 'table'}]},
      {session: secondSession, schema: 'sales', objects: [{name: 'orders', kind: 'table'}]},
    ],
    saved: [{id: 'saved-a', spaceId: '', profileId: first.id, name: 'Alpha saved'}],
    history: [{id: '7', profileId: second.id, createdAt: '2026-12-09T00:00:00Z', outcome: 'done', hasSql: true}],
    engineInfos: databaseCapabilitiesFixture.slice(0, 2),
  };
}

const actions = () => ({
  opened: [],
  openedSaved: [],
  openedHistory: [],
  open() { this.opened.push('open'); },
  connect() {},
  edit() {},
  selectSession() {},
  run() {},
  openObject(session, schema, table) { this.opened.push(`${session.id}:${schema}:${table}`); },
  openSaved(id, session) { this.openedSaved.push([id, session?.id ?? null]); },
  openHistory(id, session) { this.openedHistory.push([id, session?.id ?? null]); },
});

test('palette distinguishes same-named objects by connection and schema', () => {
  const items = databasePaletteItems(source(), actions());
  const objects = items.filter(item => item.id.startsWith('database:object:'));
  assert.equal(objects.length, 2);
  assert.equal(new Set(objects.map(item => item.id)).size, 2);
  assert.ok(objects[0].hint.includes('Alpha'));
  assert.ok(objects[1].hint.includes('Beta'));
  assert.ok(filterPaletteItems(items, 'orders beta sales').some(item => item.id.includes('session-b') && item.id.includes('sales')));
  assert.ok(filterPaletteItems(items, 'orders alpha public').some(item => item.id.includes('session-a') && item.id.includes('public')));
});

test('palette opens saved/history drafts with their own source session and never executes', () => {
  const runtime = actions();
  const items = databasePaletteItems(source(), runtime);
  items.find(item => item.id === 'database:saved:saved-a').run();
  items.find(item => item.id === 'database:history:7').run();
  items.find(item => item.id.includes('session-a') && item.id.startsWith('database:object:')).run();
  assert.deepEqual(runtime.openedSaved, [['saved-a', 'session-a']]);
  assert.deepEqual(runtime.openedHistory, [['7', 'session-b']]);
  assert.deepEqual(runtime.opened, ['session-a:public:orders']);
  assert.ok(!items.some(item => item.id.startsWith('database:run:') && item.run.toString().includes('execute')));
});

test('palette keeps a bounded object index and excludes unavailable connections', () => {
  const data = source();
  data.objects = [
    {session: data.sessions[0], schema: 'public', objects: Array.from({length: 150}, (_, i) => ({name: `t${i}`, kind: 'table'}))},
    {session: data.sessions[1], schema: 'sales', objects: Array.from({length: 150}, (_, i) => ({name: `u${i}`, kind: 'table'}))},
  ];
  const items = databasePaletteItems(data, actions());
  assert.equal(items.filter(item => item.id.startsWith('database:object:')).length, 200);
});

const catalogPage = (rows, status = 'complete') => ({
  cacheVersion: '7', status, columns: [], rows, next: null, visibleOnly: true, note: null,
});
const cell = text => ({text, truncated: false});

test('remote object search bounds schemas and never exposes results after supersession', async () => {
  const data = source();
  const calls = [];
  let release;
  const first = new Promise(resolve => { release = resolve; });
  const lookup = {
    async catalog(request) {
      calls.push(request.query.section);
      if (request.query.section === 'schemas') {
        if (calls.length === 1) await first;
        return catalogPage(Array.from({length: 10}, (_, i) => [cell(`schema_${i}`)]));
      }
      return catalogPage([[cell(`orders_${request.query.schema}`), cell('table')]]);
    },
  };
  let current = true;
  const pending = searchPaletteCatalog(data.sessions.slice(0, 1), data.profiles, data.engineInfos, 'orders', () => current, undefined, lookup);
  current = false;
  release();
  assert.deepEqual(await pending, []);

  current = true;
  const groups = await searchPaletteCatalog(data.sessions.slice(0, 1), data.profiles, data.engineInfos, 'orders', () => current, undefined, lookup);
  assert.equal(groups.length, 8);
  assert.equal(calls.filter(section => section === 'objects').length, 8);
  assert.ok(groups.every(group => group.objects.every(object => object.name.startsWith('orders_'))));
});

test('remote object search skips unavailable schemas and merges without duplicates', async () => {
  const data = source();
  const lookup = {
    async catalog(request) {
      return request.query.section === 'schemas'
        ? catalogPage([[cell('public')], [cell('private')]])
        : catalogPage([[cell('orders'), cell('table')]]);
    },
  };
  const groups = await searchPaletteCatalog([data.sessions[0]], data.profiles, data.engineInfos, 'orders', () => true, undefined, lookup);
  assert.equal(groups.length, 2);
  const merged = mergeDatabaseObjectGroups(groups, [{
    session: data.sessions[0], schema: 'public', objects: [{name: 'orders', kind: 'table'}],
  }], 200);
  assert.equal(merged.length, 2);
  assert.equal(merged.reduce((sum, group) => sum + group.objects.length, 0), 2);
});
