/** Immutable authority copied only from middleware-verified human access-token claims/context. */
export interface HumanAuthorizationSession {
  readonly userId: string;
  readonly sessionId: string;
  readonly authSessionVersion: number;
  readonly accessExpiresAt: number;
}

export interface HumanAuthorizationSessionLookup {
  requireActive(session: HumanAuthorizationSession): Promise<void>;
}

export class HumanAuthorizationSessionUnavailableError extends Error {
  constructor() {
    super('The human authorization session is no longer active');
    this.name = 'HumanAuthorizationSessionUnavailableError';
  }
}
