import assert from "node:assert/strict";
import test from "node:test";
import { mockIPC, clearMocks } from "@tauri-apps/api/mocks";
import { getDatabaseSession, deleteDatabaseProfile, listDatabaseCapabilities, getDatabaseCapabilities } from "../services/database.ts";

globalThis.window = globalThis;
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
