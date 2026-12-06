# @roginx/deploy-kit

roginx 三仓（ablaze-frontend-monorepo / YesPlayMusic / monorepo-qiankun-template）共享的部署工具链。
收敛前同一套 OAuth→STS→COS 上传链路在各仓复制了 4-5 份（冗余清单 #1/#2/#3），本包是唯一实现。

## 链路总览

```
浏览器 OAuth 授权（roginx-login CLI）
  → ~/.roginx-cli/credentials.json（0600，refreshToken 90 天）
    → token 刷新（oauth/token 双端点兜底）/ service account（CI）
      → /cloud-storage/temp-credentials → 30min STS 临时密钥（收敛到 configName+prefix）
        → COS 上传（重试 + 并发 + Cache-Control 策略）/ 安全清理 / 一键部署
```

## CLI

```bash
roginx-login        # 浏览器授权码流程，写 ~/.roginx-cli/credentials.json
```

环境变量：`ROGINX_OAUTH_BASE`（默认 https://edu.roginx.ink/api）、
`ROGINX_CALLBACK_PORT`（默认 38421，需与服务端 OAuth client 注册的回调一致）、
`ROGINX_OAUTH_SCOPE`（默认 storage:write）。

## API

### oauth

- `readCredentials() / saveCredentials(tokens) / hasCredentials()`
- `refreshTokens(cred?)` — refreshToken 换新 token 并原地落盘（`/auth-center/oauth/token` 主、`/auth-center/refresh-token` 兜底）
- `serviceAccountToken()` — `ROGINX_CLIENT_ID/SECRET` client_credentials（CI 首选）
- `acquireAccessToken()` — 完整凭证链：env 注入 > service account > 本机凭证
- `authedFetch(url, options?, cred?)` — Bearer 请求，401 自动刷新重试一次

### cos

- `fetchTempCredentials({ configName, prefix })` — 30min STS 临时密钥（401 自动刷新）
- `createCosClient(sts)` — 以 STS 构造 cos-nodejs-sdk-v5 客户端
- `deployDist(opts)` — 一键部署编排器（STS/env 密钥、权限检查、可选清理、上传、地址打印）
- `uploadFiles({ cos, files, distDir, keyPrefix, bucket, region, ... })` — 并发上传 + 3 次退避重试，返回 `{ uploaded, failedKeys }`
- `listRemoteObjects(cos, { bucket, region, prefix })` / `deleteObjects(cos, { bucket, region, keys })`
- `cleanBuildArtifacts({ cos, distDir, bucket, region, keyPrefix, retentionMs, dryRun })` — 白名单+类型+保留期三重过滤的安全清理
- `getAllFiles(dir, { skipMap, skipPrecompressed })`
- `getMimeType(file)` / `cacheControlByHash(rel)`（hash 文件名 immutable、其余 no-cache）/ `HASHED_ASSET_RE`

## 实战经验沉淀（勿删）

- Cache-Control 必须走 SDK 顶层参数，放 Headers 不生效（曾致 index.html 被缓存 60 天）。
- 上传必须带退避重试：跨境 socket hang up 会造成「新入口指向未上传 chunk」的白屏混合态。
- 删除必须 `Quiet:false`：曾把 STS 无删权的 AccessDenied 全部静默吞掉，清理从未成功。
- 固定名文件（entry.js / sw.js / favicon）绝不允许 immutable；只有带内容 hash 的文件名可长缓存。
- 旧产物保留 7 天：旧标签页懒加载旧 hash chunk，部署即删会 404 半死。

## 接入方式

```jsonc
// 各仓 package.json
"@roginx/deploy-kit": "github:janxland/deploy-kit#v1.0.0"
```

各仓只保留薄配置层（configName / prefix / cache 策略 / 业务闸门），链路实现全部在本包。
