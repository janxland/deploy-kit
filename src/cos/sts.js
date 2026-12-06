// sts.js —— OAuth→STS 临时密钥（三仓唯一实现）
// 链路: ~/.roginx-cli/credentials.json（roginx-login 生成）
//       → auth-center /cloud-storage/temp-credentials 换取 30min STS 临时密钥
//       （权限收敛到 configName+prefix；accessToken 过期自动刷新一次重试）
import { readCredentials } from '../oauth/credentials.js';
import { oauthBase, authedFetch } from '../oauth/token.js';

/**
 * 拉取 STS 临时密钥
 * @param {object} opts
 * @param {string} opts.configName COS 配置名（各项目不同：index / admin / educoder / music / 微前端部署…）
 * @param {string} opts.prefix 授权收敛到的 COS 前缀（不含结尾斜杠）
 * @returns {Promise<{secretId, secretKey, sessionToken, bucket, region, prefix, ...}>}
 */
export async function fetchTempCredentials({ configName, prefix }) {
  if (!configName || prefix === undefined) {
    throw new Error('fetchTempCredentials 需要 { configName, prefix }');
  }
  const cred = readCredentials();
  const url =
    `${oauthBase()}/cloud-storage/temp-credentials` +
    `?configName=${encodeURIComponent(configName)}&prefix=${encodeURIComponent(prefix)}`;
  const res = await authedFetch(url, {}, cred);
  if (!res.ok) throw new Error(`获取 STS 临时密钥失败: HTTP ${res.status}`);
  const json = await res.json();
  const d = json.data || json;
  if (!d.secretId || !d.secretKey || !d.sessionToken) {
    throw new Error(`STS 临时密钥返回不完整: ${json.message || ''}`);
  }
  return d; // { secretId, secretKey, sessionToken, bucket, region, prefix, ... }
}
