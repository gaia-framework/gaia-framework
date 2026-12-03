import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import type { VoiceRecordingSegment } from '@gaia-framework/browser-sdk';
import { VoiceRecordingCollection } from './VoiceRecordingCollection';
import { voiceCallCoordinator } from '../../../services/voice/VoiceCallCoordinator';
import { toast } from 'react-toastify';

const services = vi.hoisted(() => ({ getRecordings: vi.fn(), exportRecordings: vi.fn() }));
vi.mock('../../../hooks/useServices', () => ({ useServices: () => ({ realtimeService: services }) }));
const segments: VoiceRecordingSegment[] = [1, 2].map(index => ({ id: `segment-${index}`, sessionId: 'call', epoch: index, index: 0,
  kind: 'full_call', status: 'available', startMs: 100, endMs: 200, sampleRate: 24000, channels: 2,
  timing: 'gaia_monotonic', outputProvenance: 'generated', gaps: [], mediaId: `media-${index}`,
  media: { type: 'audio', mediaId: `media-${index}`, url: `https://media.test/${index}.wav`, urlExpiresAt: '' } }));

describe('recording collections', () => {
  beforeEach(() => {
    services.getRecordings.mockReset().mockResolvedValue({ recordings: segments }); services.exportRecordings.mockReset().mockResolvedValue(undefined);
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
  });
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  it('refreshes media access for every sequential segment and stops after the final segment', async () => {
    render(<VoiceRecordingCollection sessionId="call" kind="full_call" segments={segments.toReversed()} active={false} />);
    fireEvent.click(screen.getByRole('button', { name: 'Play all full call' }));
    const audio = screen.getByLabelText('Full call playlist');
    expect(audio).not.toHaveAttribute('crossorigin');
    await waitFor(() => expect(audio.getAttribute('src')).toBe('https://media.test/1.wav'));
    fireEvent.ended(audio);
    await waitFor(() => expect(audio.getAttribute('src')).toBe('https://media.test/2.wav'));
    expect(services.getRecordings).toHaveBeenCalledTimes(2);
    fireEvent.ended(audio);
    expect(screen.getByRole('button', { name: 'Play all full call' })).toBeTruthy();
  });
  it('discards a late URL resolution after stop or session replacement', async () => {
    let resolve!: (value: unknown) => void;
    services.getRecordings.mockImplementation(() => new Promise(done => { resolve = done; }));
    const view = render(<VoiceRecordingCollection sessionId="call" kind="full_call" segments={segments} active={false} />);
    fireEvent.click(screen.getByRole('button', { name: 'Play all full call' }));
    view.rerender(<VoiceRecordingCollection sessionId="new-call" kind="full_call" segments={segments} active={false} />);
    await act(async () => resolve({ recordings: segments }));
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
  });
  it('a newly started call stops the playlist and prevents saved audio from entering its microphone', async () => {
    render(<VoiceRecordingCollection sessionId="call" kind="full_call" segments={segments} active={false} />);
    fireEvent.click(screen.getByRole('button', { name: 'Play all full call' }));
    await waitFor(() => expect(HTMLMediaElement.prototype.play).toHaveBeenCalledOnce());
    const owner = {};
    const notice = vi.spyOn(toast, 'info').mockReturnValue('notice');
    try {
      act(() => voiceCallCoordinator.acquire(owner, () => {}));
      expect(screen.getByRole('button', { name: 'Play all full call' })).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Play all full call' }));
      expect(notice).toHaveBeenCalledWith('End the active voice call before playing message audio.', { toastId: 'voice-playback-active-call', autoClose: 4000 });
      expect(screen.queryByRole('alert')).toBeNull();
      expect(HTMLMediaElement.prototype.play).toHaveBeenCalledOnce();
    } finally { voiceCallCoordinator.release(owner); }
  });
  it('streams an export into the selected file and propagates cancellation on navigation', async () => {
    let finish!: () => void;
    services.exportRecordings.mockImplementation(() => new Promise<void>(resolve => { finish = resolve; }));
    const stream = new WritableStream<Uint8Array>();
    const picker = vi.fn().mockResolvedValue({ createWritable: async () => stream });
    vi.stubGlobal('showSaveFilePicker', picker);
    const view = render(<VoiceRecordingCollection sessionId="call" kind="full_call" segments={segments} active={false} />);
    fireEvent.click(screen.getByRole('button', { name: 'Export full call' }));
    await waitFor(() => expect(services.exportRecordings).toHaveBeenCalledOnce());
    const signal = services.exportRecordings.mock.calls[0][3] as AbortSignal;
    expect(services.exportRecordings.mock.calls[0].slice(0, 3)).toEqual(['call', 'full_call', stream]);
    view.unmount(); expect(signal.aborted).toBe(true);
    await act(async () => finish());
  });
});
