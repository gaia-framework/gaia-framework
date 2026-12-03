import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AudioProvider } from '../../contexts/AudioProvider';
import { DEFAULT_VOLUME } from '../../contexts/AudioContext';
import VolumeSlider from './VolumeSlider';

describe('Playback volume preference', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => { cleanup(); vi.restoreAllMocks(); });
  const setup = () => render(<AudioProvider><VolumeSlider /></AudioProvider>);

  it('preserves saved volume, updates immediately, and persists across remounts', () => {
    localStorage.setItem('volume', '0.35');
    const view = setup();
    const slider = screen.getByRole('slider', { name: 'Playback volume' });
    expect(slider).toHaveValue('35');
    fireEvent.change(slider, { target: { value: '72' } });
    expect(slider).toHaveValue('72');
    expect(slider).toHaveAttribute('aria-valuetext', '72%');
    expect(localStorage.getItem('volume')).toBe('0.72');
    view.unmount();
    setup();
    expect(screen.getByRole('slider')).toHaveValue('72');
  });

  it('supports mute and full volume with accessible labels', () => {
    setup();
    const slider = screen.getByRole('slider', { name: 'Playback volume' });
    expect(slider).toHaveAccessibleDescription(/read-aloud speech and saved voice recordings/);
    fireEvent.change(slider, { target: { value: '0' } });
    expect(slider).toHaveAttribute('aria-valuetext', 'Muted');
    expect(localStorage.getItem('volume')).toBe('0');
    fireEvent.change(slider, { target: { value: '100' } });
    expect(slider).toHaveAttribute('aria-valuetext', '100%');
    expect(localStorage.getItem('volume')).toBe('1');
  });

  it.each([
    ['broken-json', DEFAULT_VOLUME], ['null', DEFAULT_VOLUME], ['"loud"', DEFAULT_VOLUME],
    ['{}', DEFAULT_VOLUME], ['2', 1], ['-1', 0], ['0', 0],
  ])('safely reads saved volume %s', (stored, expected) => {
    localStorage.setItem('volume', stored);
    setup();
    expect(screen.getByRole('slider')).toHaveValue(String(expected * 100));
  });

  it('still adjusts playback when browser storage is unavailable', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
    setup();
    const slider = screen.getByRole('slider');
    expect(slider).toHaveValue(String(DEFAULT_VOLUME * 100));
    fireEvent.change(slider, { target: { value: '80' } });
    expect(slider).toHaveValue('80');
  });
});
