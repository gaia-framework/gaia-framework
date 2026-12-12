import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import AudioAttachmentRecorder from './AudioAttachmentRecorder';

vi.mock('../../../hooks/useTheme', () => ({ useTheme: () => ({ theme: 'dark' }) }));

class Recorder {
  state = 'inactive';
  mimeType = 'audio/webm;codecs=opus';
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;

  constructor(public stream: MediaStream) {}

  start() { this.state = 'recording'; }
  pause() { this.state = 'paused'; }
  resume() { this.state = 'recording'; }

  stop() {
    this.state = 'inactive';
    this.ondataavailable?.({ data: new Blob(['sample']) });
    this.onstop?.();
  }
}

describe('audio attachment recorder', () => {
  const stop = vi.fn();
  const getUserMedia = vi.fn();
  const originalDevices = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');

  beforeEach(() => {
    vi.stubGlobal('MediaRecorder', Recorder);
    getUserMedia.mockResolvedValue({ getTracks: () => [{ stop }] });
    Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia }, configurable: true });
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:review');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    if (originalDevices) Object.defineProperty(navigator, 'mediaDevices', originalDevices);
    else Reflect.deleteProperty(navigator, 'mediaDevices');
  });

  it('keeps the recording timer within the model duration cap', async () => {
    render(<AudioAttachmentRecorder append={vi.fn()} disabled={false} limit={120} maxDuration={45} />);
    fireEvent.click(screen.getByRole('button', { name: 'Record audio' }));
    expect(await screen.findByRole('timer')).toHaveTextContent('/ 0:45');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(stop).toHaveBeenCalled();
  });

  it('waits for an explicit recording and a separate attachment confirmation', async () => {
    const append = vi.fn().mockResolvedValue(true);
    render(<AudioAttachmentRecorder disabled={false} append={append} />);
    expect(getUserMedia).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Record audio' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Pause' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Resume' }));
    fireEvent.click(screen.getByRole('button', { name: 'Finish' }));
    expect(await screen.findByLabelText('Preview recording')).toHaveAttribute('src', 'blob:review');
    expect(stop).toHaveBeenCalled();
    expect(append).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Attach audio' }));
    expect(append).toHaveBeenCalledWith([expect.objectContaining({ name: 'Recording.webm', type: 'audio/webm' })]);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('stops the microphone without attaching a partial clip on cancel', async () => {
    const append = vi.fn();
    render(<AudioAttachmentRecorder disabled={false} append={append} />);
    fireEvent.click(screen.getByRole('button', { name: 'Record audio' }));
    await screen.findByRole('button', { name: 'Finish' });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(stop).toHaveBeenCalled();
    expect(append).not.toHaveBeenCalled();
  });
});
