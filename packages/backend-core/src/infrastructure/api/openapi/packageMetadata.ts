import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export function findBackendPackageRoot(): string {
  let directory = dirname(fileURLToPath(import.meta.url));
  for (let level = 0; level < 7; level++) {
    try {
      const manifest = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8')) as { name?: string };
      if (manifest.name === '@gaia-framework/backend-core') return directory;
    } catch {
      // Source and compiled entrypoints have different depths; only package metadata is inspected.
    }
    directory = dirname(directory);
  }
  throw new Error('Cannot locate the backend-core package metadata');
}

export function readBackendPackageVersion(): string {
  const manifest = JSON.parse(readFileSync(join(findBackendPackageRoot(), 'package.json'), 'utf8')) as {
    version?: string;
  };
  if (!manifest.version) throw new Error('Backend-core package metadata must declare a version');
  return manifest.version;
}
