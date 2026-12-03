import IORedis from 'ioredis';

export function createRedisClient(
  redisUrl: string,
  redisPassword?: string,
  redisMode: string = 'standalone',
  redisServername?: string
) {
  const url = new URL(redisUrl);
  const tls = url.protocol === 'rediss:' ? {} : undefined;

  if (redisMode === 'cluster') {
    const host = url.hostname;
    const port = Number(url.port) || 6379;
    return new IORedis.Cluster(
      [{ host, port }],
      {
        // Needed dnsLookup and tls.servername to resolve issues in OSSClustered
        // Azure Managed Redis. Will make this configurable in case other Redis providers require different settings.
        dnsLookup: (address, cb) => cb(null, address),
        redisOptions: {
          ...(redisPassword ? { password: redisPassword } : {}),
          tls: ((tls && redisServername) ? { servername: redisServername } : tls),
          maxRetriesPerRequest: null,
        },
      }
    );
  } else if (redisMode === 'standalone') {
    return new IORedis.Redis(redisUrl, {
      ...(redisPassword ? { password: redisPassword } : {}),
      tls,
      maxRetriesPerRequest: null,
    });
  } else {
    throw new Error(`Unsupported Redis mode: ${redisMode}`);
  }
}