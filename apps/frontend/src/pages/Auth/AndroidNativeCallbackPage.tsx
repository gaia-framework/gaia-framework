import React, { useEffect, useMemo } from 'react';
import { isSelfHostedAndroidOrigin } from '../../config/androidSelfHostedCallback';
import { env } from '../../config/env';
import './AndroidNativeCallbackPage.css';

const PRODUCTION_ANDROID_PACKAGE = 'com.gaiaframework.gaia';
const DEVELOPMENT_ANDROID_PACKAGE = 'com.gaiaframework.gaia.debug';

function callbackHost(setting: string): string {
  const configured = setting.trim();

  if (!configured) {
    return '';
  }

  try {
    const withScheme = configured.includes('://') ? configured : `https://${configured}`;

    return new URL(withScheme).hostname;
  } catch {
    return '';
  }
}

interface AndroidCallbackCopy {
  heading: string;
  detail: string;
}

const CALLBACK_COPY: ReadonlyMap<string, AndroidCallbackCopy> = new Map([
  ['/oauth/native/android/callback', {
    heading: 'Continue in GAIA',
    detail: 'Return to the Android app to finish signing in.',
  }],
  ['/account-access/native/android/callback', {
    heading: 'Continue in GAIA',
    detail: 'Return to the Android app to finish updating Account Access.',
  }],
  ['/integrations/native/android/callback', {
    heading: 'Continue in GAIA',
    detail: 'Return to the Android app to finish connecting the integration.',
  }],
]);

interface AndroidCallbackHandoff {
  heading: string;
  detail: string;
  intentUrl: string;
}

interface AndroidIntentNavigator {
  replace(url: string): void;
}

export function createAndroidCallbackHandoff(
  rawUrl: string,
  productionHost = callbackHost(env.ANDROID_PRODUCTION_HOST),
  developmentHost = callbackHost(env.ANDROID_DEVELOPMENT_HOST),
): AndroidCallbackHandoff | null {
  let callback: URL;
  try {
    callback = new URL(rawUrl);
  } catch {
    return null;
  }

  const copy = CALLBACK_COPY.get(callback.pathname);
  if (
    callback.protocol !== 'https:'
    || callback.username !== ''
    || callback.password !== ''
    || callback.port !== ''
    || callback.hash !== ''
    || callback.search.length <= 1
    || !copy
  ) {
    return null;
  }

  let packageName = DEVELOPMENT_ANDROID_PACKAGE;
  if (callback.hostname === productionHost) {
    packageName = PRODUCTION_ANDROID_PACKAGE;
  } else if (callback.hostname !== developmentHost && isSelfHostedAndroidOrigin(callback.origin)) {
    packageName = 'com.gaiaframework.gaia.selfhosted';
  }
  const intentUrl = `intent://${callback.host}${callback.pathname}${callback.search}`
    + `#Intent;scheme=https;package=${packageName};end`;

  return { ...copy, intentUrl };
}

export function attemptAndroidCallbackHandoff(
  handoff: AndroidCallbackHandoff | null,
  navigator: AndroidIntentNavigator,
): boolean {
  if (!handoff) {
    return false;
  }

  try {
    navigator.replace(handoff.intentUrl);
    return true;
  } catch {
    return false;
  }
}

interface AndroidNativeCallbackPageProps {
  callbackUrl?: string;
  navigateToIntent?: (intentUrl: string) => void;
}

const AndroidNativeCallbackPage: React.FC<AndroidNativeCallbackPageProps> = ({
  callbackUrl,
  navigateToIntent,
}) => {
  const handoff = useMemo(
    () => createAndroidCallbackHandoff(callbackUrl ?? window.location.href),
    [callbackUrl],
  );

  useEffect(() => {
    const navigator = navigateToIntent
      ? { replace: navigateToIntent }
      : window.location;
    attemptAndroidCallbackHandoff(handoff, navigator);
  }, [handoff, navigateToIntent]);

  return (
    <main className="android-native-callback">
      <section className="android-native-callback__panel" aria-labelledby="android-callback-heading">
        <img
          className="android-native-callback__mark"
          src={`${import.meta.env.BASE_URL}gaia-mark.svg`}
          alt=""
        />
        <p className="android-native-callback__brand">GAIA</p>
        <h1 id="android-callback-heading">
          {handoff?.heading ?? 'Return link unavailable'}
        </h1>
        <p id="android-callback-detail" className="android-native-callback__detail">
          {handoff?.detail
            ?? 'This return link is incomplete. Restart the flow from the GAIA Android app.'}
        </p>
        {handoff && (
          <a
            className="android-native-callback__action"
            href={handoff.intentUrl}
            aria-describedby="android-callback-detail"
            referrerPolicy="no-referrer"
          >
            Open GAIA
          </a>
        )}
      </section>
    </main>
  );
};

export default AndroidNativeCallbackPage;
