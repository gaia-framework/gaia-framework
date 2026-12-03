import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import ConnectedDevicesPage from './ConnectedDevicesPage';

vi.mock('../../components/Modals/Settings/ConnectedDevicesSettings', () => ({
  default: ({ surface }: { surface?: string }) => (
    <div data-testid="connected-devices-console" data-surface={surface}>Connected Devices Console</div>
  ),
}));

describe('ConnectedDevicesPage', () => {
  it('renders the connected-device console as a full page surface', () => {
    render(<ConnectedDevicesPage />);

    expect(screen.getByTestId('connected-devices-console')).toHaveAttribute('data-surface', 'page');
  });
});
