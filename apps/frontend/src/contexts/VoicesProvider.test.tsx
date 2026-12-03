import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import useVoices from '../hooks/useVoices';
import { VoicesProvider } from './VoicesProivder';

const voiceService = vi.hoisted(() => ({ listVoices: vi.fn() }));
const { listVoices } = voiceService;

vi.mock('../hooks/useServices', () => ({
  useServices: () => ({ voiceService }),
}));

const Probe = () => {
  const { currentVoice, voices, setCurrentVoice, refreshVoices } = useVoices();
  return (
    <>
      <div data-testid="current-voice">{currentVoice?.name ?? 'none'}</div>
      <button onClick={() => void refreshVoices?.()}>Refresh voices</button>
      <div data-testid="voice-count">{voices.length}</div>
      <button type="button" onClick={() => setCurrentVoice(voices[1] ?? null)}>
        Select second voice
      </button>
    </>
  );
};

describe('VoicesProvider', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    listVoices.mockResolvedValue({
      platforms: [
        {
          name: 'openai',
          voices: [
            { name: 'alloy', gender: 'neutral', language: 'en' },
            { name: 'verse', gender: 'neutral', language: 'en' },
          ],
        },
      ],
    });
  });

  it('loads and types platform voices once without refetching on selection', async () => {
    render(
      <VoicesProvider>
        <Probe />
      </VoicesProvider>,
    );

    await waitFor(() => expect(screen.getByTestId('voice-count')).toHaveTextContent('2'));
    expect(screen.getByTestId('current-voice')).toHaveTextContent('alloy');
    expect(listVoices).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Select second voice' }));

    await waitFor(() => expect(screen.getByTestId('current-voice')).toHaveTextContent('verse'));
    expect(listVoices).toHaveBeenCalledTimes(1);
  });
  it('refreshes newly created voices without replacing an explicit selection', async () => {
    render(
      <VoicesProvider>
        <Probe />
      </VoicesProvider>,
    );
    await waitFor(() => expect(screen.getByTestId('voice-count')).toHaveTextContent('2'));
    fireEvent.click(screen.getByRole('button', { name: 'Select second voice' }));
    listVoices.mockResolvedValue({
      platforms: [
        { name: 'elevenlabs', voices: [{ name: 'Personal', language: 'en', gender: 'unknown' }] },
      ],
    });

    fireEvent.click(screen.getByRole('button', { name: 'Refresh voices' }));

    await waitFor(() => expect(screen.getByTestId('voice-count')).toHaveTextContent('1'));
    expect(screen.getByTestId('current-voice')).toHaveTextContent('verse');
  });
});
