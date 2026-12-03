import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, useLocation } from 'react-router-dom';
import AccountMenu from './AccountMenu';

const mocks = vi.hoisted(() => ({
  logout: vi.fn(),
}));

vi.mock('../../hooks', () => ({
  useAuth: () => ({
    currentUser: { name: 'Ada Lovelace', email: 'ada@example.com' },
    logout: mocks.logout,
  }),
}));

const LocationProbe = () => {
  const location = useLocation();
  return <output aria-label="Current hash">{location.hash}</output>;
};

describe('AccountMenu', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('opens profile and personalization settings through existing hashes', () => {
    render(
      <MemoryRouter initialEntries={['/library']}>
        <AccountMenu />
        <LocationProbe />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole('button', { name: /open account menu/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Profile' }));
    expect(screen.getByLabelText('Current hash')).toHaveTextContent('#settings/profile');

    fireEvent.click(screen.getByRole('button', { name: /open account menu/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Personalization' }));
    expect(screen.getByLabelText('Current hash')).toHaveTextContent('#settings/personalization');
  });

  it('delegates log out to the existing authentication action', () => {
    render(
      <MemoryRouter>
        <AccountMenu />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole('button', { name: /open account menu/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Log out' }));

    expect(mocks.logout).toHaveBeenCalledOnce();
  });
});
