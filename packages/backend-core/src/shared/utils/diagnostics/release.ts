import { findPackageJSON } from 'node:module';
import { readFileSync } from 'node:fs';

function backendVersion(): string | undefined {
  try {
    const manifest = findPackageJSON('./', import.meta.url);
    if (!manifest) return undefined;
    const { name, version } = JSON.parse(readFileSync(manifest, 'utf8'));
    return name === '@gaia-framework/backend-core' && typeof version === 'string' ? version : undefined;
  } catch {
    return undefined;
  }
}

const deployment = process.env.GAIA_VERSION ?? backendVersion();

// Never use arbitrary environment values (e.g. branch names or build IDs) as metric dimensions.
export function releaseLabel(version = deployment): string {
  return version && /^v?\d{1,5}\.\d{1,5}\.\d{1,5}(?:-(?:alpha|beta|rc)\.\d{1,6})?$/.test(version)
    ? version.replace(/^v/, '') : 'unknown';
}
