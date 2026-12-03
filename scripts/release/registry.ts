interface RegistryPackage {
  versions: Record<string, { dist: { integrity?: string } }>;
  'dist-tags': Record<string, string>;
}

export interface ReleasePackage { name: string; version: string; filename: string; integrity: string }
export const versionPattern = (channel: string) => channel === 'rc' ? /^\d+\.\d+\.\d+-rc\.\d+$/ : /^\d+\.\d+\.\d+$/;

// Both versions have already been validated for the same channel.
export function compareChannelVersions(left: string, right: string) {
  const parts = (version: string) => version.split(/\.|-rc\./).map(BigInt);
  const a = parts(left);
  const b = parts(right);
  const difference = a.findIndex((part, index) => part !== b[index]);
  if (difference < 0) return 0;
  return a[difference] > b[difference] ? 1 : -1;
}

// Call while holding the workflow's publication lock. npm sets the specified
// tag as part of the publish, including when an older build arrives late.
export function publicationTag(pkg: ReleasePackage, channel: string, metadata: RegistryPackage): string | undefined {
  const existing = metadata.versions[pkg.version];
  if (existing) {
    if (existing.dist.integrity !== pkg.integrity) throw new Error('Published version contains different bytes: ' + pkg.name);
    return undefined;
  }
  const current = metadata['dist-tags'][channel];
  if (!current) return channel;
  if (!versionPattern(channel).test(current)) throw new Error('Unexpected ' + channel + ' tag for ' + pkg.name + ': ' + current);
  const order = compareChannelVersions(pkg.version, current);
  if (order === 0) throw new Error('Registry tag points to a missing version of ' + pkg.name);
  return order > 0 ? channel : 'version-' + pkg.version;
}
