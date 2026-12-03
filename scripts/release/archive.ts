import assert from 'node:assert/strict';

export interface PackageManifest {
  name: string;
  description?: string;
  private?: boolean;
  license: string;
  repository: { url: string; directory: string };
  homepage: string;
  bugs: { url: string };
  main?: string;
  module?: string;
  types?: string;
  bin?: string | Record<string, string>;
  exports?: unknown;
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
}

function targets(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (!value || typeof value !== 'object') return [];

  return Object.values(value).flatMap(targets);
}

export function assertEntryPoints(manifest: Pick<PackageManifest, 'name' | 'main' | 'module' | 'types' | 'bin' | 'exports'>, files: Set<string>): void {
  const entries = [manifest.main, manifest.module, manifest.types,
    ...targets(manifest.bin), ...targets(manifest.exports)].filter((value): value is string => !!value);
  assert(entries.length > 0, `${manifest.name}: no entrypoints`);

  for (const entry of entries) {
    assert(files.has(entry.replace(/^\.\//, '')), `${manifest.name}: missing ${entry}`);
  }
}

export function assertDependencyRanges(manifest: PackageManifest): void {
  for (const section of [manifest.dependencies, manifest.optionalDependencies, manifest.peerDependencies]) {
    for (const [name, range] of Object.entries(section ?? {})) {
      assert(!/^(?:workspace:|file:|link:|portal:|git|https?:)/.test(range), `${manifest.name}: ${name} has non-registry range ${range}`);
    }
  }
}
