import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AgentNoticeParser, AgentAttentionLatch, classifyAgentNotice, classifyAgentScreen } from './agentAttention.ts';
import { AgentAttentionDetector } from './agentAttentionDetector.ts';
import { claudeQuestionPanel } from '../../tests/agent-attention/samples.ts';
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const question = 'OpenAI Codex\r\nWhich framework?\r\n› 1. React\r\n  2. Vue\r\nEnter to select · Esc to cancel';
const approval = 'Claude Code\r\nDo you want to proceed?\r\n❯ 1. Yes\r\n  2. No\r\nEnter to confirm · Esc to cancel';
// These are synthetic structural samples, not claimed as CLI recordings.
test('only classified requests become attention; no completion/unknown/BEL/progress', () => {
  assert.deepEqual(classifyAgentNotice('Codex: approval-requested'), { agent:'codex',kind:'approval' });
  assert.deepEqual(classifyAgentNotice('Claude Code: elicitation_dialog'), { agent:'claude',kind:'question' });
  for (const value of ['Task completed', 'Codex agent-turn-complete', 'codex?', 'Claude Code idle_prompt']) assert.equal(classifyAgentNotice(value), null);
  const prompts=[]; const parser=new AgentNoticeParser(p=>prompts.push(p));
  parser.write('\x07\x1b]9;4;1;80\x07\x1b]9;Codex: agent-turn-complete\x07');
  assert.equal(prompts.length,0);
});
test('OSC handles every split, BEL/ST termination, oversize and interrupted sequence', () => {
  for (const seq of ['\x1b]9;Codex: approval-requested\x07','\x1b]777;notify;Claude Code;agent_needs_input\x1b\\']) {
    for(let index=0;index<=seq.length;index++) {
      const prompts=[]; const parser=new AgentNoticeParser(p=>prompts.push(p));
      parser.write(seq.slice(0,index));parser.write(seq.slice(index));assert.equal(prompts.length,1);
    }
  }
  const prompts=[];const parser=new AgentNoticeParser(p=>prompts.push(p));
  parser.write('\x1b]9;'+ 'x'.repeat(9000)); parser.write('Claude Code needs input\x07');
  parser.write('\x1b]9;Codex needs input\x1b[31m');
  assert.equal(prompts.length,0);
  parser.write('\x1b]9;Codex needs input\x07');assert.equal(prompts.length,1);
});
test('current screen needs CLI chrome, question controls and actionable footer', () => {
  assert.equal(classifyAgentScreen(question).kind,'question');
  assert.equal(classifyAgentScreen(question.replace('› 1. React','❯ React')).kind,'question');assert.equal(classifyAgentScreen(approval).kind,'approval');
  for (const text of ['AskUserQuestion({questions: []})','Why is this slow?','OpenAI Codex\nThinking...','Claude Code\nExample: AskUserQuestion\n1. React']) assert.equal(classifyAgentScreen(text),null);
});
test('a new header cannot reuse controls from an older CLI screen',()=>{
  assert.equal(classifyAgentScreen(question+'\nClaude Code is not installed.'),null);
  assert.equal(classifyAgentScreen(approval+'\nOpenAI Codex\nWorking...'),null);
});
test('request latch deduplicates redraw, arrows and sources but allows another submitted request', () => {
  const latch=new AgentAttentionLatch();const prompt={agent:'codex',kind:'question'};
  assert.equal(latch.observe(prompt),true);assert.equal(latch.notice(prompt),false);
  latch.input('\x1b[B');assert.equal(latch.notice(prompt),false);
  latch.input('\r');latch.observe(null);assert.equal(latch.observe(prompt),true);
  latch.restore(true);assert.equal(latch.observe(prompt),false);
  latch.input('\r');assert.equal(latch.notice(prompt),true);
});
test('headless detector parses redraw, suppresses snapshot, ends stale prompts and is bounded', async () => {
  const found=[];let ended=0;
  const detector=new AgentAttentionDetector(p=>found.push(p),()=>ended++);
  await detector.restore('',false);
  detector.output('\x1b[2J\x1b[H'+question);
  await pause(380);assert.equal(found.length,1);
  detector.input('\x1b[B');detector.output('\x1b[2J\x1b[H'+question);
  await pause(380);assert.equal(found.length,1);
  detector.input('\r');detector.output('\x1b[2J\x1b[HOpenAI Codex\r\nWorking...');
  await pause(380);assert.equal(ended,1);
  detector.output('\x1b[2J\x1b[H'+question);await pause(380);assert.equal(found.length,2);
  detector.output('x'.repeat(65537));detector.output('\x1b]9;Codex needs input\x07');await pause(350);assert.equal(found.length,3);
  detector.dispose();
  const restored=new AgentAttentionDetector(p=>found.push(p));await restored.restore(question,false);
  restored.output('\r');await pause(380);assert.equal(found.length,3);restored.dispose();
});

test('Chinese selection, text and approval screens retain the same conservative boundary',()=>{
  assert.deepEqual(classifyAgentScreen('Claude Code\n请选择框架？\n❯ 1. 示例 A\n  2. 示例 B\n回车选择 · Esc取消'),{agent:'claude',kind:'question'});
  assert.deepEqual(classifyAgentScreen('OpenAI Codex\n请输入回答\nEnter to submit'),{agent:'codex',kind:'question'});
  assert.deepEqual(classifyAgentScreen('Claude Code\n是否允许执行？\n❯ 1. 允许\n 2. 拒绝\n回车确认 · Esc取消'),{agent:'claude',kind:'approval'});
  assert.equal(classifyAgentScreen('日志：AskUserQuestion 需要输入答案。'),null);
  assert.equal(classifyAgentScreen('Claude Code\n普通问题？\n输出暂停了'),null);
});

test('shell boundaries suppress old screen content and permit a later CLI launch',async()=>{
  const found=[];const detector=new AgentAttentionDetector(p=>found.push(p));
  await detector.restore('',false);detector.output(question);await pause(380);assert.equal(found.length,1);
  detector.output('\x1b]133;A\x07\r\n$ ');await pause(380);assert.equal(found.length,1);
  detector.output('ordinary shell output\r\nClaude Code is not installed.\r\n');await pause(380);assert.equal(found.length,1);
  detector.output('\x1b[2J\x1b[H'+question);await pause(380);assert.equal(found.length,2);detector.dispose();
  const restored=new AgentAttentionDetector(p=>found.push(p));
  await restored.restore(question+'\x1b]133;A\x1b\\\r\n$ ',false);
  restored.output('ordinary shell output');await pause(380);assert.equal(found.length,2);restored.dispose();
});
test('four streams retain explicit notices and input handling after a 64 MB screen flood',async t=>{
  const notices=[];const detectors=Array.from({length:4},(_,i)=>new AgentAttentionDetector(p=>notices.push([i,p])));
  await Promise.all(detectors.map(d=>d.restore('',false)));
  const heap=process.memoryUsage().heapUsed;const start=performance.now();const chunk='x'.repeat(16000);
  for(let packet=0;packet<1000;packet++)for(const detector of detectors)detector.output(chunk);
  const elapsed=performance.now()-start;
  for(const detector of detectors){detector.output('\x1b]777;notify;Claude Code;agent_needs_input\x07');detector.input('\r');detector.output('\x1b]9;Codex: approval-requested\x07');}
  assert.equal(notices.length,8);assert.ok(elapsed<2000,`flood processing took ${elapsed}ms`);
  const heapDelta=process.memoryUsage().heapUsed-heap;assert.ok(heapDelta<32*1024*1024,`heap grew by ${heapDelta}`);
  t.diagnostic(JSON.stringify({bytes:64000000,streams:4,elapsedMs:Math.round(elapsed),heapDelta}));
  detectors.forEach(d=>d.dispose());
});


test('screenshot AskUserQuestion panel is recognized without a startup banner',()=>{
  assert.deepEqual(classifyAgentScreen(claudeQuestionPanel),{agent:'claude',kind:'question'});
  for(const text of [
    '普通日志？\n❯ 1. 示例\n  2. 其他\nEnter to select · Esc to cancel',
    claudeQuestionPanel.replace('  6. Chat about this',''),
    claudeQuestionPanel.replace('  5. Type something.',''),
    claudeQuestionPanel.replace('❯ 1. 米饭/面食','  1. 米饭/面食'),
    claudeQuestionPanel+'\r\n$ ordinary output',
  ]) assert.equal(classifyAgentScreen(text),null);
});


test('screenshot panel survives ANSI redraw and shell boundaries without OSC notifications',async()=>{
  const found=[];const detector=new AgentAttentionDetector(p=>found.push(p));
  await detector.restore('',false);
  detector.output('\x1b]133;A\x07$ ');
  const redraw='\x1b[2J\x1b[H'+claudeQuestionPanel.replace('❯ 1.','\x1b[35m❯ 1.').replace('米饭/面食','米饭/面食\x1b[0m');
  for(let i=0;i<redraw.length;i+=17)detector.output(redraw.slice(i,i+17));
  await pause(380);assert.deepEqual(found,[{agent:'claude',kind:'question'}]);
  detector.input('\x1b[B');detector.output(redraw);await pause(380);assert.equal(found.length,1);
  detector.input('\r');detector.output('\x1b[2J\x1b[HWorking...');await pause(380);
  detector.output(redraw);await pause(380);assert.equal(found.length,2);detector.dispose();
  const restored=new AgentAttentionDetector(p=>found.push(p));
  await restored.restore(claudeQuestionPanel,false);restored.output('\r');await pause(380);
  assert.equal(found.length,2);restored.dispose();
});
