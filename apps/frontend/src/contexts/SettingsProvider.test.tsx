import { render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { useSettings } from '../hooks/useSettings';
import { SettingsProvider } from './SettingsProvider';

function Probe() {
  const { settings } = useSettings();
  return <div data-testid="settings">{JSON.stringify(settings)}</div>;
}

describe('SettingsProvider', () => {
  beforeEach(() => localStorage.clear());

  it.each([
    [undefined, 'inline'],
    [{ theme: 'light' }, 'inline'],
    [{ realtimeCallDisplayMode: null }, 'inline'],
    [{ realtimeCallDisplayMode: 'modal' }, 'modal'],
    [{ realtimeCallDisplayMode: 'inline' }, 'inline'],
  ] as const)('resolves the voice call display for saved settings %j to %s', (saved, expected) => {
    if (saved) localStorage.setItem('userSettings', JSON.stringify(saved));
    render(<SettingsProvider><Probe /></SettingsProvider>);
    expect(JSON.parse(screen.getByTestId('settings').textContent!)).toHaveProperty('realtimeCallDisplayMode', expected);
  });

  it.each([undefined, { theme: 'light', showToolInvocations: false }])('enables Run status and duration for new and existing settings: %j', saved => {
    if (saved) localStorage.setItem('userSettings', JSON.stringify(saved));

    render(<SettingsProvider><Probe /></SettingsProvider>);

    expect(screen.getByTestId('settings')).toHaveTextContent('"showRunStatusAndDuration":true');
    if (saved) expect(screen.getByTestId('settings')).toHaveTextContent('"showToolInvocations":false');
  });

  it('discards legacy browser-local instructions without uploading or retaining them', async () => {
    localStorage.setItem('userSettings', JSON.stringify({
      theme: 'light',
      instructions: 'Legacy browser instructions',
    }));

    render(<SettingsProvider><Probe /></SettingsProvider>);

    expect(screen.getByTestId('settings')).toHaveTextContent('"theme":"light"');
    expect(screen.getByTestId('settings')).not.toHaveTextContent('Legacy browser instructions');
    await waitFor(() => {
      expect(localStorage.getItem('userSettings')).not.toContain('instructions');
    });
  });
});
