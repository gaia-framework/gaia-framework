import { requireCode } from './Session.js';

import { ASSURANCE_LEVELS as levels } from '../../../core/domain/models/Assurance.js';

export type AccessPolicy = {
  deploymentId: string;
  roles: string[];
  clients?: string[];
  minimumAssurance?: (typeof levels)[number];
  accessSeconds?: number;
  pairingSeconds?: number;
  maxApprovalAgeSeconds?: number;
};

function seconds(value: number | undefined, fallback: number, min: number, max: number) {
  const n = value === undefined ? fallback : value;
  requireCode(Number.isSafeInteger(n) && n >= min && n <= max, 'Invalid Code access policy', 503);
  return n;
}

export function accessPolicy(input: AccessPolicy | undefined, production: boolean) {
  requireCode(input !== undefined || !production, 'Production Code requires an explicit access policy', 503);
  const p = input === undefined ? { deploymentId: 'local-preview', roles: [] } : input;
  requireCode(
    p &&
      typeof p.deploymentId === 'string' &&
      /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(p.deploymentId) &&
      Array.isArray(p.roles) &&
      (!input || p.roles.length > 0) &&
      p.roles.every((r) => typeof r === 'string' && r.trim() !== '' && r === r.trim()) &&
      (p.clients === undefined ||
        (Array.isArray(p.clients) &&
          p.clients.length > 0 &&
          p.clients.every(
            (client) => typeof client === 'string' && /^[a-zA-Z0-9._-]{1,128}$/.test(client),
          ))) &&
      (p.minimumAssurance === undefined || levels.includes(p.minimumAssurance)),
    'Invalid Code access policy',
    503,
  );
  return {
    deploymentId: p.deploymentId,
    roles: p.roles,
    clients: p.clients ?? [],
    minimumAssurance: p.minimumAssurance ?? 'baseline',
    accessSeconds: seconds(p.accessSeconds, 3600, 60, 3600),
    pairingSeconds: seconds(p.pairingSeconds, 120, 15, 120),
    maxApprovalAgeSeconds: seconds(p.maxApprovalAgeSeconds, production ? 900 : 0, production ? 60 : 0, 86400),
  };
}

export type EffectiveAccessPolicy = ReturnType<typeof accessPolicy>;

export function checkPrincipal(
  policy: EffectiveAccessPolicy,
  role: string | undefined,
  assurance?: string,
  client?: string,
) {
  requireCode(
    !policy.roles.length || (!!role && policy.roles.includes(role)),
    'Role cannot access Code',
    403,
  );
  requireCode(
    !policy.clients.length || (!!client && policy.clients.includes(client)),
    'Sign-in client cannot access Code',
    403,
  );
  const level = levels.findIndex((x) => x === (assurance ?? 'baseline'));
  requireCode(
    level >= levels.indexOf(policy.minimumAssurance),
    'Sign in again with stronger authentication',
    403,
  );
}

export function checkRecentLogin(
  policy: EffectiveAccessPolicy,
  authenticatedAt: Date | undefined,
  now = Date.now(),
) {
  if (!policy.maxApprovalAgeSeconds) return;
  const age = now - (authenticatedAt?.getTime() ?? NaN);
  requireCode(
    age >= -30000 && age < policy.maxApprovalAgeSeconds * 1000,
    'Sign in again before approving this action',
    403,
  );
}
