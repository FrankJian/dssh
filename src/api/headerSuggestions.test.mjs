import test from 'node:test';
import assert from 'node:assert/strict';
import {headerNames,headerValues} from './headerSuggestions.ts';

test('header suggestions match names case insensitively and allow arbitrary custom names',()=>{
 assert.ok(headerNames.some(option=>option.value==='Content-Type'));
 assert.ok(headerValues(' CONTENT-TYPE ').some(option=>option.value==='application/json'));
 for(const name of ['X-Custom','constructor','__proto__','toString',''])assert.deepEqual(headerValues(name),[]);
 assert.deepEqual(headerValues('Authorization').map(option=>option.value),['Bearer ','Basic ']);
});
