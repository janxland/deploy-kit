// client.js —— 以 STS 临时密钥构造 COS 客户端（cos-nodejs-sdk-v5）
// bucket/region 以 STS 返回值为权威；并发参数取 quick-upload 实测稳定值。
export async function createCosClient(sts) {
  const { default: COS } = await import('cos-nodejs-sdk-v5');
  return new COS({
    SecretId: sts.secretId,
    SecretKey: sts.secretKey,
    SecurityToken: sts.sessionToken,
    FileParallelLimit: 5,
    ChunkParallelLimit: 8,
    ChunkSize: 1024 * 1024 * 8,
  });
}
