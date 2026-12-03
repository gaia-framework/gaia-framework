import crypto from 'node:crypto';
import { chmod, mkdir, open, writeFile } from 'node:fs/promises';
import path from 'node:path';

async function main(): Promise<void> {
  const [command, outputFlag, outputDirectory] = process.argv.slice(2);
  if (command !== 'generate' || outputFlag !== '--output-dir' || !outputDirectory) {
    throw new Error('Usage: auth:keys generate --output-dir <path>');
  }
  const directory = path.resolve(outputDirectory);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const privatePem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const publicPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const publicJwk = publicKey.export({ format: 'jwk' });
  if (!publicJwk.crv || !publicJwk.kty || !publicJwk.x || !publicJwk.y) {
    throw new Error('Generated access-token public key is incomplete');
  }
  const thumbprintInput = JSON.stringify({
    crv: publicJwk.crv,
    kty: publicJwk.kty,
    x: publicJwk.x,
    y: publicJwk.y,
  });
  const thumbprint = crypto.createHash('sha256').update(thumbprintInput).digest('base64url');
  const kid = `gaia-${new Date().toISOString().slice(0, 10)}-${thumbprint.slice(0, 12)}`;
  const privatePath = path.join(directory, 'access-token-private.pem');
  const publicPath = path.join(directory, 'access-token-public.pem');
  const jwksPath = path.join(directory, 'access-token-jwks.json');
  const runtimeSecretsPath = path.join(directory, 'auth-runtime-secrets.json');
  const privateFile = await open(privatePath, 'wx', 0o600);
  try { await privateFile.writeFile(privatePem, 'utf8'); } finally { await privateFile.close(); }
  await writeFile(publicPath, publicPem, { encoding: 'utf8', flag: 'wx', mode: 0o644 });
  await writeFile(jwksPath, JSON.stringify({ keys: [{ ...publicJwk, kid, alg: 'ES256', use: 'sig' }] }, null, 2), { encoding: 'utf8', flag: 'wx', mode: 0o644 });
  await writeFile(runtimeSecretsPath, `${JSON.stringify({
    AUTH_ACCESS_TOKEN_ACTIVE_KID: kid,
    AUTH_ACCESS_TOKEN_PRIVATE_KEY_PEM_BASE64: Buffer.from(privatePem, 'utf8').toString('base64'),
    AUTH_ACCESS_TOKEN_PUBLIC_KEYS_JSON: JSON.stringify({
      [kid]: Buffer.from(publicPem, 'utf8').toString('base64'),
    }),
    AUTH_REFRESH_TOKEN_HMAC_KEY: crypto.randomBytes(48).toString('base64url'),
    AUTH_CSRF_HMAC_KEY: crypto.randomBytes(48).toString('base64url'),
  }, null, 2)}\n`, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
  if (process.platform !== 'win32') {
    await chmod(privatePath, 0o600);
    await chmod(runtimeSecretsPath, 0o600);
  }
  process.stdout.write(`Generated ES256 access-token key set ${kid} and protected runtime secret bundle in ${directory}\n`);
}

try {
  await main();
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : 'Key generation failed'}\n`);
  process.exitCode = 1;
}
