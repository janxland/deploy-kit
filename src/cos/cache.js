// cache.js —— Cache-Control 策略（踩坑沉淀，全部走 SDK 顶层 CacheControl 参数；
// 放进 Headers 不会被识别为对象元数据，曾导致 index.html 被桶默认策略缓存 60 天）
//
// 带内容 hash 的文件名（如 index-f8b4124f.js）：内容变 → 文件名变，可永久缓存。
// 注意只有这类文件允许 immutable；favicon.svg、manifest.json 等「同名覆盖」文件一旦
// 被 max-age=31536000 缓死，部署后用户永远拿旧文件（2026-11-20 admin 仓实锤）。
// vite 内容 hash 8 位（含 base64 变体的 -/_），各仓正则的超集
export const HASHED_ASSET_RE =
  /-[A-Za-z0-9_-]{8,}\.(?:js|mjs|css|woff2?|ttf|eot|otf|png|jpe?g|gif|webp|svg|ico|mp4|wasm)$/i;

export const BUILD_FILE_EXTENSIONS = new Set(['.js', '.css', '.map']);

/**
 * 默认策略（admin/quick-upload 收敛后的版本）：
 * - hash 命名资源 → max-age=31536000, immutable
 * - 其余（index.html、固定名 entry/worker、favicon 等）→ no-cache
 */
export function cacheControlByHash(relativePath) {
  return HASHED_ASSET_RE.test(relativePath) ? 'max-age=31536000, immutable' : 'no-cache';
}

/** 保守策略：全部 no-cache（浏览器/边缘每次用前再验证，etag 未变则 304） */
export function cacheControlNoCache() {
  return 'no-cache';
}
