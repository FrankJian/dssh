import test from 'node:test';
import assert from 'node:assert/strict';
import {sqlOutputTokens} from './sqlOutput.ts';

test('output highlighting preserves SQL including malicious text and does not confuse quoted keywords',()=>{
 const sql="SELECT '<script>SELECT</script>', `WHERE`, 501 FROM sample -- ORDER BY\nWHERE id = ?";
 const tokens=sqlOutputTokens(sql);
 assert.equal(tokens.map(token=>token.text).join(''),sql);
 assert.equal(tokens.find(token=>token.text==="'<script>SELECT</script>'").kind,'string');
 assert.equal(tokens.find(token=>token.text==='`WHERE`').kind,'type');
 assert.equal(tokens.find(token=>token.text==='-- ORDER BY').kind,'comment');
 assert.equal(sqlOutputTokens('x'.repeat(65537)).length,1);
});
