import {test} from 'node:test';
import assert from 'node:assert/strict';
import {currentSqlStatement,sqlStatements} from './sqlScope.ts';
test('PostgreSQL ranges preserve exact text, comments, nested comments, strings and dollar bodies',()=>{
 const statements=["-- lead ;\nSELECT '😀;it''s', \"a;b\";"," /*outer /* inner ; */ end */ DO $body$ BEGIN PERFORM 1; PERFORM 2; END $body$;","\nSELECT E'escaped\\\';value';"];
 const sql=statements.join('');const ranges=sqlStatements(sql,'postgres');assert.deepEqual(ranges.map(r=>sql.slice(r.start,r.end)),statements);
 for(const r of ranges)assert.equal(currentSqlStatement(sql,r.start,'postgres'),sql.slice(r.start,r.end));
 assert.equal(currentSqlStatement(sql,sql.length,'postgres'),statements.at(-1));
});
test('ambiguous or incomplete input never guesses a statement',()=>{
 for(const sql of ["SELECT 'unterminated",'DO $x$ begin;', 'SELECT 1; /* open',"SELECT 'a\\';b';",'CREATE FUNCTION f() RETURNS int LANGUAGE SQL BEGIN ATOMIC SELECT 1; END;']) assert.throws(()=>sqlStatements(sql,'postgres'));
 assert.throws(()=>sqlStatements('DELIMITER $$ CREATE PROCEDURE p() BEGIN SELECT 1; END $$','mysql'));
 assert.throws(()=>sqlStatements('/*! SELECT 1; */ SELECT 2','mysql'));
 assert.throws(()=>currentSqlStatement('-- only comment',0,'postgres'));
});
test('engine aware comments and quoted names stay together',()=>{
 assert.equal(sqlStatements('SELECT `a;b`; # ;\n SELECT 2','mysql').length,2);
 assert.equal(sqlStatements('SELECT [a;b]; SELECT 2','sqlite').length,2);
 assert.equal(sqlStatements('SELECT foo$tag$bar; SELECT 2','postgres').length,2);
 assert.equal(sqlStatements('SELECT $标记$ a;b $标记$; SELECT 2','postgres').length,2);
 assert.throws(()=>sqlStatements('x'.repeat(2*1024*1024+1),'postgres'));
 assert.throws(()=>sqlStatements('SELECT 1;'.repeat(1001),'postgres'));
});
