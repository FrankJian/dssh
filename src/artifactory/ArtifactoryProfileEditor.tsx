import { useId, useState, type FormEvent } from "react";
import type { ArtifactoryProfile, SaveArtifactoryProfileRequest } from "../services/artifactoryService";
import { Button } from "../ui/Button";
import { ConnectionFormGroup } from "../ui/ConnectionFormGroup";
import { ConnectionSaveError } from "../ui/ConnectionSaveError";
import { Dialog } from "../ui/Dialog";
import { Icon } from "../ui/Icon";
import { IconButton } from "../ui/IconButton";

export function ArtifactoryProfileEditor({ profile, onSave, onClose }: {
  profile: ArtifactoryProfile | null;
  onSave: (request: SaveArtifactoryProfileRequest) => Promise<void>;
  onClose: () => void;
}) {
  const formId = useId();
  const tokenId = useId();
  const [name, setName] = useState(profile?.name ?? "");
  const [baseUrl, setBaseUrl] = useState(profile?.baseUrl ?? "");
  const [token, setToken] = useState("");
  const [tokenVisible, setTokenVisible] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<Error | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      await onSave({ id: profile?.id, name, baseUrl, token: token || undefined });
    } catch (cause) {
      setError(cause instanceof Error ? cause : new Error("保存连接失败。"));
    } finally {
      setSaving(false);
    }
  }

  return <Dialog title={profile ? "编辑 Artifactory 连接" : "添加 Artifactory 连接"}
    className="artifactory-editor" busy={saving} onClose={onClose} initialFocusSelector="input"
    footer={<><Button disabled={saving} variant="ghost" onClick={onClose}>取消</Button>
      <Button disabled={saving} type="submit" form={formId} variant="primary">{saving ? "保存中…" : "保存连接"}</Button></>}>
    <form id={formId} className="app-dialog__form" onSubmit={(event) => void submit(event)}>
      <fieldset disabled={saving} className="artifactory-profile-form">
        <ConnectionFormGroup title="连接信息" icon="database">
          <label className="field"><span>连接名称</span><input required value={name} onChange={(event) => setName(event.target.value)} placeholder="例如：生产构件库" /></label>
          <label className="field"><span>JFrog Platform URL</span><input required type="url" value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} placeholder="https://example.jfrog.io" title="平台地址，也可使用以 /artifactory 结尾的地址" /></label>
          {baseUrl.trim().toLowerCase().startsWith("http://") ? <p className="artifactory-editor__warning">HTTP 不加密，请仅在可信网络中使用。</p> : null}
        </ConnectionFormGroup>
        <ConnectionFormGroup title="认证" icon="shield">
          <div className="field"><label htmlFor={tokenId}>Access Token</label>
            <div className="artifactory-profile-form__secret">
              <input id={tokenId} autoComplete="off" required={!profile} value={token} onChange={(event) => setToken(event.target.value)} type={tokenVisible ? "text" : "password"} placeholder={profile ? "留空则保留原 Token" : "输入 Access Token"} />
              <IconButton disabled={saving} label={tokenVisible ? "隐藏 Token" : "显示 Token"} aria-pressed={tokenVisible} onClick={() => setTokenVisible((value) => !value)}><Icon name={tokenVisible ? "eyeOff" : "eye"} /></IconButton>
            </div>
          </div>
        </ConnectionFormGroup>
      </fieldset>
      {error ? <ConnectionSaveError error={error} message="无法保存连接，请检查地址、Token 和本机存储后重试。" /> : null}
    </form>
  </Dialog>;
}
