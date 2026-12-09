import {test} from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';
import {databaseDiagnosticsFixture} from './diagnostics.fixture.ts';
test('budget diagnostic ABI is shared and contains no SQL, values, owner, target or credentials',()=>{
 const fixture=JSON.parse(readFileSync(new URL('../../tests/fixtures/database-diagnostics.json',import.meta.url),'utf8'));assert.deepEqual(databaseDiagnosticsFixture,fixture);
 const forbidden=new Set(['sql','value','password','host','username','ownerWindow','approvalId','secretRef']);
 const check=value=>{if(!value||typeof value!=='object')return;for(const [key,child]of Object.entries(value)){assert.ok(!forbidden.has(key));check(child);}};check(fixture);
});
