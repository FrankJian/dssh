import { defineConfig } from "vite";
import { builtinModules } from "node:module";
import { copyFile } from "node:fs/promises";

export default defineConfig({
  configFile: false,
  publicDir: false,
  plugins: [{ name: "local-agent-license", closeBundle: () => copyFile(
    "node_modules/@anthropic-ai/claude-agent-sdk/LICENSE.md",
    "src-tauri/resources/local-agent/CLAUDE_AGENT_SDK_LICENSE.md",
  ) }],
  build: {
    target: "node18",
    outDir: "src-tauri/resources/local-agent",
    emptyOutDir: true,
    lib: {
      entry: {
        host: "scripts/local-agent/host.mjs",
        bridge: "scripts/local-agent/bridge.mjs",
        "dsh-plugin": "scripts/local-agent/dsh-plugin.mjs",
      },
      formats: ["es"],
      fileName: (_format, name) => name + ".mjs",
    },
    rolldownOptions: {
      platform: "node",
      external: [...builtinModules, ...builtinModules.map((name) => "node:" + name)],
      output: { minify: false },
    },
  },
});
