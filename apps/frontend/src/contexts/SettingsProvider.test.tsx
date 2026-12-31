import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { useSettings } from '../hooks/useSettings';
import { saveCompanionPreferences } from '../utils/companionPreferences';
import { SettingsProvider } from './SettingsProvider';

function Probe() {
  const { settings, setSettings } = useSettings();
  return <>
    <div data-testid="settings">{JSON.stringify(settings)}</div>
    <button onClick={() => setSettings(prev => ({ ...prev, showReasoningText: !prev.showReasoningText }))}>Toggle reasoning</button>
    <button onClick={() => setSettings(prev => ({ ...prev, realtimeVoice: 'nova' }))}>Change voice</button>
    <button onClick={() => setSettings(prev => saveCompanionPreferences(prev, 'owner', { enabled: false }))}>Disable</button>
  </>;
}

describe('SettingsProvider', () => {
  beforeEach(() => localStorage.clear());

  it.each(['storage', 'pageshow', 'edit'])('respects a sibling tab disabling Code access on %s', event => {
    const codeChat = { scope: 'owner', policy: 'automatic' };
    localStorage.setItem('userSettings', JSON.stringify({ codeChat, codeSuggestionsFor: 'owner' }));
    render(<SettingsProvider><Probe /></SettingsProvider>);
    const read = () => JSON.parse(screen.getByTestId('settings').textContent!);
    expect(read()).toMatchObject({ codeChat, codeSuggestionsFor: 'owner' });
    localStorage.setItem('userSettings', JSON.stringify({ theme: 'light' }));
    if (event === 'storage') {
      act(() => { window.dispatchEvent(new StorageEvent('storage', { key: 'userSettings', storageArea: localStorage })); });
    } else if (event === 'pageshow') {
      act(() => { window.dispatchEvent(new Event('pageshow')); });
    } else {
      fireEvent.click(screen.getByText('Toggle reasoning'));
    }
    expect(read().codeChat).toBeUndefined();
    expect(read().codeSuggestionsFor).toBeUndefined();
    expect(read().theme).toBe('dark');
    expect(localStorage.getItem('userSettings')).not.toContain('owner');
  });

  it.each([true, false])('preserves a cross-tab opt-out during unrelated edits even before event delivery (%s)', delivered => {
    localStorage.setItem('userSettings', JSON.stringify({ realtimeVoice: 'marin', companionByUser: {
      owner: { enabled: true, text: 'expressive', auto: true, personalize: true },
      other: { enabled: true, text: 'activity' },
    } }));
    render(<SettingsProvider><Probe /></SettingsProvider>);
    render(<SettingsProvider><Probe /></SettingsProvider>);
    fireEvent.click(screen.getAllByText('Change voice')[0]);
    fireEvent.click(screen.getAllByText('Disable')[0]);
    const saved = localStorage.getItem('userSettings')!;
    const readSecond = () => JSON.parse(screen.getAllByTestId('settings')[1].textContent!);
    if (delivered) {
      act(() => { window.dispatchEvent(new StorageEvent('storage', { key: 'userSettings', newValue: saved, storageArea: localStorage })); });
      expect(readSecond().companionByUser.owner.enabled).toBe(false);
      expect(localStorage.getItem('userSettings')).toBe(saved);
    }
    fireEvent.click(screen.getAllByText('Toggle reasoning')[1]);
    const updated = JSON.parse(localStorage.getItem('userSettings')!);
    expect(updated.realtimeVoice).toBe('nova');
    expect(readSecond()).toMatchObject({ realtimeVoice: 'marin', showReasoningText: false, companionByUser: {
      owner: { enabled: false, text: 'expressive', auto: true, personalize: true }, other: { text: 'activity' },
    } });
    expect(updated.companionByUser).toEqual(readSecond().companionByUser);
  });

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
