// login.js —— roginx-cli 浏览器 OAuth 登录（授权码流程，三仓唯一实现）
// 流程：本地回调服务(127.0.0.1:38421) → 打开浏览器 authorize → 拿 code → 换 token → 存本地
// 环境变量：ROGINX_CALLBACK_PORT（默认 38421）、ROGINX_OAUTH_SCOPE（默认 storage:write）、
//           ROGINX_OAUTH_BASE（默认 https://edu.roginx.ink/api）
// 注：redirect_uri 需与服务端 OAuth client 注册一致；若 authorize 拒绝回调地址，
//     用 ROGINX_CALLBACK_PORT 换成历史注册端口（如 8931）重试。
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { saveCredentials } from './credentials.js';
import { oauthBase, CLIENT_ID } from './token.js';

function callbackPort() {
  return parseInt(process.env.ROGINX_CALLBACK_PORT || '38421', 10);
}

function scope() {
  return process.env.ROGINX_OAUTH_SCOPE || 'storage:write';
}

async function exchangeCode(code, redirectUri) {
  const res = await fetch(`${oauthBase()}/auth-center/oauth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri,
      client_id: CLIENT_ID,
    }),
  });
  return res.json();
}

export async function login() {
  const port = callbackPort();
  const redirectUri = `http://127.0.0.1:${port}/callback`;
  const state = Math.random().toString(36).slice(2, 10);

  console.log('=== roginx-cli login（OAuth 授权码流程）===');
  console.log(`回调服务: ${redirectUri}`);
  console.log(`授权端点: ${oauthBase()}/auth-center/oauth/authorize`);

  // 1. 本地回调服务：校验 state、接收 code、换 token、落盘
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, `http://127.0.0.1:${port}`);
    if (url.pathname !== '/callback') {
      res.writeHead(404);
      res.end('Not Found');
      return;
    }
    const code = url.searchParams.get('code');
    const cbState = url.searchParams.get('state');
    const error = url.searchParams.get('error');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    if (error) {
      res.end(`<h3>❌ 登录失败: ${error}</h3><p>可以关闭此页面。</p>`);
      console.error('❌ OAuth 回调带 error:', error);
      process.exitCode = 1;
      server.close();
      return;
    }
    if (cbState !== state) {
      res.end(`<h3>❌ state 校验失败</h3><p>可以关闭此页面。</p>`);
      console.error('❌ state 不匹配，可能 CSRF');
      process.exitCode = 1;
      server.close();
      return;
    }
    res.end(`<h3>✅ 登录成功！</h3><p>已获取授权码，可以关闭此页面。</p>`);
    console.log('✅ 收到授权码 code，正在换取 token...');
    exchangeCode(code, redirectUri)
      .then((tokens) => {
        if (!tokens.accessToken) {
          console.error('❌ 换取 token 失败:', JSON.stringify(tokens));
          process.exitCode = 1;
        } else {
          console.log('✅ token 换取成功！');
          console.log(`   用户: ${tokens.username} (id=${tokens.userId})`);
          console.log(`   角色: ${(tokens.roles || []).join(', ')}`);
          console.log(`   accessToken 有效期: ${Math.round(tokens.expiresIn / 3600)}h`);
          console.log(`   refreshToken 有效期: 90 天`);
          saveCredentials(tokens);
          console.log(`💾 凭证已保存，后续脚本自动读取（STS 临时密钥 30min 收敛到部署前缀）`);
        }
        server.close();
      })
      .catch((e) => {
        console.error('❌ 换取 token 失败:', e.message || e);
        process.exitCode = 1;
        server.close();
      });
  });

  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  console.log(`⏳ 本地回调服务已启动: ${redirectUri}`);

  // 2. 打开浏览器 authorize
  const authorizeUrl =
    `${oauthBase()}/auth-center/oauth/authorize?client_id=${CLIENT_ID}` +
    `&response_type=code&redirect_uri=${encodeURIComponent(redirectUri)}` +
    `&scope=${scope()}&state=${state}`;
  console.log(`\n🌐 正在打开浏览器: ${authorizeUrl}\n`);
  console.log('📢 请在浏览器中登录你的账号，授权后会自动回跳...\n');
  try {
    execFileSync('open', [authorizeUrl], { stdio: 'ignore' });
  } catch {
    console.log('无法自动打开浏览器，请手动复制上面的 URL 到浏览器访问');
  }

  // 3. 等待回调（默认 3 分钟）
  const timeoutMs = parseInt(process.env.ROGINX_LOGIN_TIMEOUT_MS || String(3 * 60 * 1000), 10);
  const timeout = setTimeout(() => {
    console.error('⏰ 等待授权超时，请重试');
    server.close();
    process.exit(1);
  }, timeoutMs);
  server.on('close', () => clearTimeout(timeout));
}
