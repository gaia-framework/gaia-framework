import { type ContextType } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AuthContext } from '../../../contexts/AuthContext';
import { SettingsProvider } from '../../../contexts/SettingsProvider';
import CompanionSettings from './CompanionSettings';

const preview = vi.hoisted(() => ({
  call: false,
  play: vi.fn(),
  mount: vi.fn(),
}));
vi.mock('../../Chat/Voice/VoiceCallShell', () => ({ useVoiceCallDock: () => ({ active: preview.call }) }));
vi.mock('../../Chat/Voice/rig/mountRig', () => ({ mountRig: preview.mount }));

function panel(id: string) {
  return <AuthContext.Provider value={{ currentUser: { id } } as ContextType<typeof AuthContext>}>
    <SettingsProvider><CompanionSettings /></SettingsProvider>
  </AuthContext.Provider>;
}

beforeEach(() => {
  localStorage.clear();
  preview.call = false;
  preview.mount.mockReturnValue(preview.play);
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
});
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

it('stores choices for each account and resets only the current account', () => {
  const view = render(panel('owner'));
  const text = () => screen.getByRole('combobox', { name: 'Text chats' });
  const background = () => screen.getByRole('combobox', { name: 'Background tasks' });
  const voice = () => screen.getByLabelText('Show in new voice calls');
  const personal = () => screen.getByLabelText('Personalize AI reactions');
  expect(text()).toHaveValue('off');
  expect(background()).toHaveValue('off');
  expect(voice()).not.toBeChecked();
  expect(personal()).not.toBeChecked();
  fireEvent.change(text(), { target: { value: 'expressive' } });
  expect(text()).toHaveAccessibleDescription(/480 characters.*Extra AI usage/);
  fireEvent.change(background(), { target: { value: 'important' } });
  fireEvent.click(voice());
  fireEvent.click(personal());
  fireEvent.click(screen.getByLabelText('Calm'));
  view.rerender(panel('other'));
  expect(text()).toHaveValue('off');
  expect(background()).toHaveValue('off');
  expect(voice()).not.toBeChecked();
  expect(personal()).not.toBeChecked();
  expect(screen.getByLabelText('Balanced')).toBeChecked();
  fireEvent.change(text(), { target: { value: 'activity' } });
  view.unmount();
  const afterReload = render(panel('owner'));
  expect(text()).toHaveValue('expressive');
  expect(background()).toHaveValue('important');
  expect(voice()).toBeChecked();
  expect(personal()).toBeChecked();
  expect(screen.getByLabelText('Calm')).toBeChecked();
  fireEvent.click(screen.getByRole('button', { name: 'Reset to defaults' }));
  expect(text()).toHaveValue('off');
  expect(background()).toHaveValue('off');
  expect(voice()).not.toBeChecked();
  expect(personal()).not.toBeChecked();
  afterReload.rerender(panel('other'));
  expect(text()).toHaveValue('activity');
});

it('stops the preview and keeps the master switch off across reloads without forgetting the account choices', async () => {
  const master = () => screen.getByRole('switch', { name: 'Enable AI Companion' });
  const view = render(panel('owner'));
  expect(master()).toBeChecked();
  fireEvent.change(screen.getByLabelText('Text chats'), { target: { value: 'expressive' } });
  fireEvent.change(screen.getByLabelText('Background tasks'), { target: { value: 'all' } });
  fireEvent.click(screen.getByLabelText('Show in new voice calls'));
  fireEvent.click(screen.getByLabelText('Personalize AI reactions'));
  fireEvent.click(screen.getByLabelText('Lively'));
  await waitFor(() => expect(preview.mount).toHaveBeenCalledOnce());

  fireEvent.click(master());
  expect(preview.mount.mock.calls[0][2].aborted).toBe(true);
  expect(screen.queryByRole('region', { name: 'Local preview' })).not.toBeInTheDocument();
  expect(screen.queryByLabelText('Text chats')).not.toBeInTheDocument();
  expect(screen.queryByLabelText('Show in new voice calls')).not.toBeInTheDocument();
  expect(screen.queryByLabelText('Background tasks')).not.toBeInTheDocument();
  view.unmount();

  const afterReload = render(panel('owner'));
  expect(master()).not.toBeChecked();
  expect(master()).toHaveAccessibleDescription(/No companion requests/);
  expect(afterReload.container.querySelector('canvas, img')).toBeNull();
  expect(preview.mount).toHaveBeenCalledOnce();
  afterReload.rerender(panel('other'));
  expect(master()).toBeChecked();
  expect(screen.getByLabelText('Text chats')).toHaveValue('off');
  await waitFor(() => expect(preview.mount).toHaveBeenCalledTimes(2));
  afterReload.rerender(panel('owner'));
  expect(master()).not.toBeChecked();
  expect(preview.mount.mock.calls[1][2].aborted).toBe(true);
  fireEvent.click(master());
  expect(screen.getByLabelText('Text chats')).toHaveValue('expressive');
  expect(screen.getByLabelText('Background tasks')).toHaveValue('all');
  expect(screen.getByLabelText('Show in new voice calls')).toBeChecked();
  expect(screen.getByLabelText('Personalize AI reactions')).toBeChecked();
  expect(screen.getByLabelText('Lively')).toBeChecked();
  await waitFor(() => expect(preview.mount).toHaveBeenCalledTimes(3));
});

it('preserves owner-specific call opt-ins until withdrawn without enabling new uses', () => {
  localStorage.setItem('userSettings', JSON.stringify({
    voiceCompanionAutoFor: 'owner', voiceCompanionPersonalizeFor: 'owner', voiceCompanionStyle: 'calm',
  }));
  const view = render(panel('owner'));
  expect(screen.getByLabelText('Show in new voice calls')).toBeChecked();
  expect(screen.getByLabelText('Personalize AI reactions')).toBeChecked();
  expect(screen.getByLabelText('Calm')).toBeChecked();
  expect(screen.getByLabelText('Text chats')).toHaveValue('off');
  expect(screen.getByLabelText('Background tasks')).toHaveValue('off');
  fireEvent.click(screen.getByRole('button', { name: 'Reset to defaults' }));
  view.unmount();
  render(panel('owner'));
  expect(screen.getByLabelText('Show in new voice calls')).not.toBeChecked();
  expect(screen.getByLabelText('Personalize AI reactions')).not.toBeChecked();
  expect(JSON.parse(localStorage.getItem('userSettings')!)).not.toHaveProperty('voiceCompanionPersonalizeFor');
});

it('replays local examples on one rig after the worker is ready, and disposes it on stop', async () => {
  const view = render(panel('owner'));
  await waitFor(() => expect(preview.mount).toHaveBeenCalledOnce());
  const [canvas, , signal, , tick] = preview.mount.mock.calls[0];
  tick();
  expect(preview.play).not.toHaveBeenCalled();
  canvas.dataset.phase = 'idle';
  tick();
  tick();
  expect(preview.play).toHaveBeenCalledOnce();
  expect(preview.play).toHaveBeenCalledWith(expect.objectContaining({ style: 'balanced' }));
  fireEvent.click(screen.getByLabelText('Lively'));
  tick();
  expect(preview.play).toHaveBeenLastCalledWith(expect.objectContaining({ gesture: 'jump', style: 'lively' }));
  fireEvent.click(screen.getByRole('button', { name: 'Replay' }));
  tick();
  expect(preview.play).toHaveBeenCalledTimes(3);
  expect(preview.mount).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole('button', { name: 'Stop preview' }));
  expect(signal.aborted).toBe(true);
  expect(view.container.querySelector('canvas')).toBeNull();
});

it('leaves the renderer to the active call and honors both reduced-motion settings', async () => {
  preview.call = true;
  const view = render(panel('owner'));
  expect(screen.getByText(/paused during your call/)).toBeVisible();
  fireEvent.click(screen.getByLabelText('Always show a still image'));
  preview.call = false;
  view.rerender(panel('owner'));
  expect(screen.getByText('Still image selected.')).toBeVisible();
  view.unmount();
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  render(panel('other'));
  expect(screen.getByText(/device prefers reduced motion/)).toBeVisible();
  await Promise.resolve();
  expect(preview.mount).not.toHaveBeenCalled();
});

it('falls back to a still image when graphics are unavailable', async () => {
  preview.mount.mockImplementationOnce(() => { throw new Error('unsupported renderer'); });
  const view = render(panel('owner'));
  expect(await screen.findByText(/3D preview unavailable/)).toBeVisible();
  expect(view.container.querySelector('canvas')).toBeNull();
});
