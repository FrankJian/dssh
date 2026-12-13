import {test} from 'node:test';
import assert from 'node:assert/strict';
import {sqlVocabulary,sqlCompletionRank} from './completionVocabulary.ts';
test('MySQL se offers statements, fuzzy matches, functions and templates',()=>{
 const items=sqlVocabulary('mysql').filter(item=>sqlCompletionRank(item.label,'se')!==null);
 for(const label of ['SELECT','SET','SET ROLE','SET DEFAULT ROLE','SET PASSWORD','ALTER SERVER','CREATE SERVER','DROP SERVER','ALTER DATABASE','sel','selc'])assert.ok(items.some(item=>item.label===label),label);
 assert.equal(sqlCompletionRank('SELECT','se'),0);assert.equal(sqlCompletionRank('ALTER SERVER','se'),1);
 assert.equal(sqlCompletionRank('CREATE TABLE','zz'),null);
});
test('dialect vocabulary stays bounded and excludes foreign dialect commands',()=>{
 for(const engine of ['mysql','mariadb','postgres','sqlite']){
  const items=sqlVocabulary(engine);assert.ok(items.length<200);assert.equal(new Set(items.map(item=>item.label)).size,items.length);
 }
 assert.ok(!sqlVocabulary('sqlite').some(item=>item.label==='SET PASSWORD'));
 assert.ok(sqlVocabulary('postgres').some(item=>item.label==='SET search_path'));
 assert.ok(sqlVocabulary('mariadb').some(item=>item.label==='CREATE SEQUENCE'));
});
