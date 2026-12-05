import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import CloneVoiceModal from './CloneVoiceModal';

const themeState = vi.hoisted(() => ({ theme: 'dark', isStarting: false }));
vi.mock('../../hooks/useTheme', () => ({ useTheme: () => themeState }));
vi.mock('../../hooks/audio/useAudioRecorder', () => ({
  useAudioRecorder: () => ({
    isRecording: false,
    isStarting: themeState.isStarting,
    isPaused: false,
    recordingDuration: 0,
    audioURL: null,
    audioBlob: new Blob(['recorded sample'], { type: 'audio/webm;codecs=opus' }),
    startRecording: vi.fn(),
    stopRecording: vi.fn(),
    pauseRecording: vi.fn(),
    resumeRecording: vi.fn(),
  }),
}));

afterEach(() => {
  cleanup();
  themeState.isStarting = false;
});

describe('Clone voice dialog', () => {
  it.each(['dark', 'light'])('uses the %s theme inside the modal portal', (theme) => {
    themeState.theme = theme;

    render(<CloneVoiceModal show onHide={vi.fn()} onSave={vi.fn()} loading={false} />);

    expect(screen.getByRole('dialog').querySelector('.modal-dialog')).toHaveClass(
      `clone-voice-modal--${theme}`,
    );
  });

  it('requires consent and uses the selected upload rather than an earlier recording', () => {
    const save = vi.fn();
    render(<CloneVoiceModal show onHide={vi.fn()} onSave={save} loading={false} />);
    const file = new File(['uploaded sample'], 'mine.mp3', { type: 'audio/mpeg' });
    fireEvent.change(screen.getByLabelText('Voice name'), { target: { value: 'Personal' } });
    fireEvent.change(screen.getByLabelText(/Audio sample/), { target: { files: [file] } });

    expect(screen.getByRole('button', { name: 'Create voice' })).toBeDisabled();
    fireEvent.click(screen.getByLabelText(/This is my voice/));
    fireEvent.click(screen.getByRole('button', { name: 'Create voice' }));

    expect(save).toHaveBeenCalledWith('Personal', '', undefined, 'elevenlabs', file);
  });

  it('submits the selected MiniMax provider only after consent', () => {
    const save = vi.fn();
    render(
      <CloneVoiceModal
        show
        onHide={vi.fn()}
        onSave={save}
        providers={['elevenlabs', 'minimax']}
        loading={false}
      />,
    );
    fireEvent.change(screen.getByLabelText('Provider'), { target: { value: 'minimax' } });
    expect(screen.getByText(/Samples are sent to MiniMax/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Voice name'), { target: { value: 'Synthetic' } });
    const file = new File(['synthetic fixture'], 'sample.wav', { type: 'audio/wav' });
    fireEvent.change(screen.getByLabelText(/Audio sample/), { target: { files: [file] } });
    expect(screen.getByRole('button', { name: 'Create voice' })).toBeDisabled();
    fireEvent.click(screen.getByLabelText(/This is my voice/));
    fireEvent.click(screen.getByRole('button', { name: 'Create voice' }));
    expect(save).toHaveBeenCalledWith('Synthetic', '', undefined, 'minimax', file);
  });

  it('blocks source changes and saving an old sample while microphone permission is pending', () => {
    const save = vi.fn();
    const { rerender } = render(
      <CloneVoiceModal show onHide={vi.fn()} onSave={save} loading={false} />,
    );
    fireEvent.change(screen.getByLabelText('Voice name'), { target: { value: 'Personal' } });
    fireEvent.click(screen.getByLabelText('Record with microphone'));
    fireEvent.click(screen.getByLabelText(/This is my voice/));
    expect(screen.getByRole('button', { name: 'Create voice' })).toBeEnabled();

    themeState.isStarting = true;
    rerender(<CloneVoiceModal show onHide={vi.fn()} onSave={save} loading={false} />);

    expect(screen.getByLabelText('Upload a recording')).toBeDisabled();
    expect(screen.getByLabelText('Record with microphone')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Waiting for microphone…' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Create voice' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Create voice' }));
    expect(save).not.toHaveBeenCalled();

    themeState.isStarting = false;
    rerender(<CloneVoiceModal show onHide={vi.fn()} onSave={save} loading={false} />);

    expect(screen.getByLabelText('Upload a recording')).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Create voice' })).toBeEnabled();
  });

  it('preserves recorded WebM format and shows recoverable failures inside the dialog', () => {
    const save = vi.fn();
    render(
      <CloneVoiceModal
        show
        onHide={vi.fn()}
        onSave={save}
        loading={false}
        error="Could not create voice"
      />,
    );
    fireEvent.change(screen.getByLabelText('Voice name'), { target: { value: 'Personal' } });
    fireEvent.click(screen.getByLabelText('Record with microphone'));
    fireEvent.click(screen.getByLabelText(/This is my voice/));

    fireEvent.click(screen.getByRole('button', { name: 'Create voice' }));

    const file = save.mock.calls[0][4] as File;
    expect(file.name).toBe('voice-sample.webm');
    expect(file.type).toBe('audio/webm;codecs=opus');
    expect(screen.getByRole('alert')).toHaveTextContent('Could not create voice');
  });
});
