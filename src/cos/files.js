// files.js —— dist 文件遍历
import fs from 'node:fs';
import path from 'node:path';

/**
 * 递归收集目录下所有文件
 * @param {string} dir
 * @param {object} [opts]
 * @param {boolean} [opts.skipMap=true] 跳过 sourcemap（不上 CDN，仅本地堆栈解析用）
 * @param {boolean} [opts.skipPrecompressed=false] 跳过 .gz/.br 预压缩产物（ablaze gzip 就地替换模式）
 * @returns {string[]}
 */
export function getAllFiles(dir, { skipMap = true, skipPrecompressed = false } = {}) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const filePath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...getAllFiles(filePath, { skipMap, skipPrecompressed }));
    } else {
      if (skipMap && filePath.endsWith('.map')) continue;
      if (skipPrecompressed && /\.(gz|br)$/i.test(filePath)) continue;
      results.push(filePath);
    }
  }
  return results;
}
