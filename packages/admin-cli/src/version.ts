import { readFileSync } from 'node:fs';

interface PackageManifest {
  version?: string;
}

export function getAdminCliVersion(): string {
  if (process.env.GAIA_CLI_BUNDLED_VERSION) {
    return process.env.GAIA_CLI_BUNDLED_VERSION;
  }
  const manifest = JSON.parse(
    readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
  ) as PackageManifest;
  return manifest.version ?? '0.0.0';
}
