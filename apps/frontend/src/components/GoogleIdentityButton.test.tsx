import { StrictMode } from 'react';
import { act, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GoogleIdentityButton } from '@gaia-framework/auth-ui';

describe('GoogleIdentityButton', () => {
  beforeEach(() => {
    delete (window as Window & { __gaiaGoogleIdentityRuntime__?: unknown }).__gaiaGoogleIdentityRuntime__;
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('resizes the provider button without changing the active challenge or credential handler', async () => {
    const challenge = { challengeToken: 'resize-challenge', nonce: 'resize-nonce', expiresAt: '2099-01-01T00:00:00.000Z' };
    const createChallenge = vi.fn().mockResolvedValue(challenge);
    const complete = vi.fn().mockResolvedValue(undefined);
    const initialize = vi.fn();
    const renderButton = vi.fn();
    const disconnect = vi.fn();
    let onResize: () => void = () => undefined;
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: () => void) { onResize = callback; }
      observe() {}
      disconnect = disconnect;
    });
    let width = 486;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({ width } as DOMRect));
    Object.defineProperty(window, 'google', { configurable: true, value: { accounts: { id: { initialize, renderButton } } } });
    const view = render(<GoogleIdentityButton clientId="resize-client" challengeScope="resize-test" createChallenge={createChallenge} complete={complete} theme="dark" />);
    await waitFor(() => expect(renderButton).toHaveBeenCalledTimes(1));
    expect(renderButton).toHaveBeenLastCalledWith(expect.any(HTMLElement), expect.objectContaining({ width: 400, theme: 'filled_black' }));
    act(() => { width = 306; onResize(); });
    expect(renderButton).toHaveBeenCalledTimes(2);
    expect(renderButton).toHaveBeenLastCalledWith(expect.any(HTMLElement), expect.objectContaining({ width: 306 }));
    act(() => onResize());
    expect(renderButton).toHaveBeenCalledTimes(2);
    expect(createChallenge).toHaveBeenCalledOnce();
    expect(initialize).toHaveBeenCalledOnce();
    await act(async () => { initialize.mock.calls[0][0].callback({ credential: 'resized-credential' }); });
    await waitFor(() => expect(complete).toHaveBeenCalledWith('resized-credential', challenge));
    view.unmount();
    expect(disconnect).toHaveBeenCalledOnce();
    act(() => { width = 360; onResize(); });
    expect(renderButton).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['button', false],
    ['iframe', false],
    ['button', true],
    ['iframe', true],
  ] as const)('keeps focus on the visible Google %s across a resize (preloadBothThemes=%s)', async (tag, preloadBothThemes) => {
    const challenge = { challengeToken: 'focus-challenge', nonce: 'focus-nonce', expiresAt: '2099-01-01T00:00:00Z' };
    const renderButton = (host: HTMLElement) => { host.appendChild(document.createElement(tag)); };
    Object.defineProperty(window, 'google', { configurable: true, value: { accounts: { id: { initialize: vi.fn(), renderButton } } } });
    let onResize: () => void = () => undefined;
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: () => void) { onResize = callback; }
      observe() {}
      disconnect() {}
    });
    let width = 360;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({ width } as DOMRect));
    const scroll = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = vi.fn();
    try {
      const view = render(<>
        <input aria-label="Other sign-in field" />
        <GoogleIdentityButton
          clientId="focus-test"
          challengeScope={tag}
          createChallenge={() => Promise.resolve(challenge)}
          complete={vi.fn()}
          theme="dark"
          preloadBothThemes={preloadBothThemes}
          focusOnLoad
        />
      </>);
      const host = view.container.querySelector('.gaia-google-identity-button__host')!;
      const visibleControl = () => Array.from(host.querySelectorAll(tag)).find(control => !control.closest('[hidden]'));
      await waitFor(() => expect(visibleControl()).toBe(document.activeElement));
      expect((host as HTMLElement).tabIndex).toBe(-1);
      const original = document.activeElement;

      act(() => { width = 270; onResize(); });
      expect(original!.isConnected).toBe(false);
      expect(document.activeElement).toBe(visibleControl());

      const other = view.getByLabelText('Other sign-in field');
      other.focus();
      act(() => { width = 350; onResize(); });
      expect(document.activeElement).toBe(other);
      expect(HTMLElement.prototype.scrollIntoView).toHaveBeenCalledOnce();
    } finally {
      HTMLElement.prototype.scrollIntoView = scroll;
    }
  });

  it('reuses one challenge and GIS initialization during Strict Mode effect replay', async () => {
    const createChallenge = vi.fn().mockResolvedValue({
      challengeToken: 'challenge-token',
      nonce: 'google-nonce',
      expiresAt: '2099-01-01T00:00:00.000Z',
    });
    const initialize = vi.fn();
    const renderButton = vi.fn((element: HTMLElement) => {
      const button = document.createElement('button');
      button.textContent = 'Continue with Google';
      element.appendChild(button);
    });
    Object.defineProperty(window, 'google', {
      configurable: true,
      value: {
        accounts: {
          id: {
            initialize,
            renderButton,
            disableAutoSelect: vi.fn(),
          },
        },
      },
    });

    const view = render(
      <StrictMode>
        <GoogleIdentityButton
          clientId="123-example.apps.googleusercontent.com"
          challengeScope="strict-mode-test"
          createChallenge={createChallenge}
          complete={vi.fn()}
        />
      </StrictMode>,
    );

    await waitFor(() => expect(renderButton).toHaveBeenCalledTimes(1));
    expect(createChallenge).toHaveBeenCalledTimes(1);
    expect(initialize).toHaveBeenCalledTimes(1);
    expect(initialize).toHaveBeenCalledWith(expect.objectContaining({
      client_id: '123-example.apps.googleusercontent.com',
      nonce: 'google-nonce',
      auto_select: false,
    }));
    expect(renderButton).toHaveBeenCalledWith(expect.any(HTMLElement), expect.objectContaining({
      theme: 'outline',
      shape: 'rectangular',
      width: 240,
    }));

    view.rerender(
      <StrictMode>
        <GoogleIdentityButton
          clientId="123-example.apps.googleusercontent.com"
          challengeScope="strict-mode-test"
          createChallenge={createChallenge}
          complete={vi.fn()}
          theme="dark"
        />
      </StrictMode>,
    );
    await waitFor(() => expect(renderButton).toHaveBeenCalledTimes(2));
    expect(initialize).toHaveBeenCalledTimes(1);
    expect(renderButton).toHaveBeenLastCalledWith(expect.any(HTMLElement), expect.objectContaining({
      theme: 'filled_black',
    }));
  });

  it('switches preloaded themes without rebuilding Google controls or restarting sign-in', async () => {
    const challenge = { challengeToken: 'login-token', nonce: 'theme-switch', expiresAt: '2099-01-01T00:00:00Z' };
    const createChallenge = vi.fn().mockResolvedValue(challenge);
    const complete = vi.fn().mockResolvedValue(undefined);
    const initialize = vi.fn();
    const renderButton = vi.fn((host: HTMLElement, options: { theme: string }) => {
      const button = document.createElement('button');
      button.textContent = options.theme;
      host.appendChild(button);
    });
    Object.defineProperty(window, 'google', { configurable: true, value: { accounts: { id: { initialize, renderButton } } } });

    const login = (theme: 'light' | 'dark') => (
      <StrictMode>
        <GoogleIdentityButton
          clientId="login-theme"
          createChallenge={createChallenge}
          complete={complete}
          theme={theme}
          preloadBothThemes
        />
      </StrictMode>
    );
    const view = render(login('dark'));
    const dark = await view.findByRole('button', { name: 'filled_black' });
    expect(view.getAllByRole('button')).toHaveLength(1);

    view.rerender(login('light'));
    const light = view.getByRole('button', { name: 'outline' });
    expect(dark).not.toBeVisible();
    expect(dark.isConnected).toBe(true);

    view.rerender(login('dark'));
    expect(view.getByRole('button')).toBe(dark);
    expect(light).not.toBeVisible();
    expect(renderButton).toHaveBeenCalledTimes(2);
    expect(initialize).toHaveBeenCalledOnce();
    expect(createChallenge).toHaveBeenCalledOnce();

    await act(async () => { initialize.mock.calls[0][0].callback({ credential: 'credential' }); });
    expect(complete).toHaveBeenCalledExactlyOnceWith('credential', challenge);
  });

  it('keeps the provider button mounted when the parent supplies new callbacks', async () => {
    const challenge = { challengeToken: 'stable-token', nonce: 'stable-nonce', expiresAt: '2099-01-01T00:00:00Z' };
    const createChallenge = vi.fn().mockResolvedValue(challenge);
    const initialize = vi.fn();
    const renderButton = vi.fn((host: HTMLElement) => host.appendChild(document.createElement('iframe')));
    Object.defineProperty(window, 'google', { configurable: true, value: { accounts: { id: { initialize, renderButton } } } });
    const first = vi.fn();
    const latest = vi.fn();
    const view = render(<GoogleIdentityButton clientId="stable-client" createChallenge={createChallenge} complete={first} onError={vi.fn()} />);
    await waitFor(() => expect(renderButton).toHaveBeenCalledOnce());
    const iframe = view.container.querySelector('iframe');
    await act(async () => view.rerender(<GoogleIdentityButton clientId="stable-client" createChallenge={createChallenge} complete={latest} onError={vi.fn()} />));
    expect(renderButton).toHaveBeenCalledOnce();
    expect(view.container.querySelector('iframe')).toBe(iframe);
    await act(async () => { initialize.mock.calls[0][0].callback({ credential: 'test-credential' }); });
    expect(latest).toHaveBeenCalledWith('test-credential', challenge);
    expect(first).not.toHaveBeenCalled();
  });

  it('renews the backend challenge before an idle button expires', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-08-21T12:00:00.000Z'));
    const createChallenge = vi.fn()
      .mockResolvedValueOnce({
        challengeToken: 'challenge-token-1',
        nonce: 'google-nonce-1',
        expiresAt: '2026-08-21T12:05:00.000Z',
      })
      .mockResolvedValueOnce({
        challengeToken: 'challenge-token-2',
        nonce: 'google-nonce-2',
        expiresAt: '2026-08-21T12:10:00.000Z',
      });
    const initialize = vi.fn();
    const renderButton = vi.fn();
    Object.defineProperty(window, 'google', {
      configurable: true,
      value: {
        accounts: {
          id: {
            initialize,
            renderButton,
            disableAutoSelect: vi.fn(),
          },
        },
      },
    });

    render(
      <GoogleIdentityButton
        clientId="123-example.apps.googleusercontent.com"
        challengeScope="renewal-test"
        createChallenge={createChallenge}
        complete={vi.fn()}
      />,
    );

    await vi.waitFor(() => expect(createChallenge).toHaveBeenCalledTimes(1));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4 * 60_000 + 30_000);
    });
    await vi.waitFor(() => expect(createChallenge).toHaveBeenCalledTimes(2));
    expect(initialize).toHaveBeenLastCalledWith(expect.objectContaining({ nonce: 'google-nonce-2' }));
  });

  it('does not create another challenge after successful completion', async () => {
    const createChallenge = vi.fn().mockResolvedValue({
      challengeToken: 'challenge-token',
      nonce: 'google-nonce',
      expiresAt: '2099-01-01T00:00:00.000Z',
    });
    const complete = vi.fn().mockResolvedValue(undefined);
    const initialize = vi.fn();
    const renderButton = vi.fn();
    Object.defineProperty(window, 'google', {
      configurable: true,
      value: {
        accounts: {
          id: {
            initialize,
            renderButton,
            disableAutoSelect: vi.fn(),
          },
        },
      },
    });

    render(
      <GoogleIdentityButton
        clientId="123-example.apps.googleusercontent.com"
        challengeScope="successful-login-test"
        createChallenge={createChallenge}
        complete={complete}
      />,
    );

    await waitFor(() => expect(initialize).toHaveBeenCalledTimes(1));
    const callback = initialize.mock.calls[0][0].callback as (response: { credential?: string }) => void;
    await act(async () => {
      callback({ credential: 'google-credential' });
      await Promise.resolve();
    });

    await waitFor(() => expect(complete).toHaveBeenCalledTimes(1));
    expect(createChallenge).toHaveBeenCalledTimes(1);
    expect(initialize).toHaveBeenCalledTimes(1);
    expect(renderButton).toHaveBeenCalledTimes(1);
  });

  it('uses a full-page credential redirect only when explicitly requested', async () => {
    const createChallenge = vi.fn().mockResolvedValue({
      challengeToken: 'c'.repeat(43),
      nonce: 'n'.repeat(43),
      expiresAt: '2099-01-01T00:00:00.000Z',
    });
    const initialize = vi.fn();
    const renderButton = vi.fn();
    const onClick = vi.fn();
    Object.defineProperty(window, 'google', {
      configurable: true,
      value: { accounts: { id: { initialize, renderButton } } },
    });

    render(
      <GoogleIdentityButton
        clientId="123-example.apps.googleusercontent.com"
        challengeScope="native-login"
        createChallenge={createChallenge}
        complete={vi.fn()}
        uxMode="redirect"
        loginUri="https://api.gaiaframework.com/v1/auth/google/redirect"
        stateCookieDomain="gaiaframework.com"
        onClick={onClick}
      />,
    );

    await waitFor(() => expect(renderButton).toHaveBeenCalledTimes(1));
    expect(initialize).toHaveBeenCalledWith(expect.objectContaining({
      client_id: '123-example.apps.googleusercontent.com',
      nonce: 'n'.repeat(43),
      ux_mode: 'redirect',
      login_uri: 'https://api.gaiaframework.com/v1/auth/google/redirect',
      state_cookie_domain: 'gaiaframework.com',
    }));
    expect(initialize.mock.calls[0][0].callback).toBeUndefined();
    const buttonConfiguration = renderButton.mock.calls[0][1] as Record<string, unknown>;
    expect(buttonConfiguration.state).toBe(`${'c'.repeat(43)}.${'n'.repeat(43)}`);
    (buttonConfiguration.click_listener as () => void)();
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});
