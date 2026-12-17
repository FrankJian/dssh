import { readLines } from "./framing.mjs";

export class RpcPeer {
  sequence = 0;
  pending = new Map();
  constructor(child, onNotification, onRequest) {
    this.child = child;
    this.onNotification = onNotification;
    this.onRequest = onRequest;
    child.stdin.on("error", (error) => this.fail(error));
    readLines(child.stdout, (line) => {
      if (Buffer.byteLength(line) > 1024 * 1024) return this.fail(new Error("Agent 协议帧超过限制"));
      let message;
      try { message = JSON.parse(line); } catch { return this.fail(new Error("Agent 输出不是有效的 JSON 协议")); }
      if (!message || typeof message !== "object" || Array.isArray(message)) return this.fail(new Error("Agent 返回了无效协议对象"));
      if (message.method && message.id !== undefined) {
        Promise.resolve().then(() => this.onRequest(message.method, message.params ?? {})).then(
          (result) => this.send({ jsonrpc: "2.0", id: message.id, result }),
          () => this.send({ jsonrpc: "2.0", id: message.id, error: { code: -32603, message: "请求已拒绝或取消" } }),
        );
      } else if (message.method) {
        try { this.onNotification(message.method, message.params ?? {}); }
        catch { this.fail(new Error("Agent 事件格式不受支持")); }
      } else if (this.pending.has(message.id)) {
        const pending = this.pending.get(message.id);
        this.pending.delete(message.id);
        clearTimeout(pending.timer);
        if (message.error) pending.reject(new Error(message.error.message ?? "Agent 请求失败"));
        else pending.resolve(message.result);
      }
    }, (error) => this.fail(error));
    child.on("error", (error) => this.fail(error));
    child.on("exit", (code) => this.fail(new Error(`Agent 进程已退出（${code ?? "signal"}）${child.safeStderr ? "\n" + child.safeStderr : ""}`)));
  }
  send(message) {
    if (!this.failure && !this.child.stdin.destroyed) this.child.stdin.write(JSON.stringify(message) + "\n");
  }
  request(method, params, timeout = 60000) {
    if (this.failure) return Promise.reject(this.failure);
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Agent 未及时响应 ${method}`));
      }, timeout);
      this.pending.set(id, { resolve, reject, timer });
      this.send({ jsonrpc: "2.0", id, method, params });
    });
  }
  fail(error) {
    if (this.failure) return;
    this.failure = error;
    for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(error); }
    this.pending.clear();
    this.onNotification("transport/error", { message: error.message });
    this.child.kill();
  }
}
