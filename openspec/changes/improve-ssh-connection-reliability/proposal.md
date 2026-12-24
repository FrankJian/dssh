## Why

多地址主机的首个 TCP 地址无响应会阻塞后续尝试。池中断开的闲置连接可能导致首次打开通道失败，等待用户认证也可能被误判为空闲。

## What Changes

- 直连和代理入口采用有限并发的地址回退，限制解析、拨号和代理协商等待。
- 空闲清理识别传输状态，保留正在连接和恢复的条目。

## Capabilities

### New Capabilities

- `ssh-transport-acquisition` 共享 SSH 传输的拨号和空闲复用。

### Modified Capabilities

无。

## Impact

Rust SSH 连接池与网络入口。不修改前端契约、凭据、主机校验或保活策略。
