import type { DatabaseProfile, DatabaseSession } from '../models/database';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { Icon } from '../ui/Icon';
import { DatabaseEngineIcon } from './DatabaseEngineIcon';

export function DatabaseConsolePicker({ profile, sessions, titleFor, canCreate, onCreate, onSelect, onClose }: {
  profile: DatabaseProfile;
  sessions: DatabaseSession[];
  titleFor: (id: string) => string;
  canCreate: boolean;
  onCreate: () => void;
  onSelect: (id: string) => void;
  onClose: () => void;
}) {
  return <Dialog title="查询控制台" className="database-console-picker"
    onClose={onClose} initialFocusSelector=".database-console-picker__new:not(:disabled)"
    footer={<Button onClick={onClose}>取消</Button>}>
    <div className="database-console-picker__source">
      <DatabaseEngineIcon engine={profile.config.engine} /><strong>{profile.config.name}</strong>
    </div>
    <button type="button" className="database-console-picker__new" disabled={!canCreate} onClick={onCreate}>
      <Icon name="plus" />新建 Console
    </button>
    {sessions.length > 0 && <div className="database-console-picker__sessions" role="group" aria-label="已打开的 Console">
      {sessions.map(session => <button type="button" key={session.id} onClick={() => onSelect(session.id)}>
        <Icon name="fileTerminal" /><span>{titleFor(session.id)}</span>
        <small>{session.status === 'ready' ? '已连接' : session.status === 'running' ? '运行中' : session.status === 'cancelling' ? '正在取消' : '未就绪'}</small>
      </button>)}
    </div>}
  </Dialog>;
}
