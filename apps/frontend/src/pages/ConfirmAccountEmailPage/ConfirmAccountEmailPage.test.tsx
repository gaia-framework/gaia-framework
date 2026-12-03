import { StrictMode } from 'react';
import { render, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ConfirmAccountEmailPage from './ConfirmAccountEmailPage';

const { authState, confirmMock, getMeMock, setCurrentUserMock } = vi.hoisted(() => ({
  authState: { loggedIn: true },
  confirmMock: vi.fn(),
  getMeMock: vi.fn(),
  setCurrentUserMock: vi.fn(),
}));

vi.mock('../../hooks', () => ({
  useAuth: () => ({
    loggedIn: authState.loggedIn,
    setCurrentUser: setCurrentUserMock,
  }),
}));

const userService = {
  confirmAccountEmailChange: confirmMock,
  getMe: getMeMock,
};

describe('ConfirmAccountEmailPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authState.loggedIn = true;
    confirmMock.mockResolvedValue({ status: 'confirmed' });
    getMeMock.mockResolvedValue({ id: 'user-1', email: 'new@example.com' });
    window.history.replaceState({}, '', '/confirm-account-email?token=single-use-token');
  });

  it('removes the token from browser history and submits it once under Strict Mode', async () => {
    const first = render(
      <StrictMode>
        <MemoryRouter>
          <ConfirmAccountEmailPage userService={userService} />
        </MemoryRouter>
      </StrictMode>,
    );

    expect(window.location.pathname).to.equal('/confirm-account-email');
    expect(window.location.search).to.equal('');
    expect(await first.findByRole('heading', { name: 'Email changed' })).toBeInTheDocument();
    await waitFor(() => expect(confirmMock).toHaveBeenCalledTimes(1));
    expect(confirmMock).toHaveBeenCalledWith('single-use-token');
    expect(setCurrentUserMock).toHaveBeenCalledWith({ id: 'user-1', email: 'new@example.com' });

    first.unmount();
    window.history.replaceState({}, '', '/confirm-account-email?token=second-token');
    const second = render(
      <StrictMode>
        <MemoryRouter>
          <ConfirmAccountEmailPage userService={userService} />
        </MemoryRouter>
      </StrictMode>,
    );

    expect(await second.findByRole('heading', { name: 'Email changed' })).toBeInTheDocument();
    await waitFor(() => expect(confirmMock).toHaveBeenCalledTimes(2));
    expect(confirmMock).toHaveBeenLastCalledWith('second-token');
  });

  it('confirms while signed out without requiring authenticated app services', async () => {
    authState.loggedIn = false;
    window.history.replaceState({}, '', '/confirm-account-email?token=signed-out-token');

    const page = render(
      <MemoryRouter>
        <ConfirmAccountEmailPage userService={userService} />
      </MemoryRouter>,
    );

    expect(await page.findByRole('heading', { name: 'Email changed' })).toBeInTheDocument();
    expect(confirmMock).toHaveBeenCalledWith('signed-out-token');
    expect(getMeMock).not.toHaveBeenCalled();
    expect(setCurrentUserMock).not.toHaveBeenCalled();
  });
});
