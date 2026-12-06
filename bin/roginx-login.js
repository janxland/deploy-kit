#!/usr/bin/env node
// roginx-login CLI 入口：pnpm roginx-login
import { login } from '../src/oauth/login.js';

login().catch((e) => {
  console.error('❌ 启动失败:', e);
  process.exit(1);
});
