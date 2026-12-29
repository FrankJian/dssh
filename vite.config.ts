import { defineConfig } from "vite";
import { env } from "node:process";
import { createRequire } from "node:module";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import react from "@vitejs/plugin-react";

const require = createRequire(import.meta.url);
const brunoOhm = require.resolve("ohm-js/dist/ohm.js", { paths: [require.resolve("@usebruno/lang")] });

const host = env.TAURI_DEV_HOST;

// https://vite.dev/config/
export default defineConfig(async ({ mode }) => ({
  // Parallel QA servers must not replace the running desktop app's dependencies.
  cacheDir: mode.endsWith("-qa") ? `node_modules/.vite-${mode}` : "node_modules/.vite",
  plugins: [react(), {
    name: "editor-pdf-assets",
    apply: "build",
    generateBundle() {
      // PDF.js resolves these by filename, including CJK character maps.
      const root = dirname(require.resolve("pdfjs-dist/package.json"));
      const emit = (name: string) => this.emitFile({
        type: "asset", fileName: "pdfjs/" + name, source: readFileSync(join(root, name)),
      });
      emit("LICENSE");
      for (const dir of ["cmaps", "standard_fonts", "iccs", "wasm"]) {
        for (const name of readdirSync(join(root, dir))) {
          if (!name.startsWith("quickjs-")) emit(dir + "/" + name);
        }
      }
    },
  }],
  // Bruno uses the CommonJS Ohm API; its ESM default export is incompatible with require().
  resolve: { alias: [{ find: /^ohm-js$/, replacement: brunoOhm }] },
  // Dependencies reached from toolbox workers are discovered only on first run
  // unless they are pre-bundled. Avoid reloading the workbench mid-conversion.
  optimizeDeps: {
    ...(["editor-qa", "database-qa"].includes(mode) ? { entries: ["tests/editor/*.html", "tests/database/*.html", "tests/sidebar/*.html"] } : {}),
    include: ["saxes", "smol-toml", "toml-eslint-parser", "sql-formatter", "bcryptjs", "node-forge", "zxcvbn",
      ...(["editor-qa", "database-qa"].includes(mode) ? ["monaco-editor", "@monaco-editor/react",
        "monaco-editor/editor/standalone/browser/standaloneServices.js",
        "monaco-editor/platform/hover/browser/hover.js"] : [])],
  },

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    // Prepare the QA entry graphs before the first two browser workers race to load them.
    ...(["editor-qa", "database-qa"].includes(mode) ? { warmup: { clientFiles: ["./tests/editor/fixture.tsx", "./tests/editor/workbench.tsx", "./tests/database/fixture.tsx"] } } : {}),
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"],
    },
  },
}));
