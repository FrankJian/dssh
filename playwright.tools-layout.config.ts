import { defineConfig } from '@playwright/test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import editorConfig from './playwright.editor.config';

export default defineConfig({
  ...editorConfig,
  testDir: './tests/tools-layout',
  outputDir: join(tmpdir(), 'dssh-tools-layout-playwright'),
  workers: 1,
  globalTimeout: 6 * 60_000,
  reporter: 'list',
});
