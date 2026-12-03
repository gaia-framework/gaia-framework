const LEGACY_SESSION_VERSION = 0;

export function resolveAuthSessionVersion(value: unknown): number | null {
  if (value === undefined) return LEGACY_SESSION_VERSION;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) return null;
  return value;
}

export function hasCurrentAuthSessionVersion(
  tokenVersion: unknown,
  currentVersion: number | undefined,
): boolean {
  const resolvedTokenVersion = resolveAuthSessionVersion(tokenVersion);
  const resolvedCurrentVersion = currentVersion ?? LEGACY_SESSION_VERSION;
  return resolvedTokenVersion !== null && resolvedTokenVersion === resolvedCurrentVersion;
}
