import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useCustomInstructions } from '../hooks/useCustomInstructions';
import { AuthContext } from './AuthContext';
import { CustomInstructionsProvider } from './CustomInstructionsProvider';
import { ServicesContext } from './ServicesContext';

function Probe() {
  const { instructions, loading, saving, error, save, clearError } = useCustomInstructions();
  return (
    <>
      <div data-testid="instructions">{instructions ?? 'none'}</div>
      <div data-testid="loading">{String(loading)}</div>
      <div data-testid="saving">{String(saving)}</div>
      <div data-testid="error">{error ?? 'none'}</div>
      <button type="button" onClick={() => void save('Updated instructions')}>Save</button>
      <button type="button" onClick={() => void save(null)}>Clear</button>
      <button type="button" onClick={clearError}>Dismiss error</button>
    </>
  );
}

describe('CustomInstructionsProvider', () => {
  const getCustomInstructions = vi.fn();
  const replaceCustomInstructions = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    getCustomInstructions.mockResolvedValue({
      instructions: 'Server instructions',
      updatedAt: '2026-08-05T12:00:00.000Z',
    });
    replaceCustomInstructions.mockImplementation(async (instructions: string | null) => ({
      instructions,
      updatedAt: instructions ? '2026-08-05T12:01:00.000Z' : null,
    }));
  });

  const providerTree = (authOverrides: Record<string, unknown> = {}) => (
    <AuthContext.Provider value={{
      accessToken: 'token',
      setAccessToken: vi.fn(),
      useCookies: false,
      setUseCookies: vi.fn(),
      role: 'user',
      setRole: vi.fn(),
      currentUser: null,
      setCurrentUser: vi.fn(),
      authProvider: 'credentials',
      setAuthProvider: vi.fn(),
      authResolved: true,
      setLoggedIn: vi.fn(),
      login: vi.fn(),
      logout: vi.fn(),
      clearAuthState: vi.fn(),
      ...authOverrides,
    }}>
      <ServicesContext.Provider value={{
        userService: { getCustomInstructions, replaceCustomInstructions },
      } as any}>
        <CustomInstructionsProvider><Probe /></CustomInstructionsProvider>
      </ServicesContext.Provider>
    </AuthContext.Provider>
  );

  const renderProvider = (authOverrides: Record<string, unknown> = {}) => {
    const rendered = render(providerTree(authOverrides));
    return {
      ...rendered,
      rerenderAuth: (nextAuthOverrides: Record<string, unknown>) => {
        rendered.rerender(providerTree(nextAuthOverrides));
      },
    };
  };

  it('loads canonical server instructions for a token-authenticated session', async () => {
    renderProvider({ loggedIn: undefined });

    await waitFor(() => expect(screen.getByTestId('instructions')).toHaveTextContent('Server instructions'));
    expect(getCustomInstructions).toHaveBeenCalledOnce();
    expect(screen.getByTestId('loading')).toHaveTextContent('false');
  });

  it('saves and clears through the server endpoint', async () => {
    renderProvider();
    await waitFor(() => expect(screen.getByTestId('instructions')).toHaveTextContent('Server instructions'));

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.getByTestId('instructions')).toHaveTextContent('Updated instructions'));
    expect(replaceCustomInstructions).toHaveBeenCalledWith('Updated instructions');

    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    await waitFor(() => expect(screen.getByTestId('instructions')).toHaveTextContent('none'));
    expect(replaceCustomInstructions).toHaveBeenCalledWith(null);
  });

  it('shows and clears a sanitized load error', async () => {
    getCustomInstructions.mockRejectedValueOnce(new Error('secret provider detail'));
    renderProvider();

    await waitFor(() => expect(screen.getByTestId('error')).toHaveTextContent('Custom instructions could not be loaded.'));
    expect(screen.getByTestId('error')).not.toHaveTextContent('secret provider detail');

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss error' }));
    expect(screen.getByTestId('error')).toHaveTextContent('none');
  });

  it('clears session state when authentication is lost', async () => {
    getCustomInstructions.mockRejectedValueOnce(new Error('secret provider detail'));
    const { rerenderAuth } = renderProvider();
    await waitFor(() => expect(screen.getByTestId('error')).toHaveTextContent('Custom instructions could not be loaded.'));

    rerenderAuth({ loggedIn: false, accessToken: '' });

    expect(screen.getByTestId('instructions')).toHaveTextContent('none');
    expect(screen.getByTestId('loading')).toHaveTextContent('false');
    expect(screen.getByTestId('saving')).toHaveTextContent('false');
    expect(screen.getByTestId('error')).toHaveTextContent('none');
  });

  it('does not restore instructions when a save settles after a session change', async () => {
    let resolveSave: ((value: { instructions: string; updatedAt: string }) => void) | undefined;
    replaceCustomInstructions.mockReturnValueOnce(new Promise((resolve) => {
      resolveSave = resolve;
    }));
    const { rerenderAuth } = renderProvider();
    await waitFor(() => expect(screen.getByTestId('instructions')).toHaveTextContent('Server instructions'));

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByTestId('saving')).toHaveTextContent('true');
    rerenderAuth({ loggedIn: false, accessToken: '' });
    expect(screen.getByTestId('saving')).toHaveTextContent('false');
    rerenderAuth({ loggedIn: true, accessToken: 'next-token' });
    await waitFor(() => expect(screen.getByTestId('instructions')).toHaveTextContent('Server instructions'));

    resolveSave?.({
      instructions: 'Stale instructions',
      updatedAt: '2026-08-05T12:02:00.000Z',
    });
    await Promise.resolve();

    expect(screen.getByTestId('instructions')).toHaveTextContent('Server instructions');
    expect(screen.getByTestId('error')).toHaveTextContent('none');
  });
});
