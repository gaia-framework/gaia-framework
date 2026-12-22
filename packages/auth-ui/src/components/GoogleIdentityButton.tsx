import React, { useEffect, useRef, useState } from 'react';
import './GoogleIdentityButton.css';

export interface GoogleIdentityChallenge {
  challengeToken: string;
  nonce: string;
  expiresAt: string;
}

export interface GoogleIdentityButtonProps {
  clientId: string;
  challengeScope?: string;
  createChallenge: () => Promise<GoogleIdentityChallenge>;
  complete: (credential: string, challenge: GoogleIdentityChallenge) => Promise<void>;
  disabled?: boolean;
  focusOnLoad?: boolean;
  theme?: 'light' | 'dark';
  preloadBothThemes?: boolean;
  appearance?: 'standard' | 'admin';
  uxMode?: 'popup' | 'redirect';
  loginUri?: string;
  stateCookieDomain?: string;
  onClick?: () => void;
  onError?: (error: unknown) => void;
}

type GoogleCredentialResponse = { credential?: string };
type GoogleIdentityApi = {
  initialize(options: {
    client_id: string;
    nonce: string;
    callback?: (response: GoogleCredentialResponse) => void;
    auto_select: false;
    cancel_on_tap_outside: true;
    ux_mode?: 'popup' | 'redirect';
    login_uri?: string;
    state_cookie_domain?: string;
  }): void;
  renderButton(element: HTMLElement, options: Record<string, unknown>): void;
};

declare global {
  interface Window {
    google?: { accounts?: { id?: GoogleIdentityApi } };
    __gaiaGoogleIdentityRuntime__?: GoogleIdentityRuntime;
  }
}

let gisScriptPromise: Promise<void> | undefined;
interface ChallengeCacheEntry {
  promise: Promise<GoogleIdentityChallenge>;
  releaseTimer?: ReturnType<typeof setTimeout>;
}

const challengeEntries = new Map<string, ChallengeCacheEntry>();
interface GoogleIdentityRuntime {
  activeInitializationKey?: string;
  credentialHandlers: Map<string, (response: GoogleCredentialResponse) => void>;
}

const getGoogleIdentityRuntime = (): GoogleIdentityRuntime => {
  window.__gaiaGoogleIdentityRuntime__ ??= { credentialHandlers: new Map() };
  return window.__gaiaGoogleIdentityRuntime__;
};

const CHALLENGE_RENEWAL_MARGIN_MS = 30_000;
const MINIMUM_CHALLENGE_RENEWAL_DELAY_MS = 1_000;
const MAXIMUM_TIMER_DELAY_MS = 2_147_483_647;

const getChallenge = (
  cacheKey: string,
  createChallenge: () => Promise<GoogleIdentityChallenge>,
): Promise<GoogleIdentityChallenge> => {
  const cached = challengeEntries.get(cacheKey);
  if (cached) {
    if (cached.releaseTimer) clearTimeout(cached.releaseTimer);
    cached.releaseTimer = undefined;
    return cached.promise;
  }
  const promise = createChallenge().catch(error => {
    if (challengeEntries.get(cacheKey)?.promise === promise) challengeEntries.delete(cacheKey);
    throw error;
  });
  challengeEntries.set(cacheKey, { promise });
  return promise;
};

const invalidateChallenge = (
  cacheKey: string,
  promise: Promise<GoogleIdentityChallenge>,
): void => {
  const entry = challengeEntries.get(cacheKey);
  if (entry?.promise !== promise) return;
  if (entry.releaseTimer) clearTimeout(entry.releaseTimer);
  challengeEntries.delete(cacheKey);
};

const releaseChallenge = (
  cacheKey: string,
  promise: Promise<GoogleIdentityChallenge>,
): void => {
  const entry = challengeEntries.get(cacheKey);
  if (entry?.promise !== promise) return;
  if (entry.releaseTimer) clearTimeout(entry.releaseTimer);
  entry.releaseTimer = setTimeout(() => {
    if (challengeEntries.get(cacheKey) === entry) challengeEntries.delete(cacheKey);
  }, 0);
};

const loadGoogleIdentityServices = (): Promise<void> => {
  if (window.google?.accounts?.id) return Promise.resolve();
  if (gisScriptPromise) return gisScriptPromise;
  gisScriptPromise = new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>('script[data-gaia-google-identity]');
    if (existing) {
      existing.addEventListener('load', () => resolve(), { once: true });
      existing.addEventListener('error', () => reject(new Error('Google Identity Services failed to load.')), { once: true });
      return;
    }
    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.defer = true;
    script.dataset.gaiaGoogleIdentity = 'true';
    script.onload = () => resolve();
    script.onerror = () => reject(new Error('Google Identity Services failed to load.'));
    document.head.appendChild(script);
  }).catch(error => {
    gisScriptPromise = undefined;
    throw error;
  });
  return gisScriptPromise;
};

interface CompleteGoogleCredentialInput {
  response: GoogleCredentialResponse;
  challenge: GoogleIdentityChallenge;
  challengeCacheKey: string;
  challengePromise: Promise<GoogleIdentityChallenge>;
  initializationKey: string;
  complete: (credential: string, challenge: GoogleIdentityChallenge) => Promise<void>;
  onError?: (error: unknown) => void;
  isCancelled: () => boolean;
  setBusy: React.Dispatch<React.SetStateAction<boolean>>;
  retry: () => void;
}

const completeGoogleCredential = async (input: CompleteGoogleCredentialInput): Promise<void> => {
  const identityRuntime = getGoogleIdentityRuntime();
  if (!input.response.credential) {
    input.onError?.(new Error('Google did not return a credential.'));
    invalidateChallenge(input.challengeCacheKey, input.challengePromise);
    identityRuntime.credentialHandlers.delete(input.initializationKey);
    input.retry();
    return;
  }

  input.setBusy(true);
  try {
    await input.complete(input.response.credential, input.challenge);
    invalidateChallenge(input.challengeCacheKey, input.challengePromise);
  } catch (error) {
    input.onError?.(error);
    invalidateChallenge(input.challengeCacheKey, input.challengePromise);
    if (!input.isCancelled()) input.retry();
  } finally {
    identityRuntime.credentialHandlers.delete(input.initializationKey);
    if (!input.isCancelled()) input.setBusy(false);
  }
};

export const GoogleIdentityButton: React.FC<GoogleIdentityButtonProps> = ({
  clientId,
  challengeScope = 'default',
  createChallenge,
  complete,
  disabled = false,
  focusOnLoad = false,
  theme = 'light',
  preloadBothThemes = false,
  appearance = 'standard',
  uxMode = 'popup',
  loginUri,
  stateCookieDomain,
  onClick,
  onError,
}) => {
  const buttonRef = useRef<HTMLDivElement>(null);
  const completeRef = useRef(complete);
  const onErrorRef = useRef(onError);
  const onClickRef = useRef(onClick);
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);

  // GIS fixes the theme at render time. A page with a theme switch can share
  // one challenge and callback across both buttons without replacing either.
  const renderTheme = preloadBothThemes ? 'both' : theme;

  completeRef.current = complete;
  onErrorRef.current = onError;
  onClickRef.current = onClick;

  useEffect(() => {
    let cancelled = false;
    let renewalTimer: ReturnType<typeof setTimeout> | undefined;
    let resizeObserver: ResizeObserver | undefined;
    let activeChallenge: {
      cacheKey: string;
      promise: Promise<GoogleIdentityChallenge>;
    } | undefined;
    if (disabled || !clientId || !buttonRef.current) return;

    const render = async () => {
      try {
        setBusy(true);
        const challengeCacheKey = `${clientId}:${challengeScope}`;
        const challengePromise = getChallenge(challengeCacheKey, createChallenge);
        activeChallenge = { cacheKey: challengeCacheKey, promise: challengePromise };
        const [challenge] = await Promise.all([
          challengePromise,
          loadGoogleIdentityServices(),
        ]);
        const host = buttonRef.current;
        if (cancelled || !host) return;
        const identityApi = window.google?.accounts?.id;
        if (!identityApi) throw new Error('Google Identity Services is unavailable.');
        if (uxMode === 'redirect' && !loginUri) throw new Error('Google redirect sign-in is unavailable.');
        const identityRuntime = getGoogleIdentityRuntime();
        const initializationKey = `${clientId}:${challenge.nonce}:${uxMode}:${loginUri ?? ''}`;
        identityRuntime.credentialHandlers.set(initializationKey, response => {
          void completeGoogleCredential({
            response,
            challenge,
            challengeCacheKey,
            challengePromise,
            initializationKey,
            complete: completeRef.current,
            onError: onErrorRef.current,
            isCancelled: () => cancelled,
            setBusy,
            retry: () => setAttempt(value => value + 1),
          });
        });
        if (identityRuntime.activeInitializationKey !== initializationKey) {
          const initializeOptions: Parameters<GoogleIdentityApi['initialize']>[0] = {
            client_id: clientId,
            nonce: challenge.nonce,
            auto_select: false,
            cancel_on_tap_outside: true,
            ...(uxMode === 'redirect'
              ? {
                  ux_mode: 'redirect' as const,
                  login_uri: loginUri,
                  state_cookie_domain: stateCookieDomain,
                }
              : {
                  ux_mode: 'popup' as const,
                  callback: (response: GoogleCredentialResponse) => identityRuntime.credentialHandlers.get(initializationKey)?.(response),
                }),
          };
          identityApi.initialize(initializeOptions);
          identityRuntime.activeInitializationKey = initializationKey;
        }

        const targets = renderTheme === 'both'
          ? Array.from(host.querySelectorAll<HTMLElement>('[data-button-theme]'))
          : [host];

        const focusControl = () => {
          const active = targets.find(target => !target.hidden);
          const control = active?.querySelector<HTMLElement>('iframe, button, [role="button"][tabindex]');
          (control ?? host).focus({ preventScroll: true });
        };

        let renderedWidth = 0;
        const renderButton = () => {
          if (cancelled) return;
          const width = Math.min(400, Math.max(240, Math.floor(host.getBoundingClientRect().width)));
          if (width === renderedWidth) return;
          const hadFocus = host.contains(host.ownerDocument.activeElement);
          renderedWidth = width;
          const options = {
            type: 'standard',
            size: 'large',
            text: 'continue_with',
            shape: 'rectangular',
            logo_alignment: 'left',
            width,
            ...(uxMode === 'redirect' ? {
              state: `${challenge.challengeToken}.${challenge.nonce}`,
              click_listener: () => onClickRef.current?.(),
            } : {}),
          };

          for (const target of targets) {
            const variant = target.dataset.buttonTheme ?? renderTheme;
            target.replaceChildren();
            identityApi.renderButton(target, {
              ...options,
              theme: variant === 'dark' ? 'filled_black' : 'outline',
            });
          }

          if (hadFocus) focusControl();
        };
        renderButton();
        if (typeof ResizeObserver !== 'undefined') {
          // GIS fixes its iframe width at render time; resizing must not restart auth.
          resizeObserver = new ResizeObserver(renderButton);
          resizeObserver.observe(host);
        }
        const expiresAt = Date.parse(challenge.expiresAt);
        if (Number.isFinite(expiresAt)) {
          const renewalDelay = Math.min(
            MAXIMUM_TIMER_DELAY_MS,
            Math.max(
              MINIMUM_CHALLENGE_RENEWAL_DELAY_MS,
              expiresAt - Date.now() - CHALLENGE_RENEWAL_MARGIN_MS,
            ),
          );
          renewalTimer = setTimeout(() => {
            invalidateChallenge(challengeCacheKey, challengePromise);
            identityRuntime.credentialHandlers.delete(initializationKey);
            setAttempt(value => value + 1);
          }, renewalDelay);
        }
        if (focusOnLoad) {
          host.scrollIntoView({ block: 'center', behavior: 'smooth' });
          focusControl();
        }
      } catch (error) {
        if (!cancelled) onErrorRef.current?.(error);
      } finally {
        if (!cancelled) setBusy(false);
      }
    };
    void render();
    return () => {
      cancelled = true;
      resizeObserver?.disconnect();
      if (renewalTimer) clearTimeout(renewalTimer);
      if (activeChallenge) releaseChallenge(activeChallenge.cacheKey, activeChallenge.promise);
    };
  }, [attempt, challengeScope, clientId, createChallenge, disabled, focusOnLoad, loginUri, stateCookieDomain, renderTheme, uxMode]);

  return (
    <div
      className={`gaia-google-identity-button gaia-google-identity-button--${appearance}`}
      data-theme={theme}
      aria-busy={busy}
    >
      <div
        ref={buttonRef}
        key={preloadBothThemes ? 'dual' : 'single'}
        className="gaia-google-identity-button__host"
        tabIndex={-1}
      >
        {preloadBothThemes && (
          <>
            <div data-button-theme="light" hidden={theme !== 'light'} />
            <div data-button-theme="dark" hidden={theme !== 'dark'} />
          </>
        )}
      </div>
    </div>
  );
};
