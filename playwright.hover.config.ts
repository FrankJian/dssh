import {defineConfig} from '@playwright/test';
import config from './playwright.database.config';
export default defineConfig({...config,testMatch:'hover.browser.spec.mjs',projects:[{name:'chromium',use:{...config.use}},{name:'webkit',use:{...config.use,browserName:'webkit',launchOptions:{}}}]});
