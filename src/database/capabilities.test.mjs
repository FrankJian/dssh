import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {databaseCapabilitiesFixture} from './capabilities.fixture.ts';
import {databaseEngineAvailable,databaseEngineLabel,databaseDefaultPort} from './engineInfo.ts';
import {databaseContractFixture} from './contracts.fixture.ts';
test('capability catalog and restricted session metadata share a strict Rust/TypeScript golden',async()=>{
 const golden=JSON.parse(await readFile(new URL('../../tests/fixtures/database-capabilities.json',import.meta.url),'utf8'));assert.deepEqual(databaseCapabilitiesFixture,golden);
 for(const field of ['password','secretRef','ownerWindow','target','sql'])assert.ok(!JSON.stringify(golden).includes(`"${field}":`));
 assert.equal(golden[5].capabilities.supportsCancel,false);assert.equal(golden[5].cancellation,'permissionRequired');
});
test('connection entry requires backend availability and a compatible known target',()=>{
 const infos=databaseCapabilitiesFixture.slice(0,4);const config=structuredClone(databaseContractFixture.profile.config);
 for(const engine of ['postgres','mysql','mariadb'])assert.equal(databaseEngineAvailable({...config,engine},infos),true);
 assert.equal(databaseEngineAvailable({...config,engine:'sqlite'},infos),false);
 assert.equal(databaseEngineAvailable({...config,engine:'sqlite',target:{kind:'file',path:'/synthetic/test.sqlite'}},infos),true);
 assert.equal(databaseEngineAvailable(config,[]),false);assert.equal(databaseEngineAvailable({...config,engine:'__proto__'},infos),false);
 assert.equal(databaseEngineLabel('__proto__'),'__proto__');assert.equal(databaseDefaultPort('mysql'),3306);assert.equal(databaseDefaultPort('mariadb'),3306);assert.equal(databaseDefaultPort('postgres'),5432);
});
