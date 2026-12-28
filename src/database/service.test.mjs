import assert from "node:assert/strict";
import test from "node:test";
import { mockIPC, clearMocks } from "@tauri-apps/api/mocks";
import { acknowledgeDatabaseBatch, cancelDatabaseQuery, getDatabaseSession, deleteDatabaseProfile, listDatabaseCapabilities, getDatabaseCapabilities, prepareDatabaseHandoff, getDatabaseHandoffSnapshot } from "../services/database.ts";

globalThis.window = globalThis;
test("grid ACK and cancellation only send control fields from a full subscription", async () => {
  const control = { queryId: "q", sessionGeneration: "3", subscriptionGeneration: "8" };
  const query = Object.freeze({ ...control, sessionId: "s", ownerWindow: "detached-test" });
  const calls = [];
  mockIPC((command, args) => { calls.push([command, args]); return true; });
  try {
    await acknowledgeDatabaseBatch({ query, resultSetId: "r", sequence: "5" });
    assert.equal(await cancelDatabaseQuery(query), true);
    assert.deepEqual(calls, [
      ["database_acknowledge_batch", { ack: { query: control, resultSetId: "r", sequence: "5" } }],
      ["database_cancel_query", { query: control }],
    ]);
  } finally { clearMocks(); }
});
test("cumulative ACKs are ordered per subscription and a failed queue is released", async () => {
  const first = Promise.withResolvers();
  const calls = [];
  mockIPC((command, { ack }) => {
    assert.equal(command, "database_acknowledge_batch");
    calls.push([ack.query.subscriptionGeneration, ack.sequence]);
    if (calls.length === 1) return first.promise;
    if (ack.sequence === "3") throw { code: "database_invalid_ack", message: "invalid" };
  });
  const send = (sequence, subscriptionGeneration = "1") => acknowledgeDatabaseBatch({
    query: { queryId: "q", sessionGeneration: "1", subscriptionGeneration },
    resultSetId: "r", sequence,
  });
  try {
    const a = send("1"), b = send("2");
    await send("1", "2");
    assert.deepEqual(calls, [["1", "1"], ["2", "1"]]);
    first.resolve();
    await Promise.all([a, b]);
    assert.deepEqual(calls.at(-1), ["1", "2"]);
    const failed = await Promise.allSettled([send("3"), send("4")]);
    for (const result of failed) assert.equal(result.reason.code, "database_invalid_ack");
    assert.equal(calls.length, 4);
    await send("5");
    assert.deepEqual(calls.at(-1), ["1", "5"]);
  } finally { first.resolve(); clearMocks(); }
});
test("database services normalize AppError and send no caller-supplied owner", async () => {
  mockIPC((command, args) => {
    assert.equal(command, "database_get_session");
    assert.deepEqual(args, { target: { sessionId: "synthetic", sessionGeneration: "1" } });
    throw { code: "database_session_changed", message: "数据库会话归属已变化。" };
  });
  try {
    await assert.rejects(getDatabaseSession({ sessionId: "synthetic", sessionGeneration: "1" }), error => error instanceof Error && error.code === "database_session_changed" && error.message === "数据库会话归属已变化。");
  } finally { clearMocks(); }
});
test("profile deletion uses an expected revision rather than silently overwriting another window", async () => {
  mockIPC((command,args) => { assert.equal(command,"database_delete_profile"); assert.deepEqual(args,{id:"synthetic",expectedRevision:"2"}); return true; });
  try { assert.equal(await deleteDatabaseProfile("synthetic","2"),true); } finally { clearMocks(); }
});

test("capability services use backend metadata and only send the session generation", async () => {
  const target = {sessionId:"synthetic",sessionGeneration:"7"};
  const calls=[];
  mockIPC((command,args) => { calls.push({command,args}); return command === "database_list_capabilities" ? [] : {serverVersion:"synthetic"}; });
  try {
    assert.deepEqual(await listDatabaseCapabilities(),[]);
    assert.equal((await getDatabaseCapabilities(target)).serverVersion,"synthetic");
    assert.deepEqual(calls,[{command:"database_list_capabilities",args:{}},{command:"database_get_capabilities",args:{target}}]);
  } finally { clearMocks(); }
});

test('handoff snapshot travels in transient IPC with no caller-supplied owner',async()=>{
 const target={sessionId:'synthetic',sessionGeneration:'7'};const calls=[];
 mockIPC((command,args)=>{calls.push({command,args});return command==='database_handoff_snapshot'?'synthetic snapshot':{id:'h1'};});
 try{
  await prepareDatabaseHandoff(target,'synthetic snapshot');assert.equal(await getDatabaseHandoffSnapshot('h1'),'synthetic snapshot');
  assert.deepEqual(calls,[{command:'database_handoff_prepare',args:{target,snapshot:'synthetic snapshot'}},{command:'database_handoff_snapshot',args:{handoffId:'h1'}}]);
 }finally{clearMocks();}
});
