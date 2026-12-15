import type { Knex } from 'knex';
import { z } from 'zod';

const link = z.object({ authorizingCredentialId: z.string().min(1), githubUserId: z.string().min(1) });
const identity = z.object({ reconnectRequired: z.boolean().optional() });

type Row = {
  userId: string;
  createdAt: Date | string | number;
  binding: unknown;
  identityId: string;
  credentialId: string;
  authorization: unknown;
};

function metadata(value: unknown) {
  if (typeof value !== 'string') return value ?? {};
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

// A local routing hint only. No token material is selected or decrypted.
// Legacy links without a uniquely bound user continue to rely on normal polling.
export async function listGitHubInstallationOwners(db: Knex, installationId: string) {
  const rows: Row[] = await db('oauth_tokens as link')
    .join('oauth_tokens as auth', 'auth.userId', 'link.userId')
    .where({
      'link.provider': 'github',
      'link.authType': 'app_installation',
      'link.providerAccountId': installationId,
      'link.isPrimary': true,
      'auth.provider': 'github',
      'auth.authType': 'app_oauth',
    })
    .select(
      'link.userId',
      'link.createdAt',
      'link.metadata as binding',
      'auth.id as credentialId',
      'auth.providerAccountId as identityId',
      'auth.metadata as authorization',
    )
    .limit(100);
  return rows.flatMap((row) => {
    const binding = link.safeParse(metadata(row.binding));
    const auth = identity.safeParse(metadata(row.authorization));
    const createdAt = new Date(row.createdAt);
    if (
      !binding.success ||
      !auth.success ||
      auth.data.reconnectRequired ||
      binding.data.authorizingCredentialId !== row.credentialId ||
      binding.data.githubUserId !== row.identityId ||
      !Number.isFinite(createdAt.getTime())
    )
      return [];
    return [{ userId: row.userId, identityId: row.identityId, createdAt }];
  });
}
