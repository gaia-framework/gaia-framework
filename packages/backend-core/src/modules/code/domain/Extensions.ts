import { field, requireCode, type Config } from './Session.js';

export function approvedExtensions(config: Config, owner: string, hash: (s: string) => string) {
  const entries = config.extensions ?? [];
  requireCode(Array.isArray(entries) && entries.length <= 64, 'Invalid extensions', 503);
  const seen = new Set<string>();
  return entries.flatMap((entry) => {
    requireCode(
      entry && /^[a-zA-Z0-9_-]+$/.test(field(entry.id, 80)) && !seen.has(entry.id),
      'Invalid extension',
      503,
    );
    seen.add(entry.id);
    const grant = config.targets.find((g) => g.id === entry.targetId && g.users.includes(owner));
    if (!grant?.interactive || grant.local) return [];
    const { id, targetId } = entry;
    const image = field(entry.image, 512);
    requireCode(/^[a-z0-9][a-z0-9.:_/-]*@sha256:[a-f0-9]{64}$/.test(image), 'Use a pinned guest image', 503);
    const name = field(entry.name, 100),
      command = field(entry.command, 4000);
    requireCode(entry.sandbox === undefined || entry.sandbox === 'chromium', 'Invalid sandbox', 503);
    const profile = entry.sandbox ? [entry.sandbox] : [];
    const revision = hash(JSON.stringify([id, targetId, image, name, command, grant, ...profile]));
    return [{ id, targetId, name, command, image, revision, sandbox: entry.sandbox }];
  });
}
