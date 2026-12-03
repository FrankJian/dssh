import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import type { S3Profile } from "../models";
import { testS3Connection } from "../services/s3Service";
import { CommandError } from "../services/tauri";
import { Button } from "../ui/Button";
import { ConnectionFormGroup } from "../ui/ConnectionFormGroup";
import { Dialog } from "../ui/Dialog";
import { ErrorDetails } from "../ui/ErrorDetails";
import { Icon } from "../ui/Icon";
import { SettingsSwitch } from "../ui/SettingsSwitch";
import { createEmptyS3ProfileDraft, s3ProfileToDraft, s3RequestFromDraft, validateS3Draft, type S3ProfileDraft, type S3ProfileEditorMode } from "./profileTypes";

interface Props {
  mode: S3ProfileEditorMode;
  profile: S3Profile | null;
  onClose: () => void;
  onSubmit: (draft: S3ProfileDraft) => Promise<void>;
}

export function S3ProfileEditor({ mode, profile, onClose, onSubmit }: Props) {
  const formId = useId();
  const [draft, setDraft] = useState(() => profile ? s3ProfileToDraft(profile) : createEmptyS3ProfileDraft());
  const [error, setError] = useState<{ message: string; code?: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testSucceeded, setTestSucceeded] = useState(false);
  const testSuccessTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const testGeneration = useRef(0);
  const busy = saving || testing;

  function clearTestSuccess() {
    if (testSuccessTimer.current) clearTimeout(testSuccessTimer.current);
    testSuccessTimer.current = null;
    setTestSucceeded(false);
  }
  useEffect(() => {
    clearTestSuccess();
    setDraft(profile ? s3ProfileToDraft(profile) : createEmptyS3ProfileDraft());
    setError(null);
    setTesting(false);
    return () => { testGeneration.current++; if (testSuccessTimer.current) clearTimeout(testSuccessTimer.current); };
  }, [profile]);

  function update<K extends keyof S3ProfileDraft>(key: K, value: S3ProfileDraft[K]) {
    clearTestSuccess();
    setDraft(current => ({ ...current, [key]: value }));
  }
  function validate() {
    const message = validateS3Draft(draft, mode === "create");
    if (message) setError({ message });
    return !message;
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || !validate()) return;
    setSaving(true); setError(null);
    try { await onSubmit(draft); }
    catch (cause) { setError({ message: "无法保存 S3 配置，请检查连接信息和本机存储后重试。", code: cause instanceof CommandError ? cause.code : "s3_save_failed" }); }
    finally { setSaving(false); }
  }
  async function testConnection() {
    if (busy || !validate()) return;
    const generation = ++testGeneration.current;
    clearTestSuccess(); setTesting(true); setError(null);
    try {
      await testS3Connection(s3RequestFromDraft(draft), profile?.id);
      if (generation !== testGeneration.current) return;
      setTestSucceeded(true);
      testSuccessTimer.current = setTimeout(() => { setTestSucceeded(false); testSuccessTimer.current = null; }, 3000);
    } catch (cause) {
      if (generation === testGeneration.current) setError({ message: "S3 连接测试失败，请检查地址、访问凭据和网络后重试。", code: cause instanceof CommandError ? cause.code : "s3_test_failed" });
    } finally { if (generation === testGeneration.current) setTesting(false); }
  }

  return <Dialog title={mode === "create" ? "新建 S3 配置" : "编辑 S3 配置"} className="profile-editor--s3" busy={busy} onClose={onClose} initialFocusSelector="input"
    footer={<><Button className={`s3-profile-editor__test${testSucceeded ? " is-success" : ""}`} disabled={busy} onClick={() => void testConnection()} variant="ghost">{testing ? "测试中…" : testSucceeded ? <><Icon name="check" />连接成功</> : "测试连接"}</Button>
      <Button disabled={busy} onClick={onClose} variant="ghost">取消</Button><Button type="submit" form={formId} variant="primary" disabled={busy}>{saving ? "保存中…" : "保存"}</Button></>}>
    <form id={formId} className="app-dialog__form" onSubmit={(event) => void submit(event)}>
      <fieldset className="s3-profile-form" disabled={busy}>
        <ConnectionFormGroup title="连接信息" icon="bucket">
          <label className="field"><span>配置名称</span><input value={draft.name} onChange={e => update("name", e.currentTarget.value)} /></label>
          <div className="form-grid form-grid--host-port">
            <label className="field"><span>主机名</span><input placeholder="s3.amazonaws.com" value={draft.host} onChange={e => update("host", e.currentTarget.value)} /></label>
            <label className="field"><span>端口号</span><input type="number" min={1} max={65535} value={draft.port} onChange={e => update("port", e.currentTarget.value)} /></label>
          </div>
          <label className="settings-control-row"><span>TLS 加密</span><SettingsSwitch checked={draft.useTls} onChange={e => update("useTls", e.currentTarget.checked)} /></label>
          {!draft.useTls ? <p className="s3-profile-form__warning">连接未加密，请仅在可信网络中使用。</p> : null}
          <label className="settings-control-row"><span>强制使用路径式访问</span><SettingsSwitch checked={draft.forcePathStyle} onChange={e => update("forcePathStyle", e.currentTarget.checked)} /></label>
        </ConnectionFormGroup>
        <ConnectionFormGroup title="访问凭据" icon="shield">
          <label className="field"><span>Access Key ID</span><input value={draft.accessKeyId} onChange={e => update("accessKeyId", e.currentTarget.value)} /></label>
          <label className="field"><span>Secret Access Key</span><input autoComplete="off" type="password" placeholder={mode === "edit" ? "留空保持不变" : "输入 Secret Access Key"} value={draft.secretAccessKey} onChange={e => update("secretAccessKey", e.currentTarget.value)} /></label>
          <label className="field"><span>Session Token（可选）</span><input autoComplete="off" type="password" placeholder={profile?.hasSessionToken ? "留空保持不变" : undefined} value={draft.sessionToken} onChange={e => update("sessionToken", e.currentTarget.value)} /></label>
        </ConnectionFormGroup>
        <ConnectionFormGroup title="默认位置、权限与标签" icon="settings" collapsible>
          <label className="field"><span>默认存储桶（可选）</span><input value={draft.defaultBucket} onChange={e => update("defaultBucket", e.currentTarget.value)} /></label>
          <label className="field"><span>默认上传权限</span><select value={draft.defaultAcl} onChange={e => update("defaultAcl", e.currentTarget.value as S3ProfileDraft["defaultAcl"])}>
            <option value="">不发送 ACL（推荐）</option>{["private", "public-read", "public-read-write", "authenticated-read"].map(acl => <option key={acl} value={acl}>{acl}</option>)}
          </select></label>
          <label className="field"><span>标签（逗号分隔）</span><input value={draft.tags} onChange={e => update("tags", e.currentTarget.value)} /></label>
          <label className="field"><span>描述</span><textarea rows={2} value={draft.description} onChange={e => update("description", e.currentTarget.value)} /></label>
          <label className="settings-control-row"><span>设为收藏</span><SettingsSwitch checked={draft.favorite} onChange={e => update("favorite", e.currentTarget.checked)} /></label>
        </ConnectionFormGroup>
      </fieldset>
      {error ? <div className="form-errors" role="alert"><p>{error.message}</p>{error.code ? <ErrorDetails code={error.code} /> : null}</div> : null}
    </form>
  </Dialog>;
}
