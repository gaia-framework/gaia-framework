/** A failed SDK-authenticated read requires sign-in; permission failures do not. */
export const isAuthenticationRequired = (error: unknown): boolean =>
  typeof error === 'object' && error !== null && 'status' in error && error.status === 401;

export const SUBAGENT_AUTHENTICATION_RETRY_EVENT = 'gaia:subagent-authentication-retry';
