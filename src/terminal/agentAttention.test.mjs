import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AgentNoticeParser, AgentAttentionLatch, classifyAgentNotice, classifyAgentScreen, claudeScreenCompletion } from './agentAttention.ts';
import { AgentAttentionDetector } from './agentAttentionDetector.ts';
import { claudeQuestionPanel, claudeCompletedTurn } from '../../tests/agent-attention/samples.ts';
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const question = 'OpenAI Codex\r\nWhich framework?\r\n› 1. React\r\n  2. Vue\r\nEnter to select · Esc to cancel';
const approval = 'Claude Code\r\nDo you want to proceed?\r\n❯ 1. Yes\r\n  2. No\r\nEnter to confirm · Esc to cancel';
// These are synthetic structural samples, not claimed as CLI recordings.
test('unknown notices, BEL and progress never become attention', () => {
  assert.deepEqual(classifyAgentNotice('Codex: approval-requested'), { agent:'codex',kind:'approval' });
  assert.deepEqual(classifyAgentNotice('Claude Code: elicitation_dialog'), { agent:'claude',kind:'question' });
  for (const value of ['Task completed', 'codex?', 'Claude Code idle_prompt']) assert.equal(classifyAgentNotice(value), null);
  const prompts=[]; const parser=new AgentNoticeParser(p=>prompts.push(p));
  parser.write('\x07\x1b]9;4;1;80\x07');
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

test('completion notices are distinct and handle every split', () => {
  assert.deepEqual(classifyAgentNotice('Codex: agent-turn-complete'), { agent: 'codex', kind: 'completion' });
  assert.deepEqual(classifyAgentNotice('Claude Code;task_completed'), { agent: 'claude', kind: 'completion' });
  assert.equal(classifyAgentNotice('task completed'), null);
  for (const sequence of ['\x1b]9;Codex: agent-turn-complete\x07', '\x1b]777;notify;Claude Code;task_completed\x1b\\']) {
    for (let index = 0; index <= sequence.length; index++) {
      const found = []; const parser = new AgentNoticeParser(p => found.push(p));
      parser.write(sequence.slice(0, index)); parser.write(sequence.slice(index));
      assert.equal(found.length, 1); assert.equal(found[0].kind, 'completion');
    }
  }
});
test('completion deduplicates, suppresses replay and ignores silence and shell return', async () => {
  const found = []; const sequence = '\x1b]9;Codex: agent-turn-complete\x07';
  const detector = new AgentAttentionDetector(p => found.push(p));
  await detector.restore('', false);
  detector.output('OpenAI Codex\r\nWorking...'); await pause(380);
  detector.output('Task completed in ordinary output'); detector.output('\x1b]133;A\x07');
  await pause(380); assert.equal(found.length, 0);
  detector.output(sequence); detector.output(sequence); assert.equal(found.length, 1);
  detector.input('\x1b[B'); detector.output(sequence); assert.equal(found.length, 1);
  detector.input('next task\r'); detector.output(sequence); assert.equal(found.length, 2);
  detector.dispose();
  const restored = new AgentAttentionDetector(p => found.push(p));
  await restored.restore(sequence, false); restored.output(sequence); assert.equal(found.length, 2);
  restored.input('next task\r'); restored.output(sequence); assert.equal(found.length, 3); restored.dispose();
});

test('OSC 7501 capability detection mirrors terminators, is bounded, and never replies to replay', async () => {
  for (const terminator of ['\x07', '\x1b\\']) {
    const query = '\x1b]7501;?' + terminator;
    for (let index=0; index<=query.length; index++) {
      const replies=[]; const detector=new AgentAttentionDetector(()=>{},()=>{},data=>replies.push(data));
      await detector.restore(query,false); assert.equal(replies.length,0);
      detector.output(query.slice(0,index)); detector.output(query.slice(index));
      assert.deepEqual(replies, ['\x1b]7501;?:states=idle,working,done,blocked,error:kinds=permission,question,auth'+terminator]);
      detector.output(query); detector.output(replies[0]); assert.equal(replies.length,1);
      detector.dispose();
    }
  }
});
test('OSC 7501 reports drive root completion, blocked interaction and independent turns', async () => {
  const found=[]; const detector=new AgentAttentionDetector(p=>found.push(p));
  const report=body=>detector.output('\x1b]7501;'+body+'\x1b\\');
  await detector.restore('',false);
  report('state=working:app=claude-code');
  report('state=done:app=claude-code:id=subagent/one'); assert.equal(found.length,0);
  report('state=done:app=claude-code'); report('state=done:app=claude-code');
  assert.deepEqual(found,[{agent:'claude',kind:'completion'}]);
  report('state=working:app=claude-code');
  report('state=blocked:app=claude-code:kind=permission');
  report('state=blocked:app=claude-code:kind=permission');
  assert.equal(found.length,2); assert.equal(found[1].kind,'approval');
  report('state=working:app=claude-code'); report('state=done:app=claude-code');
  assert.equal(found.length,3); assert.equal(found[2].kind,'completion');
  report('state=idle:app=claude-code'); report('state=error:app=claude-code'); assert.equal(found.length,3);
  detector.dispose();
  const restored=new AgentAttentionDetector(p=>found.push(p));
  await restored.restore('\x1b]7501;state=done:app=claude-code\x07',false);
  restored.output('\x1b]7501;state=done:app=claude-code\x07'); assert.equal(found.length,3); restored.dispose();
});
test('OSC 7501 validates untrusted fields and each split without retaining message content', async () => {
  const sequence='\x1b]7501;state=done:app=claude-code:msg=ZG9uZQ\x07';
  for(let index=0;index<=sequence.length;index++) {
    const found=[]; const detector=new AgentAttentionDetector(p=>found.push(p));
    await detector.restore('',false); detector.output(sequence.slice(0,index)); detector.output(sequence.slice(index));
    assert.deepEqual(found,[{agent:'claude',kind:'completion'}]); detector.dispose();
  }
  const found=[]; const detector=new AgentAttentionDetector(p=>found.push(p)); await detector.restore('',false);
  for(const body of ['state=done:app=other','state=done:app=claude-code:id=../bad!','state=done:app=claude-code:id=',
    'state=done:app=claude-code:msg=Gwo=', 'state=done:app=claude-code:msg=a',
    'state=done:app=claude-code:title='+ 'YQ'.repeat(129),'state=done:app=claude-code:x='+ 'a'.repeat(4100),
    'state=unknown:app=claude-code','state=blocked:app=claude-code:kind=unknown']) detector.output('\x1b]7501;'+body+'\x07');
  assert.equal(found.length,0); detector.dispose();
});

test('Claude real-screen footer needs identity, timestamp and a framed empty NBSP composer', () => {
  assert.ok(claudeScreenCompletion(claudeCompletedTurn));
  for(const value of [
    claudeCompletedTurn.replace('Claude Code v2.1.357','ordinary terminal'),
    claudeCompletedTurn.replace('❯\u00a0 ','❯ still typing'),
    claudeCompletedTurn.replace('· done 8:34 PM','· waiting'),
    claudeCompletedTurn.replace('shift+tab to cycle','unrelated footer'),
    claudeCompletedTurn+'\r\nesc to interrupt',
    'Claude Code\r\nordinary output done 8:34 PM',
  ]) assert.equal(claudeScreenCompletion(value),null);
});
test('Claude completed screen notifies without OSC and deduplicates replay and early submission redraw', async () => {
  const found=[]; const d=new AgentAttentionDetector(p=>found.push(p)); await d.restore('',false);
  const redraw='\x1b[2J\x1b[H'+claudeCompletedTurn;
  d.output(redraw); await pause(380); assert.deepEqual(found,[{agent:'claude',kind:'completion'}]);
  d.output(redraw); await pause(380); assert.equal(found.length,1);
  d.input('next task\r'); d.output(redraw); await pause(380); assert.equal(found.length,1);
  d.output('\x1b[2J\x1b[HClaude Code\r\n✻ Working...\r\nesc to interrupt'); await pause(380);
  d.output(redraw); await pause(380); assert.equal(found.length,2); d.dispose();
  const restored=new AgentAttentionDetector(p=>found.push(p));await restored.restore(redraw,false);
  restored.output(redraw);await pause(380);assert.equal(found.length,2);
  restored.input('next task\r');restored.output(redraw.replace('8:34 PM','8:35 PM'));await pause(380);assert.equal(found.length,3);restored.dispose();
});

test('an explicit completion followed by a late busy redraw and final footer only notifies once', async()=>{
  const found=[];const d=new AgentAttentionDetector(p=>found.push(p));await d.restore('',false);
  d.output('\x1b]9;Claude Code: task_completed\x07');assert.equal(found.length,1);
  d.output('\x1b[2J\x1b[HClaude Code\r\n✻ Working...\r\nesc to interrupt');await pause(380);
  d.output('\x1b[2J\x1b[H'+claudeCompletedTurn);await pause(380);assert.equal(found.length,1);d.dispose();
});

test('Claude redraw bursts scan the final screen and retain split control notices', async t => {
  const found = [];
  const detector = new AgentAttentionDetector(prompt => found.push(prompt));
  t.after(() => detector.dispose());
  await detector.restore('Claude Code\r\n', false);
  const scans = t.mock.method(detector, 'text');
  for (let i = 0; i < 16; i++) detector.output('\r\x1b[2KWorking ' + i);
  detector.output('\x1b]9;Claude Code needs ');
  detector.output('input\x07');
  assert.deepEqual(found, [{ agent: 'claude', kind: 'question' }]);
  await pause(380);
  assert.equal(scans.mock.callCount(), 2);
});

test('ordinary bursts share screen scans without losing a transient split banner', async () => {
  const detector = new AgentAttentionDetector(() => {});
  const original = detector.text.bind(detector);
  let scans = 0;
  detector.text = () => { scans++; return original(); };
  try {
    for (let i = 0; i < 100; i++) detector.output('INFO request finished\r\n');
    await new Promise(resolve => detector.screen.write('', resolve));
    assert.equal(scans, 2);
    detector.output('OpenAI Co');
    detector.output('dex\r\n');
    detector.output('more output\r\n'.repeat(40));
    await new Promise(resolve => detector.screen.write('', resolve));
    assert.equal(detector.agent, 'codex');
  } finally { detector.dispose(); }
});
