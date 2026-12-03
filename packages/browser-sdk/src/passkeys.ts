import { startAuthentication, startRegistration } from '@simplewebauthn/browser';

export const isPasskeySupported = () => typeof window !== 'undefined' && typeof window.PublicKeyCredential !== 'undefined';

export const createPasskey = async (options: Record<string, unknown>) => {
  return startRegistration({ optionsJSON: options as never });
};

export const verifyWithPasskey = async (options: Record<string, unknown>) => {
  return startAuthentication({ optionsJSON: options as never });
};