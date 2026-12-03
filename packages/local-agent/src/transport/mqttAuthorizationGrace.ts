const EVENT_GRID_PROVISIONING_GRACE_MS = 90_000;

export function resolveAuthorizationGraceDeadline(
  provisionedAt?: string,
  now = Date.now(),
): number | undefined {
  if (!provisionedAt) return undefined;
  const issuedAt = Date.parse(provisionedAt);
  if (!Number.isFinite(issuedAt)) return undefined;
  const deadline = Math.min(issuedAt, now) + EVENT_GRID_PROVISIONING_GRACE_MS;
  return deadline > now ? deadline : undefined;
}
