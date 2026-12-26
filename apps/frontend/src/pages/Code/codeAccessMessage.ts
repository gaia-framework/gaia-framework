import type { CodeSignInReason } from '@gaia-framework/code-preview-client';

// Use local text even when a reverse proxy returns an unexpected error body.
export function signInHint(reason?: CodeSignInReason) {
  switch (reason) {
    case 'stronger_authentication':
      return 'Sign in again with a second factor or a passkey to use GAIA Code.';
    case 'phishing_resistant':
      return 'This workspace requires phishing-resistant sign-in. Sign in again with an approved passkey.';
    case 'recent_login':
      return 'This action requires a recent sign-in. Sign in again, then retry the action.';
  }
}

export function codeAccessMessage(status: number, reason?: CodeSignInReason) {
  if (status === 404)
    return 'GAIA Code is unavailable on this server. Check the API address and server configuration.';
  if (status === 401) return 'Your session has ended. Sign in again to use GAIA Code.';
  return signInHint(reason) ?? 'This account or sign-in method does not have access to GAIA Code.';
}

export function actionHint(error: unknown) {
  return signInHint((error as { signInReason?: CodeSignInReason } | null)?.signInReason);
}
