import { posix } from 'node:path';

const ROOT = '/var/lib/gaia-machine-provider-qualification';

/** CLI selects one qualification identity; it never supplies a configuration path. */
export function nativeProviderFixtureInput(args: readonly string[]): { attempt: string; directory: string } {
  const attempt = args[0];
  if (args.length !== 1 || !attempt || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(attempt)) {
    throw new Error('Expected one qualification UUID, not a filesystem path');
  }
  const directory = posix.resolve(ROOT, attempt, 'input');
  if (!directory.startsWith(`${ROOT}/`) || posix.dirname(posix.dirname(directory)) !== ROOT) {
    throw new Error('Qualification input is outside its fixed root');
  }

  return { attempt, directory };
}
