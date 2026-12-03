import type { Knex } from 'knex';
import { LastOwnerRequiredError, OwnerBootstrapError } from '../../../domain/errors/OwnerAuthorityErrors.js';
import { OWNER_BOOTSTRAP_ID } from '../../../domain/models/OwnerBootstrap.js';
import type { OwnerSignInCapabilities } from '../../../domain/models/OwnerBootstrap.js';

export async function lockOwnerBootstrap(trx: Knex.Transaction): Promise<any> {
  const query = trx('owner_bootstrap').where({ id: OWNER_BOOTSTRAP_ID });
  if (trx.client.config.client === 'pg') query.forUpdate();
  const row = await query.first();
  if (!row) throw new OwnerBootstrapError('Owner bootstrap state is missing. Run the current database migrations.');
  return row;
}

export async function hasActiveSignInCapableOwner(
  query: Knex | Knex.Transaction,
  capabilities: OwnerSignInCapabilities,
): Promise<boolean> {
  const passkeyEnabled = capabilities.passkey.enabled
    && (capabilities.passkey.allowedAaguids === null
      || capabilities.passkey.allowedAaguids.length > 0);
  if (!capabilities.email
    && !capabilities.msentra
    && !capabilities.apple
    && !capabilities.google
    && !passkeyEnabled) return false;

  const row = await query('users as users')
    .where({
      'users.role': 'owner',
      'users.status': 'active',
      'users.type': 'user',
    })
    .andWhere(signInQuery => {
      let hasCondition = false;
      const identityProviders = [
        ...(capabilities.msentra ? ['msentra'] : []),
        ...(capabilities.apple ? ['apple'] : []),
        ...(capabilities.google ? ['google'] : []),
      ];
      if (capabilities.email || identityProviders.length > 0) {
        signInQuery.whereExists(
          query('user_identities as identities')
            .select(query.raw('1'))
            .whereRaw('identities."userId" = users.id')
            .andWhere(identityQuery => {
              if (capabilities.email) {
                identityQuery.where(emailQuery => {
                  emailQuery
                    .where('identities.provider', 'email')
                    .whereNotNull('identities.passwordHash')
                    .whereNotNull('identities.verifiedAt');
                });
              }
              if (identityProviders.length > 0) {
                const method = capabilities.email ? 'orWhere' : 'where';
                identityQuery[method](federatedQuery => {
                  federatedQuery
                    .whereIn('identities.provider', identityProviders)
                    .whereNotNull('identities.verifiedAt');
                });
              }
            }),
        );
        hasCondition = true;
      }
      if (passkeyEnabled) {
        const passkeyQuery = query('user_authenticators as authenticators')
          .select(query.raw('1'))
          .whereRaw('authenticators."userId" = users.id')
          .where('authenticators.type', 'webauthn')
          .whereNull('authenticators.revokedAt')
          .whereNotNull('authenticators.credentialId')
          .whereNotNull('authenticators.publicKey');
        if (capabilities.passkey.allowedAaguids) {
          const placeholders = capabilities.passkey.allowedAaguids.map(() => '?').join(', ');
          passkeyQuery.whereRaw(
            `LOWER("authenticators"."aaguid") IN (${placeholders})`,
            [...capabilities.passkey.allowedAaguids],
          );
        }
        const method = hasCondition ? 'orWhereExists' : 'whereExists';
        signInQuery[method](passkeyQuery);
      }
    })
    .first('users.id');

  return Boolean(row);
}

export async function assertActiveSignInCapableOwner(
  query: Knex | Knex.Transaction,
  capabilities: OwnerSignInCapabilities,
): Promise<void> {
  if (!await hasActiveSignInCapableOwner(query, capabilities)) throw new LastOwnerRequiredError();
}

export async function isOwner(
  query: Knex | Knex.Transaction,
  userId: string,
): Promise<boolean> {
  const user = await query('users').where({ id: userId, role: 'owner' }).first('id');
  return Boolean(user);
}
