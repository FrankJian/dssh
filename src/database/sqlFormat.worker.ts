import { format, type SqlLanguage } from "sql-formatter";
self.onmessage = (event: MessageEvent<{ sql: string; dialect: string }>) => {
  try {
    const { sql, dialect } = event.data;
    if (sql.length > 2 * 1024 * 1024) throw new Error();
    const language: SqlLanguage = dialect === "postgres" ? "postgresql" : dialect === "mariadb" ? "mariadb" : dialect === "mysql" ? "mysql" : "sqlite";
    const output = format(sql, { language, tabWidth: 2 });
    if (output.length > 4 * 1024 * 1024) throw new Error();
    self.postMessage({ output });
  } catch { self.postMessage({ error: "无法格式化这段 SQL，原内容已保留。" }); }
};
