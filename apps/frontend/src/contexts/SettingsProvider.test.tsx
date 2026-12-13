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

  it('keeps supported companion preferences across a reload', () => {
    localStorage.setItem('userSettings', JSON.stringify({
      voiceCompanionAutoFor: 'owner', voiceCompanionPersonalizeFor: 'owner', voiceCompanionStyle: 'lively', voiceCompanionStill: true,
    }));
    render(<SettingsProvider><Probe /></SettingsProvider>);
    expect(JSON.parse(screen.getByTestId('settings').textContent!)).toMatchObject({
      voiceCompanionAutoFor: 'owner', voiceCompanionPersonalizeFor: 'owner', voiceCompanionStyle: 'lively', voiceCompanionStill: true,
    });
  });

  it('ignores invalid display settings and defaults to balanced direction', () => {
    localStorage.setItem('userSettings', JSON.stringify({
      voiceCompanionAutoFor: true, voiceCompanionPersonalizeFor: false, voiceCompanionStyle: 'unexpected', voiceCompanionStill: 'false',
    }));
    render(<SettingsProvider><Probe /></SettingsProvider>);
    const settings = JSON.parse(screen.getByTestId('settings').textContent!);
    expect(settings.voiceCompanionStyle).toBe('balanced');
    expect(settings.voiceCompanionAutoFor).toBeUndefined();
    expect(settings.voiceCompanionPersonalizeFor).toBeUndefined();
    expect(settings.voiceCompanionStill).toBeUndefined();
  });

  it('normalizes malformed account preferences without opting in to more usage', () => {
    localStorage.setItem('userSettings', JSON.stringify({ companionByUser: {
      owner: { text: true, background: 'unexpected', auto: 'true', personalize: 1, still: true, style: 'unknown' },
      invalid: { enabled: 'false' },
      guest: null,
    } }));
    render(<SettingsProvider><Probe /></SettingsProvider>);
    expect(JSON.parse(screen.getByTestId('settings').textContent!).companionByUser).toEqual({
      owner: { enabled: true, text: 'off', background: 'off', auto: false, personalize: false, still: true, style: 'balanced' },
      invalid: { enabled: false, text: 'off', background: 'off', auto: false, personalize: false, still: false, style: 'balanced' },
    });
  });
});
