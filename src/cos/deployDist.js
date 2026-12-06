// deployDist.js —— 静态站点一键部署编排器（各仓 deploy-cdn 薄配置层的唯一后端）
//
// 凭证策略（与 2026-10-25 起的安全基线一致）：
//   - 默认 OAuth→STS：.env 中即使残留 COS_SECRET_ID/SECRET_KEY 也忽略（历史泄露密钥）
//   - 仅 opts.allowEnvKeys=true（CI 注入 secrets 场景，如 YesPlayMusic deploy-web）才走 env 永久密钥
//
// @param {object} opts
// @param {string} opts.distDir          本地 dist 绝对路径
// @param {string} opts.configName       storage config 名（STS 授权配置）
// @param {string} opts.prefix           COS 部署前缀（如 www/index / www/music/dist）
// @param {boolean} [opts.allowEnvKeys=false]
// @param {boolean} [opts.anonymous=false] 匿名只读模式（不上传，仅构造客户端）
// @param {boolean} [opts.gzip=false]    同名 .gz 压缩体优先上传（Content-Encoding: gzip）
// @param {boolean} [opts.importantFirst=false] 先传 index.html/main 再传其余
// @param {number} [opts.concurrency=12]
// @param {(rel: string) => string} [opts.cacheControlFor]
// @param {object|null} [opts.clean=null]  { retentionMs, dryRun }；null = 不清理
// @param {string} [opts.cdnDomain]      打印用 CDN 入口域名
// @param {'list-buckets'|'head-bucket'|'none'} [opts.permissionCheck='list-buckets']
//        head-bucket：桶级权限密钥（CI secrets 常见）用 headBucket 探测，getService 会 403
import fs from 'node:fs';
import path from 'node:path';
import { fetchTempCredentials } from './sts.js';
import { createCosClient } from './client.js';
import { getAllFiles } from './files.js';
import { uploadFiles } from './upload.js';
import { cleanBuildArtifacts } from './clean.js';
import { cacheControlByHash } from './cache.js';

export async function deployDist(opts) {
  const {
    distDir,
    configName,
    prefix,
    allowEnvKeys = false,
    anonymous = false,
    gzip = false,
    importantFirst = false,
    concurrency = 12,
    cacheControlFor = cacheControlByHash,
    clean = null,
    cdnDomain,
    permissionCheck = 'list-buckets',
  } = opts;

  if (!fs.existsSync(distDir)) {
    console.error(`错误: dist 目录不存在，请先构建项目: ${distDir}`);
    process.exit(1);
  }

  const cosBaseDir = prefix.endsWith('/') ? prefix : `${prefix}/`;
  const envSecretId = process.env.COS_SECRET_ID;
  const envSecretKey = process.env.COS_SECRET_KEY;
  let cos;
  let bucket = process.env.COS_BUCKET;
  let region = process.env.COS_REGION;

  if (anonymous) {
    const { default: COS } = await import('cos-nodejs-sdk-v5');
    cos = new COS({ Anonymous: true });
    console.log('使用匿名访问模式');
  } else if (allowEnvKeys && envSecretId && envSecretKey) {
    const { default: COS } = await import('cos-nodejs-sdk-v5');
    cos = new COS({ SecretId: envSecretId, SecretKey: envSecretKey });
    console.log('🔑 使用 CI 注入的 env 永久密钥（secrets，不落仓库）');
  } else {
    if (envSecretId || envSecretKey) {
      console.warn('⚠️  env 中的 COS_SECRET_ID/SECRET_KEY 已弃用（历史泄露密钥），本次忽略，强制走 OAuth→STS');
    }
    console.log(`🔐 走 OAuth→STS 获取临时密钥（configName=${configName}）...`);
    const cred = await fetchTempCredentials({ configName, prefix: prefix.replace(/\/+$/, '') });
    cos = await createCosClient(cred);
    if (cred.bucket) bucket = cred.bucket;
    if (cred.region) region = cred.region;
    console.log(`✅ STS 临时密钥就绪（30min，权限收敛到 ${cred.prefix}）`);
  }

  if (!bucket || !region) {
    console.error('错误: 缺少 bucket/region（env COS_BUCKET/COS_REGION 或 STS 返回均无）');
    process.exit(1);
  }

  // 权限检查
  if (permissionCheck !== 'none') {
    try {
      if (permissionCheck === 'head-bucket') {
        await new Promise((resolve, reject) =>
          cos.headBucket({ Bucket: bucket, Region: region }, (err) => (err ? reject(err) : resolve())),
        );
      } else {
        await new Promise((resolve, reject) =>
          cos.getService({}, (err, data) => (err ? reject(err) : resolve(data))),
        );
      }
      console.log('COS 权限检查通过');
    } catch (err) {
      console.error('COS 权限检查失败:', err.message || err);
      if (!anonymous) process.exit(1);
    }
  }

  // 清理旧产物
  if (clean) {
    try {
      await cleanBuildArtifacts({ cos, distDir, bucket, region, keyPrefix: cosBaseDir, ...clean });
    } catch (err) {
      console.error('清理远程旧文件失败，已中止部署。如需强制部署可跳过清理（opts.clean=null）');
      process.exit(1);
    }
  }

  // 上传（可选 important-first）
  const files = getAllFiles(distDir, { skipPrecompressed: gzip });
  console.log(`找到 ${files.length} 个文件需要上传（并发 ${concurrency}）`);
  let uploadList = files;
  if (importantFirst) {
    const important = files.filter((f) => f.includes('index.html') || f.includes('main'));
    uploadList = [...important, ...files.filter((f) => !important.includes(f))];
    console.log('首先上传关键文件...');
  }

  const { uploaded, failedKeys } = await uploadFiles({
    cos,
    files: uploadList,
    distDir,
    keyPrefix: cosBaseDir,
    bucket,
    region,
    concurrency,
    gzip,
    cacheControlFor,
  });
  if (failedKeys.length) {
    throw new Error(`${failedKeys.length} 个文件上传失败（${failedKeys.slice(0, 5).join(', ')}${failedKeys.length > 5 ? '…' : ''}）`);
  }
  console.log(`✅ 上传完成: ${uploaded} 个文件`);

  const cosUrl = `https://${bucket}.cos.${region}.myqcloud.com/${cosBaseDir}index.html`;
  console.log('部署完成!');
  console.log(`访问地址: ${cosUrl}`);
  if (cdnDomain) {
    console.log(`CDN 地址: ${cdnDomain.replace(/\/+$/, '')}/${cosBaseDir}index.html`);
  }
  return { bucket, region, cosBaseDir, uploaded };
}
