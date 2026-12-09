import assert from 'node:assert/strict';import test from 'node:test';import {databaseContractFixture} from './contracts.fixture.ts';import {groupWorkspaceTabs} from '../app/workspaceTabOrder.ts';import {databaseWorkspaceTabs,databaseTabId,databaseSessionId} from './workspaceBridge.ts';
test('database shell bridge publishes tab presentation, never SQL, credentials or authorization',()=>{
 const session=databaseContractFixture.session;const profile=databaseContractFixture.profile;
 const tabs=databaseWorkspaceTabs([session],[profile],{[session.id]:'Recent orders'},new Set([session.id]),{[session.id]:true},session.id,true);
 assert.equal(tabs[0].kind,'database');assert.equal(tabs[0].title,'Recent orders •');assert.equal(tabs[0].active,true);assert.equal(tabs[0].running,true);assert.equal(tabs[0].detachable,false);
 const idle=databaseWorkspaceTabs([session],[profile],{},new Set(),{},{},false)[0];assert.equal(idle.running,false);assert.equal(idle.detachable,true);
 for(const state of [{transactionState:'open'},{transactionState:'failed'},{status:'connecting'},{status:'invalidated'}]){const tab=databaseWorkspaceTabs([{...session,...state}],[profile],{},new Set(),{},session.id,true)[0];assert.equal(tab.detachable,false,JSON.stringify(state));}
 for(const field of ['sql','password','secretRef','approval','target','sessionGeneration'])assert.ok(!JSON.stringify(tabs).includes(`"${field}":`));
 assert.equal(databaseSessionId(databaseTabId(session.id)),session.id);assert.equal(databaseSessionId('sftp:synthetic'),null);assert.equal(databaseWorkspaceTabs([session],[profile],{},new Set(),{},session.id,false)[0].active,false);
});

test('SQL tabs never inherit SSH connection grouping',()=>{const first=databaseWorkspaceTabs([databaseContractFixture.session],[databaseContractFixture.profile],{},new Set(),{},'',false)[0];assert.equal(first.connectionKey,undefined);const second={...first,id:'database:second'};const ssh={id:'ssh:one',connectionKey:'ssh:same-profile'};assert.deepEqual(groupWorkspaceTabs([first,ssh,second]),[first.id,ssh.id,second.id]);});
