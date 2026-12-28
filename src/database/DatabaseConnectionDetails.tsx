import type {DatabaseProfile} from '../models/database';
import {Button} from '../ui/Button';
import {Icon} from '../ui/Icon';
import {IconButton} from '../ui/IconButton';
import {databaseEngineLabel} from './engineInfo';


/**
 * The selected connection's overview. Everyday work starts here: the explorer
 * owns discovery, this surface owns a single connection's identity and actions.
 */
export function DatabaseConnectionDetails({profile, available, busy, onConnect, onEdit, onCopy, onDelete, onNew, onCapabilities, onClearSearch}: {
  onClearSearch?: () => void;
  profile: DatabaseProfile | undefined;
  available: boolean;
  busy: boolean;
  onConnect: () => void;
  onEdit: () => void;
  onCopy: () => void;
  onDelete: () => void;
  onNew: () => void;
  onCapabilities: () => void;
}) {
  if (!profile) {
    return <section className="database-connection-details" aria-label="连接详情">
      <div className="database-connection-empty">
        <Icon name="database" width="32" height="32"/>
        <h2>{onClearSearch ? "未找到连接" : "选择一个数据库连接"}</h2>
        {onClearSearch ? <Button onClick={onClearSearch}>清空搜索</Button>
          : <Button onClick={onNew}><Icon name="plus" width="16" height="16"/>新建连接</Button>}
      </div>
    </section>;
  }
  const target = profile.config.target;
  return <section className="database-connection-details" aria-label="连接详情">
    <header className="database-connection-details__hero">
      <div className="database-connection-details__identity">
        <span className="database-connection-details__mark"><Icon name="database" width="16" height="16"/></span>
        <div>
          <h2>{profile.config.name}</h2>
          <span className="database-muted">{databaseEngineLabel(profile.config.engine)}</span>
        </div>
      </div>
      <div className="database-icon-actions">
        <IconButton label="连接" title="新建 Console" disabled={busy || !available || !!profile.unavailableReason} onClick={onConnect}><Icon name="play"/></IconButton>
        <IconButton label="引擎能力" title="引擎能力" disabled={busy} onClick={onCapabilities}><Icon name="gauge"/></IconButton>
        <IconButton label="编辑连接" title="编辑连接" disabled={busy} onClick={onEdit}><Icon name="settings"/></IconButton>
        <IconButton label="复制连接" title="复制连接" disabled={busy} onClick={onCopy}><Icon name="copy"/></IconButton>
        <IconButton label="删除连接" title="删除连接" disabled={busy} onClick={onDelete}><Icon name="trash"/></IconButton>
        <IconButton label="新建连接" title="新建连接" disabled={busy} onClick={onNew}><Icon name="plus"/></IconButton>
      </div>
    </header>
    {profile.unavailableReason ? <p className="database-warning" role="status">{profile.unavailableReason}</p> : !available ? <p className="database-warning" role="status">此引擎当前不可用。</p> : null}
    <div className="database-connection-details__facts">
      <dl>
        <dt>引擎</dt><dd>{databaseEngineLabel(profile.config.engine)}</dd>
        <dt>身份验证</dt><dd>{profile.hasPassword ? "已保存凭据" : profile.config.target.kind === "file" ? "本地文件" : "连接时询问"}</dd>
      </dl>
      {target.kind === 'network' ? <dl>
        <dt>主机</dt><dd>{target.host}:{target.port}</dd>
        <dt>数据库</dt><dd>{target.database||'全部数据库'}</dd>
        <dt>用户名</dt><dd>{target.username}</dd>
        {target.schema ? <><dt>Schema</dt><dd>{target.schema}</dd></> : null}
      </dl> : <dl>
        <dt>文件</dt><dd>{target.path}</dd>
      </dl>}
    </div>
    <dl className="database-connection-details__security">
      {target.kind === 'network' ? <>
        <dt>TLS</dt><dd>{target.tls.mode === 'verifyFull' ? '加密并验证身份' : target.tls.mode === 'disabled' ? '未加密' : '未验证证书'}</dd>
        {target.sshProfileId ? <><dt>SSH 隧道</dt><dd><Icon name="ssh" width="14" height="14"/> 已启用</dd></> : null}
      </> : null}
    </dl>
    <p className="database-connection-details__hint"><Icon name="fileTerminal" width="14" height="14"/><span>点击工具栏控制台图标打开 Console</span></p>
  </section>;
}
