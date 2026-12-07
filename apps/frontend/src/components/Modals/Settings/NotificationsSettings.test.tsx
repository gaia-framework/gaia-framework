import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import NotificationsSettings from './NotificationsSettings';

const state = vi.hoisted(() => ({
  categories: {} as Record<string, { toast: boolean; push: boolean }>,
  update: vi.fn(),
  service: { getPushConfig: vi.fn().mockResolvedValue(null) },
}));

vi.mock('../../../hooks', () => ({
  useNotifications: () => ({
    notificationPreferences: { categories: state.categories },
    updateNotificationChannelPreference: state.update,
  }),
}));
vi.mock('../../../hooks/useServices', () => ({ useServices: () => ({ notificationsService: state.service }) }));
vi.mock('../../../hooks/useTheme', () => ({ useTheme: () => ({ theme: 'light' }) }));

it('keeps supported preferences usable when the server supplies only some categories', () => {
  state.categories = { security: { toast: true, push: false } };
  render(<NotificationsSettings />);
  fireEvent.click(screen.getByLabelText('Toast'));
  expect(state.update).toHaveBeenCalledWith('security', 'toast', false);
  expect(screen.queryByText('Scheduled tasks')).toBeNull();
});

it('shows an unavailable state for an empty preferences catalog', () => {
  state.categories = {};
  render(<NotificationsSettings />);
  expect(screen.getByText('Notification preferences are unavailable right now.')).toBeVisible();
  expect(screen.queryByRole('table')).toBeNull();
});

it.each([
  ['watchers', 'Watchers'],
  ['workflows', 'Workflows'],
])('shows separate toast and push controls for %s', (category, label) => {
  state.categories = { [category]: { toast: true, push: false } };
  render(<NotificationsSettings />);

  expect(screen.getByText(label)).toBeVisible();
  expect(screen.getByLabelText('Toast')).toBeChecked();
  expect(screen.getByLabelText('Push')).not.toBeChecked();

  fireEvent.click(screen.getByLabelText('Toast'));
  expect(state.update).toHaveBeenCalledWith(category, 'toast', false);
});
