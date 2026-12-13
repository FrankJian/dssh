import test from 'node:test';import assert from 'node:assert/strict';
import {readWorkbenchGeometry,writeWorkbenchGeometry,geometryKey,defaultWorkbenchGeometry} from './workbenchGeometry.ts';
test('workbench geometry is window scoped, bounded and contains no content',()=>{
 const data=new Map();const storage={getItem:key=>data.get(key)??null,setItem:(key,value)=>data.set(key,value)};
 writeWorkbenchGeometry(storage,'main',{sidebar:300,tableTop:450,sql:'must not save'});assert.deepEqual(Object.keys(JSON.parse(data.get(geometryKey('main')))).sort(),['sidebar','tableTop']);assert.deepEqual(readWorkbenchGeometry(storage,'main'),{sidebar:300,tableTop:450});assert.deepEqual(readWorkbenchGeometry(storage,'detached'),defaultWorkbenchGeometry);
 writeWorkbenchGeometry(storage,'large-display',{sidebar:300,tableTop:1800});assert.equal(readWorkbenchGeometry(storage,'large-display').tableTop,1800);
 storage.setItem(geometryKey('main'),JSON.stringify({sidebar:9999,tableTop:10,sql:'must not restore'}));assert.deepEqual(readWorkbenchGeometry(storage,'main'),defaultWorkbenchGeometry);

});
