/** UTF-16 offsets match Monaco. This lexer selects text; it never rewrites executed SQL. */
export type SqlDialect = "postgres" | "mysql" | "mariadb" | "sqlite";
export interface SqlRange { start: number; end: number }
const ambiguous = () => new Error("无法可靠确定当前语句，请明确选择 SQL，或运行完整脚本。");
export function sqlStatements(sql: string, dialect: SqlDialect): SqlRange[] {
  if (sql.length > 2 * 1024 * 1024) throw new Error("SQL 超过 2 MiB，请缩小范围。");
  const ranges: SqlRange[] = [];
  let start = 0, i = 0, content = false;
  const words: string[] = [];
  const finish = (end: number) => {
    if (content) {
      // SQL-standard and MySQL compound routine bodies require a parser, not semicolon guessing.
      if ((words.includes("COPY") && words.includes("STDIN")) || (dialect === "sqlite" && words.includes("TRIGGER")) || words.includes("ATOMIC") || words.includes("DELIMITER") ||
          ((dialect === "mysql" || dialect === "mariadb") && words.some(w => ["PROCEDURE", "FUNCTION", "TRIGGER", "EVENT"].includes(w)))) throw ambiguous();
      ranges.push({ start, end });
      if (ranges.length > 1000) throw new Error("语句超过 1000 条，请缩小范围。");
    }
    start = end; content = false; words.length = 0;
  };
  while (i < sql.length) {
    const c = sql[i], n = sql[i + 1];
    if (/\s/.test(c)) { i++; continue; }
    if ((c === "-" && n === "-" && (!/mysql|mariadb/.test(dialect) || !sql[i + 2] || /\s/.test(sql[i + 2]))) || (c === "#" && /mysql|mariadb/.test(dialect))) {
      while (i < sql.length && sql[i] !== "\n" && sql[i] !== "\r") i++;
      continue;
    }
    if (c === "/" && n === "*") {
      // Executable/version comments can themselves contain SQL and delimiters.
      if (/mysql|mariadb/.test(dialect) && (sql[i + 2] === "!" || sql.slice(i + 2, i + 4) === "M!")) throw ambiguous();
      i += 2; let depth = 1;
      while (i < sql.length && depth) {
        if (sql[i] === "/" && sql[i + 1] === "*" && dialect === "postgres") { depth++; i += 2; }
        else if (sql[i] === "*" && sql[i + 1] === "/") { depth--; i += 2; }
        else i++;
      }
      if (depth) throw ambiguous();
      continue;
    }
    if (c === ";") { i++; finish(i); continue; }
    content = true;
    if (c === "\\") throw ambiguous();
    if (c === "$" && dialect === "postgres" && (i === 0 || !/[\w$\u0080-\uffff]/.test(sql[i - 1]))) {
      const tag = /^\$(?:[A-Za-z_\u0080-\uffff][\w\u0080-\uffff]*)?\$/.exec(sql.slice(i));
      if (tag) { const end = sql.indexOf(tag[0], i + tag[0].length); if (end < 0) throw ambiguous(); i = end + tag[0].length; continue; }
    }
    if (c === "'" || c === '"' || (c === "`" && dialect !== "postgres") || (c === "[" && dialect === "sqlite")) {
      const close = c === "[" ? "]" : c;
      const escape = /mysql|mariadb/.test(dialect) || (dialect === "postgres" && c === "'" && /[eE]/.test(sql[i - 1] ?? "") && (i < 2 || !/[\w$]/.test(sql[i - 2])));
      i++; let closed = false;
      while (i < sql.length) {
        if (sql[i] === "\\" && (c === "'" || /mysql|mariadb/.test(dialect))) {
          if (/mysql|mariadb/.test(dialect)) throw ambiguous();
          // PostgreSQL standard_conforming_strings is session-dependent; explicit E strings are known.
          if (dialect === "postgres" && !escape) throw ambiguous();
          if (escape) { i += 2; continue; }
        }
        if (sql[i] === close) { if (sql[i + 1] === close && close !== "]") { i += 2; continue; } i++; closed = true; break; }
        i++;
      }
      if (!closed) throw ambiguous();
      continue;
    }
    if (/[A-Za-z_\u0080-\uffff]/.test(c)) {
      const begin = i++;
      while (i < sql.length && /[\w$\u0080-\uffff]/.test(sql[i])) i++;
      if (words.length < 4096) words.push(sql.slice(begin, i).toUpperCase());
      else throw ambiguous();
      continue;
    }
    i++;
  }
  finish(sql.length);
  return ranges;
}
export function currentSqlStatement(sql: string, offset: number, dialect: SqlDialect): string {
  const ranges = sqlStatements(sql, dialect);
  const position = Math.max(0, Math.min(offset, sql.length));
  const range = ranges.find(r => position >= r.start && position < r.end) ?? (position === sql.length ? ranges[ranges.length - 1] : undefined);
  if (!range) throw new Error("光标处没有可执行语句，请选择 SQL。");
  return sql.slice(range.start, range.end);
}
