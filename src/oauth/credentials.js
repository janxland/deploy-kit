// credentials.js —— roginx-cli OAuth 凭证存取（唯一事实源）
// 凭证文件：~/.roginx-cli/credentials.json（由 roginx-login 浏览器授权生成，
// refreshTokens() 原地更新）。文件权限 0600、目录 0700，绝不入仓库。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const CRED_DIR = path.join(os.homedir(), '.roginx-cli');
export const CRED_FILE = path.join(CRED_DIR, 'credentials.json');

export function readCredentials() {
  if (!fs.existsSync(CRED_FILE)) {
    throw new Error(
      `未找到 OAuth 登录凭证: ${CRED_FILE}\n请先执行 pnpm roginx-login 完成浏览器 OAuth 登录`,
    );
  }
  return JSON.parse(fs.readFileSync(CRED_FILE, 'utf-8'));
}

export function saveCredentials(tokens) {
  fs.mkdirSync(CRED_DIR, { recursive: true, mode: 0o700 });
  fs.writeFileSync(CRED_FILE, JSON.stringify(tokens, null, 2), { mode: 0o600 });
  return CRED_FILE;
}

export function hasCredentials() {
  return fs.existsSync(CRED_FILE);
}
