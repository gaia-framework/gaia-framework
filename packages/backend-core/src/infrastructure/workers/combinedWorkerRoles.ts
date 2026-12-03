export const combinedWorkerRoles = [
  "runs",
  "scheduler",
  "user-events",
  "webhooks",
  "maintenance",
  "memory-indexing",
  "embedding-indexing",
  "conversation-recall-indexing",
  "code-review",
  "device-events",
  "device-liveness",
  "realtime-media",
] as const;

export type CombinedWorkerRole = typeof combinedWorkerRoles[number];

function isWorkerRole(value: string): value is CombinedWorkerRole {
  const allowed: readonly string[] = combinedWorkerRoles;
  return allowed.includes(value);
}

export function parseCombinedWorkerRoles(selection: string | undefined): readonly CombinedWorkerRole[] | undefined {
  if (selection === undefined) return undefined;

  const roles = selection.split(",").map(role => role.trim());
  if (!roles.every(isWorkerRole) || new Set(roles).size !== roles.length) {
    throw new Error(`Invalid GAIA_WORKER_ROLES. Choose distinct roles from ${combinedWorkerRoles.join(", ")}.`);
  }
  return roles;
}
