import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { isValidNativeAccountAccessReturn } from '../AccountAccess/nativeAccountAccessReturn';
import { env } from '../../config/env';
import AndroidNativeCallbackPage, {
  attemptAndroidCallbackHandoff,
  createAndroidCallbackHandoff,
} from './AndroidNativeCallbackPage';

const PRODUCTION_CALLBACK = 'https://app.example.test/oauth/native/android/callback?code=one-time&state=expected';

function withAndroidProductionHost(value: string, assert: () => void): void {
  const previous = env.ANDROID_PRODUCTION_HOST;
  Object.assign(env, { ANDROID_PRODUCTION_HOST: value });
  try {
    assert();
  } finally {
    Object.assign(env, { ANDROID_PRODUCTION_HOST: previous });
  }
}

describe('AndroidNativeCallbackPage', () => {
  it('targets the production package without changing the HTTPS callback payload', () => {
    const handoff = createAndroidCallbackHandoff(
      'https://app.example.test/oauth/native/android/callback?code=one-time&state=expected',
      'app.example.test',
    );

    expect(handoff?.intentUrl).toBe(
      'intent://app.example.test/oauth/native/android/callback?code=one-time&state=expected'
      + '#Intent;scheme=https;package=com.gaiaframework.gaia;end',
    );
  });

  it.each(['oauth', 'account-access', 'integrations'])('opens the self-hosted package for %s returns', area => {
    const handoff = createAndroidCallbackHandoff(
      `https://connect.gaiaframework.com/${area}/native/android/callback?state=expected`,
      'chat.gaiaframework.com',
    );

    expect(handoff?.intentUrl).toContain('#Intent;scheme=https;package=com.gaiaframework.gaia.selfhosted;end');
  });

  it('uses the same exact callback list for hosted account access and Android handoff', () => {
    const previous = env.ANDROID_SELF_HOSTED_REDIRECT_URIS;
    const origins = ['https://one.example.test', 'https://two.example.test'];
    const callbacks = origins.map(origin => origin + '/oauth/native/android/callback');
    const returnPath = '/account-access/native/android/callback?native_mode=self_hosted&client_state=' + 'a'.repeat(43);
    Object.assign(env, { ANDROID_SELF_HOSTED_REDIRECT_URIS: callbacks.join(', ') });
    try {
      for (const area of ['oauth', 'account-access', 'integrations']) {
        const releaseReturn = origins[0] + '/' + area + '/native/android/callback?state=expected';
        expect(createAndroidCallbackHandoff(releaseReturn, 'release.example.test', 'one.example.test')?.intentUrl)
          .toContain('package=com.gaiaframework.gaia.debug;end');
        expect(createAndroidCallbackHandoff(releaseReturn, 'one.example.test')?.intentUrl)
          .toContain('package=com.gaiaframework.gaia;end');
      }

      for (const origin of origins) {
        const target = origin + returnPath;
        expect(isValidNativeAccountAccessReturn(target, 'https://web.example.test')).toBe(true);
        expect(createAndroidCallbackHandoff(target)?.intentUrl).toContain('package=com.gaiaframework.gaia.selfhosted;');
      }
      for (const origin of ['https://connect.gaiaframework.com', 'https://other.example.test', origins[0] + ':8443']) {
        expect(isValidNativeAccountAccessReturn(origin + returnPath, 'https://web.example.test')).toBe(false);
        expect(createAndroidCallbackHandoff(origin + returnPath)?.intentUrl ?? '').not.toContain('package=com.gaiaframework.gaia.selfhosted;');
      }
    } finally {
      Object.assign(env, { ANDROID_SELF_HOSTED_REDIRECT_URIS: previous });
    }
  });

  it('reads a configured production host and selects the release package', () => {
    withAndroidProductionHost('app.example.test', () => {
      const handoff = createAndroidCallbackHandoff(PRODUCTION_CALLBACK);

      expect(handoff?.intentUrl).toContain('package=com.gaiaframework.gaia;end');
    });
  });

  it.each([
    'https://app.example.test',
    'https://app.example.test/ignored',
    'app.example.test:443',
    '  APP.example.test  ',
  ])('normalizes the runtime production host %s', configured => {
    withAndroidProductionHost(configured, () => {
      const handoff = createAndroidCallbackHandoff(PRODUCTION_CALLBACK);

      expect(handoff?.intentUrl).toContain('package=com.gaiaframework.gaia;end');
    });
  });

  it('keeps the debug package when the runtime production host is invalid', () => {
    withAndroidProductionHost('not a host', () => {
      const handoff = createAndroidCallbackHandoff(PRODUCTION_CALLBACK);

      expect(handoff?.intentUrl).toContain('package=com.gaiaframework.gaia.debug;end');
    });
  });

  it('renders the release-package handoff from the runtime setting', () => {
    withAndroidProductionHost('https://app.example.test', () => {
      const navigateToIntent = vi.fn();
      render(
        <AndroidNativeCallbackPage
          callbackUrl={PRODUCTION_CALLBACK}
          navigateToIntent={navigateToIntent}
        />,
      );

      expect(screen.getByRole('link', { name: 'Open GAIA' })).toHaveAttribute(
        'href',
        expect.stringContaining('package=com.gaiaframework.gaia;end'),
      );
      expect(navigateToIntent).toHaveBeenCalledWith(
        expect.stringContaining('package=com.gaiaframework.gaia;end'),
      );
    });
  });

  it('targets the debug package for a development callback host', () => {
    const handoff = createAndroidCallbackHandoff(
      'https://example.ngrok-free.dev/account-access/native/android/callback?linkProvider=google&linkStatus=success',
    );

    expect(handoff?.intentUrl).toContain('package=com.gaiaframework.gaia.debug;end');
    expect(handoff?.detail).toContain('Account Access');
  });

  it('attempts an immediate package-bound handoff when the callback is valid', () => {
    const handoff = createAndroidCallbackHandoff(
      'https://example.ngrok-free.dev/oauth/native/android/callback?code=one-time&state=expected',
    );
    const replace = vi.fn();

    expect(attemptAndroidCallbackHandoff(handoff, { replace })).toBe(true);
    expect(replace).toHaveBeenCalledOnce();
    expect(replace).toHaveBeenCalledWith(
      expect.stringContaining('package=com.gaiaframework.gaia.debug;end'),
    );
  });

  it('does not navigate when the callback is incomplete', () => {
    const replace = vi.fn();

    expect(attemptAndroidCallbackHandoff(null, { replace })).toBe(false);
    expect(replace).not.toHaveBeenCalled();
  });

  it.each([
    'http://app.example.test/oauth/native/android/callback?code=value&state=value',
    'https://app.example.test:444/oauth/native/android/callback?code=value&state=value',
    'https://app.example.test/oauth/native/android/callback',
    'https://app.example.test/unknown?code=value&state=value',
    'not a URL',
  ])('rejects an unsafe or incomplete handoff URL: %s', value => {
    expect(createAndroidCallbackHandoff(value)).toBeNull();
  });

  it('does not render callback parameters as visible text', () => {
    const navigateToIntent = vi.fn();
    render(
      <AndroidNativeCallbackPage
        callbackUrl="https://example.ngrok-free.dev/oauth/native/android/callback?code=secret-code&state=secret-state"
        navigateToIntent={navigateToIntent}
      />,
    );

    expect(screen.getByRole('heading', { name: 'Continue in GAIA' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open GAIA' })).toBeInTheDocument();
    expect(screen.queryByText(/secret-code|secret-state/)).not.toBeInTheDocument();
    expect(navigateToIntent).toHaveBeenCalledOnce();
  });
});
