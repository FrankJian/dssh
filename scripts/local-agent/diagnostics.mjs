/** Sanitize diagnostic and permission text, independently of engine credentials. */
export function safeDiagnostic(value, limit = 4096) {
  return String(value)
    .replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)/g, "[已脱敏私钥]")
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [已脱敏]")
    .replace(/\bsk-[A-Za-z0-9_-]{8,}/g, "[已脱敏]")
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, "[已脱敏]")
    .replace(/((?:api[_-]?key|access[_-]?token|refresh[_-]?token|password|secret)["']?\s*[:=]\s*["']?)[^\s"'<>]+/gi, "$1[已脱敏]")
    .slice(0, limit);
}
export function safeArguments(value) {
  if (typeof value === "string") return safeDiagnostic(value, Number.MAX_SAFE_INTEGER);
  if (Array.isArray(value)) return value.map(safeArguments);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, entry]) => [
    key,
    /^(?:authorization|proxy-authorization|x-api-key|apiKey|password|secret|token|accessToken|refreshToken|cookie|set-cookie)$/i.test(key)
      ? "[已脱敏]" : safeArguments(entry),
  ]));
  return value;
}

export function errorCategory(message) {
  if (/401|403|unauth|authenticat|login|API.?key|credential|认证|登录|密钥/i.test(message)) return "authentication";
  if (/profile|model|config|配置|模型/i.test(message)) return "configuration";
  if (/protocol|JSON|hook|批准策略|交互能力/i.test(message)) return "protocol";
  if (/timeout|超时|未及时响应|ECONN|network|网络/i.test(message)) return "connection";
  return "runtime";
}
