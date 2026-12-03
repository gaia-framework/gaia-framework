import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { MemoryRouter, useLocation } from 'react-router-dom';
import SettingsController from './SettingsController';
import type { SettingsTabKey } from './settingsRoute';

vi.mock('./SettingsModal', () => ({
  default: ({
    show,
    activeKey,
    onSelect,
    handleClose,
  }: {
    show: boolean;
    activeKey: SettingsTabKey;
    onSelect: (tabKey: SettingsTabKey) => void;
    handleClose: () => void;
  }) => (
    <div>
      <output aria-label="Settings visibility">{show ? 'open' : 'closed'}</output>
      <output aria-label="Active settings tab">{activeKey}</output>
      <button onClick={() => onSelect('personalization')}>Open personalization</button>
      <button onClick={handleClose}>Close settings</button>
    </div>
  ),
}));

const HashProbe = () => {
  const location = useLocation();
  return <output aria-label="Current location hash">{location.hash}</output>;
};

describe('SettingsController', () => {
  it('preserves deep links, tab navigation, and hash-based close behavior', async () => {
    render(
      <MemoryRouter initialEntries={['/library#settings/account']}>
        <SettingsController />
        <HashProbe />
      </MemoryRouter>,
    );

    expect(await screen.findByLabelText('Settings visibility')).toHaveTextContent('open');
    expect(screen.getByLabelText('Active settings tab')).toHaveTextContent('account');

    fireEvent.click(screen.getByRole('button', { name: 'Open personalization' }));
    expect(screen.getByLabelText('Current location hash')).toHaveTextContent('#settings/personalization');

    fireEvent.click(screen.getByRole('button', { name: 'Close settings' }));
    expect(screen.getByLabelText('Current location hash')).toBeEmptyDOMElement();
    expect(screen.queryByLabelText('Settings visibility')).not.toBeInTheDocument();
  });
});
