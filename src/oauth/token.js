// token.js —— OAuth token 刷新与凭证链（三仓唯一实现）
//
// 刷新端点双兜底（三仓历史分裂，实测两个端点都活着，按序取第一个成功者）：
//   1. POST {base}/auth-center/oauth/token   { grant_type: 'refresh_token', refresh_token, client_id }
//   2. POST {base}/auth-center/refresh-token { refreshToken }
//
// 完整凭证链 acquireAccessToken()（CI 优先级从高到低）：
//   1. env ROGINX_ACCESS_TOKEN（显式注入）
//   2. service account：ROGINX_CLIENT_ID + ROGINX_CLIENT_SECRET（client_credentials，CI 首选）
//   3. 本机 ~/.roginx-cli/credentials.json（浏览器登录产物，self-hosted/本地运行）
// 令牌只在内存；accessToken/secretId/secretKey/sessionToken 永不进日志与错误信息。
import { hasCredentials, readCredentials, saveCredentials } from './credentials.js';

export const CLIENT_ID = 'roginx-cli';

export function oauthBase() {
  return (process.env.ROGINX_OAUTH_BASE || 'https://edu.roginx.ink/api').replace(/\/+$/, '');
}

async function postJson(url, body) {
  return fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

/** 标准 OAuth 端点：grant_type=refresh_token */
async function refreshViaOauthToken(refreshToken) {
  const res = await postJson(`${oauthBase()}/auth-center/oauth/token`, {
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
    client_id: CLIENT_ID,
  });
  const json = await res.json().catch(() => ({}));
  const data = json.data || json;
  if (res.ok && data.accessToken) return data;
  return null;
}

/** 业务自建端点：POST /auth-center/refresh-token { refreshToken } */
async function refreshViaRefreshTokenEndpoint(refreshToken) {
  const res = await postJson(`${oauthBase()}/auth-center/refresh-token`, { refreshToken });
  const json = await res.json().catch(() => ({}));
  const data = json.data || json;
  if (res.ok && data.accessToken) return data;
  return null;
}

/**
 * 用 refreshToken 换新 token 并原地更新凭证文件（保留用户信息字段）
 * @returns {Promise<object>} 更新后的完整凭证
 */
export async function refreshTokens(cred = null) {
  const current = cred || readCredentials();
  if (!current.refreshToken) {
    throw new Error('凭证缺少 refreshToken，请重新执行 pnpm roginx-login');
  }
  const data =
    (await refreshViaOauthToken(current.refreshToken)) ||
    (await refreshViaRefreshTokenEndpoint(current.refreshToken));
  if (!data || !data.accessToken) {
    throw new Error(`OAuth 刷新失败，请重新执行 pnpm roginx-login`);
  }
  const updated = { ...current, ...data };
  saveCredentials(updated);
  console.log('🔄 OAuth token 已自动刷新');
  return updated;
}

/** service account：client_credentials 换取访问令牌（CI 场景，无本机凭证依赖） */
export async function serviceAccountToken() {
  const clientId = process.env.ROGINX_CLIENT_ID;
  const clientSecret = process.env.ROGINX_CLIENT_SECRET;
  if (!clientId || !clientSecret) return null;
  const res = await postJson(`${oauthBase()}/auth-center/oauth/token`, {
    grant_type: 'client_credentials',
    client_id: clientId,
    client_secret: clientSecret,
  });
  if (!res.ok) {
    throw new Error(
      `service account 换取访问令牌失败: HTTP ${res.status}（检查 ROGINX_CLIENT_ID/SECRET 与服务端 client_credentials 支持）`,
    );
  }
  const json = await res.json();
  const body = json.data || json;
  const token = body.accessToken || body.access_token;
  if (!token) throw new Error('service account 响应缺少 accessToken');
  return token;
}

/**
 * 完整凭证链：env 显式注入 > service account > 本机登录凭证（401 时调用方自行 refreshTokens 重试）
 * @returns {Promise<{token: string, source: string}>}
 */
export async function acquireAccessToken() {
  if (process.env.ROGINX_ACCESS_TOKEN) {
    return { token: process.env.ROGINX_ACCESS_TOKEN, source: 'env(显式注入)' };
  }
  const sa = await serviceAccountToken();
  if (sa) return { token: sa, source: 'service-account' };
  if (hasCredentials()) {
    const cred = await refreshTokens();
    return { token: cred.accessToken, source: 'local-oauth' };
  }
  throw new Error(
    '无可用凭证：需 ROGINX_CLIENT_ID+ROGINX_CLIENT_SECRET（service account，CI 首选）或本机 ~/.roginx-cli/credentials.json（roginx-login 生成）',
  );
}

/**
 * 带自动刷新的授权请求：401 时 refreshTokens 后重试一次
 * @param {string} url
 * @param {object} [options] fetch options
 * @param {object} [cred] 已持有的凭证（缺省自动读凭证文件）
 * @returns {Promise<Response>}
 */
export async function authedFetch(url, options = {}, cred = null) {
  const call = (accessToken) =>
    fetch(url, {
      ...options,
      headers: { ...(options.headers || {}), Authorization: `Bearer ${accessToken}` },
    });
  let current = cred || readCredentials();
  let res = await call(current.accessToken);
  if (res.status === 401) {
    console.log('🔄 accessToken 已过期，自动刷新后重试...');
    current = await refreshTokens(current);
    res = await call(current.accessToken);
  }
  return res;
}
