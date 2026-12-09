import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

export const fixtureSeed = 0x44535348;
export const serverMatrix = Object.freeze([
  { engine: "postgres", series: "17", transport: ["direct", "ssh"], tls: true },
  { engine: "mysql", series: "8.4", transport: ["direct", "ssh"], tls: true },
  { engine: "mariadb", series: "11.4", transport: ["direct", "ssh"], tls: true },
  { engine: "sqlite", series: "bundled", transport: ["file"], tls: false },
]);

export function fixtureRows({ rows = 24, columns = 12, seed = fixtureSeed } = {}) {
  if (!Number.isSafeInteger(rows) || rows < 1 || rows > 1_000_000) throw new Error("rows must be 1..1000000");
  if (!Number.isInteger(columns) || columns < 2 || columns > 128) throw new Error("columns must be 2..128");
  let state = seed >>> 0;
  return (function* () {
    for (let row = 0; row < rows; row++) {
      const values = [String(row + 1)];
      for (let col = 1; col < columns; col++) {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        values.push(state % 11 === 0 ? null : state % 13 === 0 ? "" : `合成-${col}-${state.toString(16)}`);
      }
      yield values;
    }
  })();
}

export function* fixtureSql(engine, options = {}) {
  if (!serverMatrix.some(e => e.engine === engine)) throw new Error("unsupported fixture engine");
  const columns = options.columns ?? 12;
  const rows = fixtureRows(options);
  const quote = engine === "mysql" || engine === "mariadb" ? "`" : '"';
  const names = Array.from({ length: columns }, (_, i) => `${quote}c${i}${quote}`);
  yield `CREATE TABLE dssh_synthetic_fixture (${names.map((name, i) => `${name} ${i ? "TEXT" : "BIGINT PRIMARY KEY"}`).join(", ")});\n`;
  for (const row of rows) {
    // Only generated data goes here. MySQL backslash mode cannot alter these literals.
    yield `INSERT INTO dssh_synthetic_fixture VALUES (${row.map((value, i) => value === null ? "NULL" : i === 0 ? value : `'${value.replaceAll("'", "''")}'`).join(", ")});\n`;
  }
}

export function fixtureDigest(engine, options) {
  const hash = createHash("sha256");
  for (const fragment of fixtureSql(engine, options)) hash.update(fragment);
  return hash.digest("hex");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [engine = "postgres", count = "24", width = "12", output] = process.argv.slice(2);
  const options = { rows: Number(count), columns: Number(width) };
  const digest = fixtureDigest(engine, options);
  if (output) {
    // Async iterable writes bounded fragments rather than joining a million rows in memory.
    await writeFile(output, fixtureSql(engine, options), { flag: "wx" });
  }
  process.stdout.write(JSON.stringify({ engine, ...options, seed: fixtureSeed, sha256: digest, output: output ?? null }) + "\n");
}
