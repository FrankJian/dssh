import {test} from 'node:test';
import assert from 'node:assert/strict';
import {blank} from './model.ts';
import {scope,migrate,serializeDocument,readDocument} from './workspaceDocument.ts';
import {projectSavedWorkspace} from './workspacePersistence.ts';
function fixture(){const a={...blank(),name:'A',url:'https://example.test/a'};const b={...blank(),name:'B',url:'https://example.test/b'};return migrate([a,b]);}
test('structural autosave never includes request drafts or unconfirmed scope edits',()=>{
 const saved=fixture(),live=structuredClone(saved);live.requests[0].url='https://draft.test/a';live.requests[1].body='unsaved-body';live.collections[0].preScript='unsaved-script';live.collections[0].folders.push(scope('new-folder'));live.requests.push({...blank(),collection:live.collections[0].name,name:'draft-new'});
 const projected=projectSavedWorkspace(saved,live);assert.equal(projected.collections[0].folders.length,1);assert.equal(projected.collections[0].preScript,'');assert.equal(projected.requests.length,2);assert.equal(projected.requests[0].url,saved.requests[0].url);assert.equal(projected.requests[1].body,'');
 const committed=projectSavedWorkspace(projected,live,{request:live.requests[0]});assert.equal(committed.requests.find(r=>r.name==='A').url,live.requests[0].url);assert.equal(committed.requests.find(r=>r.name==='B').body,'');assert.equal(committed.collections[0].preScript,'unsaved-script');assert.deepEqual(committed.requests.map(r=>r.id),saved.requests.map(r=>r.id));
});
test('stable scope identities remap saved request locations and preserve empty collections',()=>{
 const saved=fixture();saved.collections[0].folders=[scope('users/profile')];saved.requests[0].folder='users/profile';
 const live=structuredClone(saved);live.collections[0].name='Renamed';live.collections[0].folders[0].name='accounts/profile';live.requests[0].url='https://unsaved.test';live.requests.forEach(r=>r.collection='Renamed');live.requests[0].folder='accounts/profile';
 const renamed=projectSavedWorkspace(saved,live);assert.equal(renamed.requests[0].collection,'Renamed');assert.equal(renamed.requests[0].folder,'accounts/profile');assert.equal(renamed.requests[0].url,saved.requests[0].url);
 live.requests=[];live.collections[0].folders=[];const empty=projectSavedWorkspace(renamed,live);assert.equal(readDocument(serializeDocument(empty)).requests.length,0);assert.equal(empty.collections.length,1);
});

test('explicit import or subtree commits exclude unrelated drafts and discarded requests',()=>{
 const saved=fixture(),live=structuredClone(saved);
 live.requests[0].url='https://unsaved.test/original';
 live.collections[0].preScript='unconfirmed-scope';
 const imported={...blank(),collection:live.collections[0].name,name:'imported'};
 const draft={...blank(),collection:live.collections[0].name,name:'temporary'};
 live.requests.push(imported,draft);
 const committed=projectSavedWorkspace(saved,live,{requests:[imported]});
 assert.equal(committed.requests.length,3);
 assert.equal(committed.requests[0].url,saved.requests[0].url);
 assert.equal(committed.collections[0].preScript,saved.collections[0].preScript);
 assert.equal(committed.requests.some(request=>request.id===draft.id),false);
 live.requests=live.requests.filter(request=>request.id!==draft.id);
 assert.equal(projectSavedWorkspace(committed,live,{request:draft}).requests.some(request=>request.id===draft.id),false);
});
