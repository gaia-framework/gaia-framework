import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import SpeechSettings from './SpeechSettings';
import { AudioProvider } from '../../../contexts/AudioProvider';

const catalog = vi.hoisted(() => ({ voices: [], currentVoice: undefined, loadingVoices: true }));
vi.mock('../../../hooks/useVoices', () => ({ default: () => catalog }));
vi.mock('../../../hooks/useSettings', () => ({ useSettings: () => ({ settings: {}, setSettings: vi.fn() }) }));
vi.mock('../../../hooks/useTheme', () => ({ useTheme: () => ({ theme: 'dark' }) }));
vi.mock('../../../hooks/useServices', () => ({ useServices: () => ({}) }));
vi.mock('../TestVoiceModal', () => ({ default: () => null }));

describe('Speech settings', () => {
  it('keeps playback volume available even before provider voices finish loading', () => {
    render(<AudioProvider><SpeechSettings /></AudioProvider>);
    expect(screen.getByRole('slider', { name: 'Playback volume' })).toBeVisible();
    expect(screen.getByRole('status')).toHaveTextContent('Loading');
    expect(screen.queryByText('Test Speech')).not.toBeInTheDocument();
  });

  it('shows an empty state when the catalog finishes without voices', () => {
    catalog.loadingVoices = false;
    try {
      render(<AudioProvider><SpeechSettings /></AudioProvider>);
      expect(screen.getByRole('status')).toHaveTextContent('No speech voices are available');
      expect(screen.getByRole('slider', { name: 'Playback volume' })).toBeVisible();
    } finally {
      catalog.loadingVoices = true;
    }
  });
});
