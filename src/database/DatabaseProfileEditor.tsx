import { useRef, useState } from "react";
import type { DatabaseConfig, DatabaseEngineInfo, DatabaseEnvironment, DatabasePasswordUpdate, DatabaseProfile, DatabaseTarget, DatabaseTlsMode } from "../models/database";
import { saveDatabaseProfile, testDatabaseConnection } from "../services/database";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { SelectMenu } from "../ui/SelectMenu";
import { useConfirmation } from "../ui/useConfirmation";
import { open as chooseFile } from "@tauri-apps/plugin-dialog";
import { ConnectionFormGroup } from "../ui/ConnectionFormGroup";

import {databaseDefaultPort,databaseEngineAvailable} from "./engineInfo";

type NetworkTarget = Extract<DatabaseTarget, { kind: "network" }>;
export function newDatabaseConfig(): DatabaseConfig {
  return { name: "", engine: "postgres", environment: "development", target: { kind: "network", host: "", port: 5432, username: "", database: "", schema: null, tls: { mode: "verifyFull", caFile: null }, sshProfileId: null } };
}

export function DatabaseProfileEditor({ profile, copy = false, sshProfiles, engineInfos, onSaved, onClose }: {
  engineInfos: readonly DatabaseEngineInfo[];
  profile: DatabaseProfile | null;
  copy?: boolean;
  sshProfiles: readonly { id: string; name: string; host: string }[];
  onSaved: (profile: DatabaseProfile, cleanupPending: boolean) => void;
  onClose: () => void;
}) {
  const [config, setConfig] = useState<DatabaseConfig>(() => profile ? { ...structuredClone(profile.config), name: copy ? `${profile.config.name} 副本` : profile.config.name } : newDatabaseConfig());
  const [passwordAction, setPasswordAction] = useState<DatabasePasswordUpdate["action"]>("keep");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [testResult, setTestResult] = useState("");
  const target = config.target.kind === "network" ? config.target : null;
  const supported = databaseEngineAvailable(config,engineInfos);
  const networkDraft=useRef<Record<string,NetworkTarget>>(target?{[config.engine]:target}:{});
  const fileDraft=useRef(config.target.kind==="file"?config.target.path:"");
  const {requestConfirmation,confirmationDialog}=useConfirmation();
  function setEngine(engine:string){
    if(config.target.kind==="network")networkDraft.current[config.engine]=config.target;else fileDraft.current=config.target.path;
    const base=target??(newDatabaseConfig().target as NetworkTarget);
    const next=networkDraft.current[engine]??{...base,port:base.port===databaseDefaultPort(config.engine)?databaseDefaultPort(engine):base.port,schema:engine==="postgres"?base.schema:null};
    update({engine,target:engine==="sqlite"?{kind:"file",path:fileDraft.current}:next});setPassword("");setPasswordAction("keep");
  }
  async function pickFile(){setBusy(true);setError("");try{const selected=await chooseFile({title:"选择 SQLite 文件",directory:false,multiple:false,filters:[{name:"SQLite",extensions:["sqlite","sqlite3","db"]},{name:"所有文件",extensions:["*"]}]});if(typeof selected==="string")update({target:{kind:"file",path:selected}});}catch{setError("无法选择文件，请重试或输入路径。");}finally{setBusy(false);}}

  function update(patch: Partial<DatabaseConfig>) { setConfig(c => ({ ...c, ...patch })); setTestResult(""); setError(""); }
  function updateTarget(patch: Partial<NetworkTarget>) { if (target) update({ target: { ...target, ...patch } }); }
  async function test() {
    setBusy(true); setError(""); setTestResult("");
    try {
      const result = await testDatabaseConnection({ config, password: passwordAction === "replace" ? password : passwordAction === "clear" ? "" : null, profileId: target && !copy ? profile?.id ?? null : null, expectedRevision: target && !copy ? profile?.revision ?? null : null });
      setTestResult(`${target?"连接成功":"文件可用"} · ${BigInt(result.elapsedMicros) / 1000n} ms${target?(result.tlsVerified?" · TLS 已验证":" · 未验证 TLS"):""}`);
    } catch (error) { setError(error instanceof Error ? error.message : "连接测试失败。"); }
    finally { setBusy(false); }
  }
  async function save() {
    if(!target && profile?.hasPassword && !copy && !await requestConfirmation({title:"清除不适用的网络密码",message:"保存为 SQLite 后，将清除这条配置已保存的网络密码并关闭原会话。",confirmLabel:"保存并清除密码",destructive:true}))return;
    setBusy(true); setError("");
    try {
      const secret: DatabasePasswordUpdate = !target ? {action:"clear"} : passwordAction === "replace" ? { action: "replace", value: password } : { action: passwordAction };
      const result = await saveDatabaseProfile({ id: !copy ? profile?.id ?? null : null, expectedRevision: !copy ? profile?.revision ?? null : null, config, password: secret });
      setPassword(""); onSaved(result.profile, result.credentialCleanupPending);
    } catch (error) { setError(error instanceof Error ? error.message : "保存失败。"); }
    finally { setBusy(false); }
  }
  return <><Dialog title={copy ? "复制数据库连接" : profile ? "编辑数据库连接" : "新建数据库连接"} onClose={onClose} busy={busy} className="database-profile-editor" initialFocusSelector="[name=database-name]"
    footer={<><Button disabled={busy} onClick={onClose}>取消</Button><Button disabled={busy || !supported} onClick={() => void test()}>{busy ? "处理中…" : "测试连接"}</Button><Button variant="primary" disabled={busy || !supported} onClick={() => void save()}>保存</Button></>}>
    <fieldset disabled={busy} className="database-form">
      <ConnectionFormGroup title="连接" icon="database">
        <label>名称<input name="database-name" value={config.name} maxLength={256} onChange={e => update({ name: e.target.value })} /></label>
        <label>数据库类型<SelectMenu ariaLabel="数据库类型" value={config.engine} onChange={setEngine} options={[
          { value: "postgres", label: "PostgreSQL" }, { value: "mysql", label: "MySQL" }, { value: "mariadb", label: "MariaDB" }, { value: "sqlite", label: "SQLite" },
          ...(!["postgres", "mysql", "mariadb", "sqlite"].includes(config.engine) ? [{ value: config.engine, label: `${config.engine}（不支持）`, disabled: true }] : []),
        ]} /></label>
        <label>环境<SelectMenu ariaLabel="数据库环境" value={config.environment} onChange={environment => update({ environment: environment as DatabaseEnvironment })} options={[{ value: "local", label: "本地" }, { value: "development", label: "开发" }, { value: "staging", label: "预发布" }, { value: "production", label: "生产 · 默认锁定" }]} /></label>
        {target ? <>
          <div className="database-form__pair"><label>主机<input value={target.host} maxLength={253} onChange={e => updateTarget({ host: e.target.value })} /></label><label>端口<input type="number" min={1} max={65535} value={target.port || ""} onChange={e => updateTarget({ port: Number(e.target.value) })} /></label></div>
          <div className={config.engine==="postgres"?"database-form__pair":undefined}><label>数据库<input value={target.database} maxLength={4096} onChange={e => updateTarget({ database: e.target.value })} /></label>{config.engine==="postgres"?<label>Schema<input value={target.schema ?? ""} maxLength={4096} onChange={e => updateTarget({ schema: e.target.value || null })} /></label>:null}</div>
          <label>用户名<input autoComplete="off" value={target.username} maxLength={4096} onChange={e => updateTarget({ username: e.target.value })} /></label>
        </> : config.target.kind==="file"?<label>SQLite 文件<div className="database-file-path"><input aria-label="SQLite 文件路径" value={config.target.path} maxLength={4096} onChange={event=>update({target:{kind:"file",path:event.target.value}})}/><Button variant="ghost" onClick={()=>void pickFile()}>选择文件</Button></div></label>:null}
      </ConnectionFormGroup>
      {target ? <ConnectionFormGroup title="认证与传输" icon="shield">
        <label>密码<SelectMenu ariaLabel="密码保存方式" value={passwordAction} onChange={action => { setPasswordAction(action as DatabasePasswordUpdate["action"]); setPassword(""); setTestResult(""); }} options={[
          { value: "keep", label: profile?.hasPassword && !copy ? "保留已保存密码" : "不保存密码" }, { value: "replace", label: "保存新密码到系统凭据库" }, { value: "clear", label: "清除已保存密码" },
        ]} /></label>
        {passwordAction === "replace" ? <label>新密码<input type="password" autoComplete="new-password" value={password} maxLength={65536} onChange={e => { setPassword(e.target.value); setTestResult(""); }} /></label> : null}
        <label>TLS<SelectMenu ariaLabel="数据库 TLS" value={target.tls.mode} onChange={mode => updateTarget({ tls: { mode: mode as DatabaseTlsMode, caFile: mode === "verifyFull" ? target.tls.caFile : null } })} options={[{ value: "verifyFull", label: "加密并验证证书和主机名" }, { value: "encryptedUnverified", label: "加密但不验证证书（不安全）" }, { value: "disabled", label: "不加密（不安全）" }]} /></label>
        {target.tls.mode === "verifyFull" ? <label>CA 证书路径<input value={target.tls.caFile ?? ""} maxLength={4096} placeholder={config.engine==="postgres"?"留空使用系统信任证书":"留空使用内置信任证书"} onChange={e => updateTarget({ tls: { ...target.tls, caFile: e.target.value || null } })} /></label> : <p className="database-warning" role="status">{target.tls.mode === "disabled" ? "此连接不会加密数据库流量。" : "此连接不会验证数据库服务器身份。"}</p>}
        <label>SSH 隧道<SelectMenu ariaLabel="数据库 SSH 隧道" value={target.sshProfileId ?? ""} onChange={id => updateTarget({ sshProfileId: id || null })} searchable options={[{ value: "", label: "直接连接" }, ...sshProfiles.map(p => ({ value: p.id, label: `${p.name} · ${p.host}` })), ...(target.sshProfileId && !sshProfiles.some(p => p.id === target.sshProfileId) ? [{ value: target.sshProfileId, label: "引用已失效", disabled: true }] : [])]} /></label>
      </ConnectionFormGroup> : null}
    </fieldset>
    {!supported ? <p role="status">此版本尚不能连接该数据库类型。配置仍保留，可返回连接列表删除。</p> : null}
    {testResult ? <p role="status">{testResult}</p> : null}
    {error ? <p className="database-error" role="alert">{error}</p> : null}
  </Dialog>{confirmationDialog}</>;
}
