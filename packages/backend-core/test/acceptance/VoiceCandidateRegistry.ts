import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { promisify } from 'node:util';

export interface PackageManifest {
  name: string;
  version: string;
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
}

/** A loopback registry for unpublished candidates, independent of workspace hoisting. */
export async function startVoiceCandidateRegistry(packageDirectory: string, publishedFallback = false, advertisedHost: '127.0.0.1' | 'host.docker.internal' = '127.0.0.1') {
  const packages = new Map<string, { manifest: PackageManifest; bytes: Buffer; integrity: string }>();
  const requests: string[] = [];
  const exec = promisify(execFile);

  for (const file of ['backend-core', 'runtime', 'protocol']) {
    const archive = join(packageDirectory, file + '.tgz');
    const { stdout } = await exec('tar', ['-xOf', archive, 'package/package.json'], { windowsHide: true });
    const manifest = JSON.parse(stdout) as PackageManifest;
    const bytes = await readFile(archive);
    const integrity = 'sha512-' + createHash('sha512').update(bytes).digest('base64');
    const relationships = { dependencies: manifest.dependencies, optionalDependencies: manifest.optionalDependencies };
    assert(!/workspace:|file:|portal:|link:/.test(JSON.stringify(relationships)), 'Packed references must be normal ranges');
    packages.set(manifest.name, { manifest, bytes, integrity });
  }

  let port = 0;
  const server = createServer((request, response) => {
    void (async () => {
      const route = decodeURIComponent(new URL(request.url!, 'http://localhost').pathname).slice(1);
      requests.push(route);
      const name = route.split('/-/')[0];
      const item = packages.get(name);

      if (!item) {
        if (publishedFallback && /^@gaia-framework\/[a-z0-9-]+(?:\/-\/[a-zA-Z0-9_.+-]+\.tgz)?$/.test(route)) {
          const upstream = await fetch('https://registry.npmjs.org/' + route.split('/').map(encodeURIComponent).join('/'), {
            signal: AbortSignal.timeout(30_000),
          });
          response.writeHead(upstream.status, { 'content-type': upstream.headers.get('content-type') ?? 'application/octet-stream' })
            .end(Buffer.from(await upstream.arrayBuffer()));
        } else {
          response.writeHead(404).end(JSON.stringify({ error: 'Unknown test package' }));
        }
        return;
      }

      if (route.includes('/-/')) {
        response.writeHead(200, { 'content-type': 'application/octet-stream' }).end(item.bytes);
        return;
      }

      const manifest = { ...item.manifest, dist: { integrity: item.integrity,
        tarball: `http://${advertisedHost}:${port}/${name}/-/${name.split('/')[1]}-${item.manifest.version}.tgz` } };
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ name,
        'dist-tags': { latest: manifest.version }, versions: { [manifest.version]: manifest } }));
    })().catch(() => response.writeHead(502).end(JSON.stringify({ error: 'Test registry request failed' })));
  });

  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert(address && typeof address !== 'string');
  port = address.port;

  return {
    packages,
    requests,
    port,
    close: () => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())),
  };
}
