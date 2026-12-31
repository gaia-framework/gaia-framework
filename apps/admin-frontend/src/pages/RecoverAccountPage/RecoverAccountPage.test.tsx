import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UserService } from '../../services/UserService';
import RecoverAccountPage from './RecoverAccountPage';

vi.mock('../../hooks/useTheme', () => ({ useTheme: () => ({ theme: 'dark' }) }));

describe('Recovery form accessible names', () => {
  beforeEach(() => { vi.restoreAllMocks(); });

  it('uses the visible email and reason labels as accessible names', () => {
    render(<MemoryRouter><RecoverAccountPage /></MemoryRouter>);
    expect(screen.getByRole('textbox', { name: 'Account email' })).toHaveAccessibleName('Account email');
    expect(screen.getByRole('textbox', { name: 'Administrator email' })).toHaveAccessibleName('Administrator email');
    expect(screen.getByRole('combobox', { name: 'Reason for access recovery' })).toHaveAccessibleName('Reason for access recovery');
  });

  it('uses the visible password label when recovery is ready', async () => {
    vi.spyOn(UserService.prototype, 'getAccountAccessRecoveryStatus').mockResolvedValue({
      requestId: 'preview-recovery', userId: 'preview-user', email: 'admin@example.test',
      recoveryType: 'lost_all_factors', status: 'ready', requiresAdminApproval: true,
      availableAt: '2026-10-14T12:00:00Z', expiresAt: '2026-10-20T12:00:00Z', createdAt: '2026-10-14T12:00:00Z',
    });
    render(<MemoryRouter initialEntries={['/recover-account?mode=access&token=preview-only']}><RecoverAccountPage /></MemoryRouter>);
    expect(await screen.findByLabelText('New password')).toHaveAccessibleName('New password');
    expect(screen.getByText('Recovery type:').parentElement).toHaveTextContent('Recovery type: lost all factors');
  });
});
