import { AppError, type ErrorOptions } from '../../../../shared/types/errorTypes.js';

export type IdentityLinkConflictKind = 'identity' | 'email';

export class IdentityLinkConflictError extends AppError {
  constructor(provider: string, conflictKind: IdentityLinkConflictKind, options?: ErrorOptions) {
    super(409, `${provider} ${conflictKind} is already linked to another user`, {
      code: 'identity_link_conflict',
      cause: options?.cause,
    });
    this.name = 'IdentityLinkConflictError';
  }
}
