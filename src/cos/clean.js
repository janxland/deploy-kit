// clean.js —— 旧构建产物安全清理（ablaze 白名单策略，三仓唯一实现）
//
// 安全策略（白名单 + 类型双重过滤）：
//   1) 扫描本次 dist，得到所有包含 .js/.css 的目录（相对路径，如 'assets/'）
//   2) 仅当远端对象位于这些目录之一时才考虑删除
//   3) 进一步要求扩展名为 .js/.css/.map（构建产物类型）
// 远端手动上传的 js/、css/、cdn/、img/ 等目录只要 dist 里没有同名目录就永不会被清理；
// dist 含 assets/ 时，远端 assets/ 下的图片/字体等非构建产物也不删。
//
// 保留期（默认 7 天）：旧标签页仍持有上一版入口并会懒加载旧 hash chunk，部署即删
// 会让其下一次路由切换 404、应用半死（线上实测复现过）。
import path from 'node:path';
import { getAllFiles } from './files.js';
import { BUILD_FILE_EXTENSIONS } from './cache.js';
import { listRemoteObjects, deleteObjects } from './upload.js';

const DEFAULT_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * 扫描 dist，返回所有含 .js/.css 的子目录（相对 dist，结尾带 '/'；根目录用 ''）
 */
function getBuildAssetDirs(distDir) {
  const files = getAllFiles(distDir);
  const dirs = new Set();
  for (const file of files) {
    const ext = path.extname(file).toLowerCase();
    if (ext !== '.js' && ext !== '.css') continue;
    const rel = path.relative(distDir, file).replace(/\\/g, '/');
    const idx = rel.lastIndexOf('/');
    dirs.add(idx === -1 ? '' : rel.slice(0, idx + 1));
  }
  return [...dirs];
}

/**
 * @param {object} opts
 * @param {object} opts.cos
 * @param {string} opts.distDir
 * @param {string} opts.bucket
 * @param {string} opts.region
 * @param {string} opts.keyPrefix  生产根前缀（以 / 结尾）
 * @param {number} [opts.retentionMs=7d] 保留期；0 表示不保留
 * @param {boolean} [opts.dryRun=false]
 * @returns {Promise<{deleted: number}>} 未删任何对象时 deleted 为 0
 */
export async function cleanBuildArtifacts({
  cos,
  distDir,
  bucket,
  region,
  keyPrefix,
  retentionMs = DEFAULT_RETENTION_MS,
  dryRun = false,
}) {
  const baseDir = keyPrefix.replace(/\\/g, '/');
  console.log(`\n正在清理远程旧构建产物: ${bucket}/${baseDir}`);

  const buildDirs = getBuildAssetDirs(distDir);
  if (buildDirs.length === 0) {
    console.log('本次 dist 未发现 .js/.css 文件，跳过清理');
    return { deleted: 0 };
  }
  console.log(
    `构建产物目录（仅在这些目录下清理 .js/.css/.map）: ${buildDirs.map((d) => baseDir + (d || '<root>')).join(', ')}`,
  );

  // 本次会上传的同名文件不删（putObject 覆盖即可）
  const currentKeys = new Set(
    getAllFiles(distDir).map((f) => baseDir + path.relative(distDir, f).replace(/\\/g, '/')),
  );

  let latestList;
  try {
    latestList = await listRemoteObjects(cos, { bucket, region, prefix: baseDir });
  } catch (error) {
    console.warn('⚠️  列出远程文件失败，跳过清理:', error.message || error);
    return { deleted: 0 };
  }

  const retentionCutoff = Date.now() - retentionMs;
  const keys = [];
  for (const item of latestList) {
    const rel = item.Key.slice(baseDir.length);
    const inBuildDir = buildDirs.some((d) => (d === '' ? !rel.includes('/') : rel.startsWith(d)));
    if (!inBuildDir) continue;
    if (!BUILD_FILE_EXTENSIONS.has(path.extname(rel).toLowerCase())) continue;
    if (currentKeys.has(item.Key)) continue;
    if (
      retentionMs > 0 &&
      item.LastModified &&
      new Date(item.LastModified).getTime() > retentionCutoff
    )
      continue;
    keys.push(item.Key);
  }

  const skipped = latestList.length - keys.length;
  console.log(`扫描到远端 ${latestList.length} 个对象，跳过 ${skipped} 个非构建产物/非目标目录文件`);
  if (keys.length === 0) {
    console.log('没有需要清理的旧构建产物');
    return { deleted: 0 };
  }

  console.log(`发现 ${keys.length} 个旧构建产物，开始删除...`);
  keys.slice(0, 10).forEach((k) => console.log('  - ' + k));
  if (dryRun) {
    console.log('\n[dry-run] 实际未删除任何文件');
    return { deleted: 0 };
  }

  const { deleted, failures } = await deleteObjects(cos, { bucket, region, keys });
  console.log(`✅ 已清理 ${deleted} 个旧文件${failures.length ? `，${failures.length} 个失败` : ''}`);
  return { deleted };
}
