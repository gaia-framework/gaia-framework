import {
	ApiClientError,
	type AuthClient,
	type CompletePasskeyStepUpResponse,
	type PasskeyStepUpAction,
} from '@gaia-framework/core-sdk';
import { verifyWithPasskey } from './passkeys';

export type { AssuranceChallengeDetails, PasskeyStepUpAction } from '@gaia-framework/core-sdk';

export interface MicrosoftAuthenticationPresentation {
  code: string;
  message: string;
}

export const resolveMicrosoftAuthority = (
  backendAuthority?: string,
  configuredAuthority?: string,
): string => {
  const authority = normalizeMicrosoftAuthority(backendAuthority || configuredAuthority);
  if (!authority) throw new Error('Microsoft sign-in authority is unavailable.');

  const fallbackAuthority = normalizeMicrosoftAuthority(configuredAuthority);
  if (backendAuthority && fallbackAuthority && authority !== fallbackAuthority) {
    throw new Error('Microsoft sign-in configuration conflicts with the backend tenant policy.');
  }
  return authority;
};

export const presentMicrosoftAuthenticationError = (
  error: unknown,
): MicrosoftAuthenticationPresentation => {
  const record = error && typeof error === 'object' ? error as Record<string, unknown> : {};
  const errorCode = typeof record.errorCode === 'string' ? record.errorCode.toLowerCase() : '';
  const subError = typeof record.subError === 'string' ? record.subError.toLowerCase() : '';
  const internalMessage = error instanceof Error ? error.message : '';
  if (['user_cancelled', 'user_canceled', 'authentication_canceled'].includes(errorCode)) {
    return { code: 'authentication_canceled', message: 'Microsoft sign-in was canceled.' };
  }
  if (errorCode === 'consent_required' || subError === 'consent_required'
    || internalMessage.includes('AADSTS65001') || /admin approval/i.test(internalMessage)) {
    return {
      code: 'msentra_admin_consent_required',
      message: 'Your Microsoft organization requires an administrator to approve GAIA before this account can be used.',
    };
  }
  return {
    code: 'msentra_invalid_credential',
    message: 'Microsoft could not complete authentication. Try again or contact your GAIA administrator.',
  };
};

const normalizeMicrosoftAuthority = (value?: string): string => {
  if (!value) return '';
  const parsed = new URL(value);
  if (parsed.protocol !== 'https:' || parsed.hostname !== 'login.microsoftonline.com') {
    throw new Error('Microsoft sign-in authority must use login.microsoftonline.com.');
  }
  const segments = parsed.pathname.split('/').filter(Boolean);
  if (segments.length !== 1 || parsed.search || parsed.hash) {
    throw new Error('Microsoft sign-in authority is invalid.');
  }
  return `${parsed.origin}/${segments[0].toLowerCase()}`;
};

export const persistPostLoginRedirect = (storageKey: string, redirect: string | null | undefined) => {
  if (redirect) {
    sessionStorage.setItem(storageKey, redirect);
    return;
  }

  sessionStorage.removeItem(storageKey);
};

export const getPostLoginRedirect = (storageKey: string, search: string) => {
  return new URLSearchParams(search).get('redirect') ?? sessionStorage.getItem(storageKey);
};

export const consumePostLoginRedirect = (storageKey: string, search: string) => {
  const redirect = getPostLoginRedirect(storageKey, search);

  if (redirect) {
    sessionStorage.removeItem(storageKey);
  }

  return redirect;
};

export const getCurrentRoute = () => {
  return `${window.location.pathname}${window.location.search}${window.location.hash}`;
};

export const persistCurrentRouteAsPostLoginRedirect = (storageKey: string) => {
  const currentRoute = getCurrentRoute();
  sessionStorage.setItem(storageKey, currentRoute);
  return currentRoute;
};

export const getPasskeyLoginErrorMessage = (error: unknown) => {
  if (error instanceof ApiClientError) {
    if (error.code === 'account_pending_deletion') {
      return error.message;
    }

    if (error.message === 'Passkey sign-in failed') {
      return 'Passkey sign-in failed. No matching passkey was accepted for this account. Try another sign-in method or use a different passkey.';
    }

    return error.message;
  }

  if (error instanceof Error) {
    if (error.name === 'NotAllowedError') {
      return 'Passkey sign-in was canceled or no matching passkey was available.';
    }

    if (error.name === 'InvalidStateError') {
      return 'This passkey cannot be used for this sign-in request. Try a different passkey or another sign-in method.';
    }

    if (error.name === 'SecurityError') {
      return 'Passkey sign-in is unavailable in this browser context. Refresh the page and try again.';
    }

    return error.message;
  }

  return 'Passkey sign-in failed. Try another sign-in method.';
};

export const completePasskeyStepUpFlow = async (
  authService: Pick<AuthClient, 'startPasskeyStepUp' | 'completePasskeyStepUp'>,
  action: PasskeyStepUpAction,
  options: {
    accessToken?: string;
    verifyWithPasskeyImpl?: typeof verifyWithPasskey;
  } = {},
): Promise<CompletePasskeyStepUpResponse> => {
  const start = await authService.startPasskeyStepUp(action, options.accessToken);
  const responsePayload = await (options.verifyWithPasskeyImpl ?? verifyWithPasskey)(start.options);

  return authService.completePasskeyStepUp(
    action,
    start.challengeToken,
    responsePayload as unknown as Record<string, unknown>,
    options.accessToken,
  );
};
