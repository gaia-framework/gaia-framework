import { ApiClientError, completePasskeyStepUpFlow, type AuthService } from '../services/AuthService';
import { isPasskeySupported, verifyWithPasskey } from '../lib/auth/passkeys';

type AdminMutationAction = 'admin_allowlist_write' | 'admin_user_deletion';

function canVerifyChallenge(error: unknown, action: AdminMutationAction): boolean {
  if (!(error instanceof ApiClientError) || error.code !== 'assurance_required') return false;
  const details = error.details;
  if (!details || typeof details !== 'object') return true;
  if ('action' in details && details.action !== action) return false;
  return !('reason' in details && details.reason === 'api_key_disallowed');
}

export async function runAdminMutationWithPasskey<T>(
  authService: AuthService,
  action: AdminMutationAction,
  operation: (verificationToken?: string) => Promise<T>,
  accessToken?: string,
): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (!canVerifyChallenge(error, action)) throw error;
    if (!isPasskeySupported()) {
      throw new Error('Passkey verification is required. Use a browser that supports passkeys, then try again.', { cause: error });
    }
    const completion = await completePasskeyStepUpFlow(authService, action, {
      accessToken,
      verifyWithPasskeyImpl: verifyWithPasskey,
    });
    return operation(completion.verificationToken);
  }
}
