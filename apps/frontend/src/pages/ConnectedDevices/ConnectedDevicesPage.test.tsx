import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import ConnectedDevicesPage from './ConnectedDevicesPage';

vi.mock('../../components/Modals/Settings/ConnectedDevicesSettings', () => ({
  default: ({ surface, initialRuleId }: { surface?: string; initialRuleId?: string }) => (
    <div data-testid="connected-devices-console" data-surface={surface} data-rule-id={initialRuleId}>Connected Devices Console</div>
  ),
}));

describe('ConnectedDevicesPage', () => {
  it('renders the connected-device console as a full page surface', () => {
    render(<MemoryRouter initialEntries={['/connected-devices?tab=rules&editRule=hallway']}><ConnectedDevicesPage /></MemoryRouter>);

    expect(screen.getByTestId('connected-devices-console')).toHaveAttribute('data-surface', 'page');
    expect(screen.getByTestId('connected-devices-console')).toHaveAttribute('data-rule-id', 'hallway');
  });
});
