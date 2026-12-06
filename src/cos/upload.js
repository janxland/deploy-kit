// upload.js —— COS 上传/列举/删除原语（三仓唯一实现）
// 沉淀的实战经验：
// - 重试：跨境 socket hang up / EPIPE 偶发，3 次递增退避；否则线上会长期处于
//   「新 index.html 指向未上传 hash chunk」的混合态（白屏 + ChunkLoadError）。
// - 失败不静默：failedKeys 交调用方硬失败，绝不谎报成功。
// - 删除回执：Quiet:false 逐对象回执——Quiet:true 曾把 STS 无删权的 AccessDenied
//   全部吞掉，「清理」实际从未删成过。
import fs from 'node:fs';
import path from 'node:path';
import { getMimeType } from './mime.js';

function promisify(fn) {
  return new Promise((resolve, reject) => fn((err, data) => (err ? reject(err) : resolve(data))));
}

/**
 * 并发上传文件列表到 COS
 * @param {object} opts
 * @param {object} opts.cos        COS 客户端
 * @param {string} opts.distDir    本地 dist 绝对路径
 * @param {string} opts.keyPrefix  COS Key 前缀（以 / 结尾）
 * @param {string} opts.bucket
 * @param {string} opts.region
 * @param {number} [opts.concurrency=12]
 * @param {number} [opts.maxAttempts=3]
 * @param {boolean} [opts.gzip=false] 存在同名 .gz 时上传压缩体并声明 Content-Encoding
 * @param {(rel: string) => string} [opts.cacheControlFor] Cache-Control 策略
 * @param {(filePath: string) => string} [opts.mimeFor]
 * @returns {Promise<{uploaded: number, failedKeys: string[]}>}
 */
export async function uploadFiles({
  cos,
  files,
  distDir,
  keyPrefix,
  bucket,
  region,
  concurrency = 12,
  maxAttempts = 3,
  gzip = false,
  cacheControlFor,
  mimeFor = getMimeType,
}) {
  const normalizedPrefix = keyPrefix.replace(/\\/g, '/');
  let uploaded = 0;
  const failedKeys = [];

  const putOne = async (file) => {
    const rel = path.relative(distDir, file).replace(/\\/g, '/');
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      throw new Error(`dist 相对路径异常，拒绝上传: ${rel}`);
    }
    const key = `${normalizedPrefix}${rel}`;

    const gzipPath = `${file}.gz`;
    const useGzip = gzip && fs.existsSync(gzipPath);
    const bodyPath = useGzip ? gzipPath : file;

    let lastError = null;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        await promisify((cb) =>
          cos.putObject(
            {
              Bucket: bucket,
              Region: region,
              Key: key,
              Body: fs.createReadStream(bodyPath),
              ContentType: mimeFor(file),
              CacheControl: cacheControlFor ? cacheControlFor(rel) : 'no-cache',
              ACL: 'public-read',
              Headers: {
                'Access-Control-Allow-Origin': '*',
                ...(useGzip ? { 'Content-Encoding': 'gzip' } : {}),
              },
            },
            cb,
          ),
        );
        lastError = null;
        break;
      } catch (err) {
        lastError = err;
        if (attempt < maxAttempts) {
          await new Promise((r) => setTimeout(r, 300 * attempt));
          console.warn(`重试第 ${attempt} 次: ${rel}`);
        }
      }
    }
    if (lastError) {
      console.error(`上传失败: ${rel}`, lastError.message || lastError);
      failedKeys.push(key);
    } else {
      uploaded++;
      if (uploaded % 20 === 0) console.log(`上传进度: ${uploaded}`);
    }
  };

  if (!files || !files.length) throw new Error('uploadFiles 缺少 files');

  for (let i = 0; i < files.length; i += concurrency) {
    await Promise.all(files.slice(i, i + concurrency).map(putOne));
  }
  return { uploaded, failedKeys };
}

/**
 * 分页列举前缀下全部对象
 * @returns {Promise<Array<{Key: string, LastModified: string}>>}
 */
export async function listRemoteObjects(cos, { bucket, region, prefix }) {
  const objects = [];
  let marker;
  const normalized = prefix.replace(/\\/g, '/');
  while (true) {
    const data = await promisify((cb) =>
      cos.getBucket({ Bucket: bucket, Region: region, Prefix: normalized, Marker: marker, MaxKeys: 1000 }, cb),
    );
    if (data.Contents) {
      for (const item of data.Contents) {
        objects.push({ Key: item.Key, LastModified: item.LastModified });
      }
    }
    const truncated = data.IsTruncated === true || data.IsTruncated === 'true';
    if (truncated && data.NextMarker) marker = data.NextMarker;
    else break;
  }
  return objects;
}

/**
 * 批量删除对象（Quiet:false，逐对象回执失败明细）
 * @returns {Promise<{deleted: number, failures: Array<{Key, Code}>}>}
 */
export async function deleteObjects(cos, { bucket, region, keys }, { batchSize = 1000 } = {}) {
  let deleted = 0;
  const failures = [];
  for (let i = 0; i < keys.length; i += batchSize) {
    const batch = keys.slice(i, i + batchSize);
    const data = await promisify((cb) =>
      cos.deleteMultipleObject(
        { Bucket: bucket, Region: region, Objects: batch.map((Key) => ({ Key })), Quiet: false },
        cb,
      ),
    );
    const errs = (data && data.Error) || [];
    deleted += batch.length - errs.length;
    for (const e of errs) failures.push({ Key: e.Key, Code: e.Code || e.Message || 'unknown' });
    if (keys.length > 20) {
      process.stdout.write(`\r删除进度: ${Math.round((deleted / keys.length) * 100)}% (${deleted}/${keys.length})`);
    }
  }
  if (keys.length > 20) process.stdout.write('\n');
  return { deleted, failures };
}
