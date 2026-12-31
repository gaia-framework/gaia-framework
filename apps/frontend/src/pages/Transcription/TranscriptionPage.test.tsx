import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { TranscriptionCapabilities } from '@gaia-framework/browser-sdk';
import { FileTranscription } from './FileTranscription';
import { LiveTranscription } from './LiveTranscription';
import TranscriptionPage from './TranscriptionPage';
import { TranscriptActions, TranscriptPanel, TranscriptionContextControls } from './TranscriptionControls';

const mocks = vi.hoisted(() => ({ transcriptionCapabilities: vi.fn(), transcribe: vi.fn(), streamTranscription: vi.fn(), start: vi.fn(), stop: vi.fn(), commit: vi.fn(), cancel: vi.fn(), liveActive: false, liveStatus: 'Disconnected', elapsed: 0, input: { level: 0, samples: 0, hasSignal: false } }));
vi.mock('../../hooks/useServices', () => ({ useServices: () => ({ speechService: mocks }) }));
vi.mock('../../hooks/useLiveTranscription', () => ({ useLiveTranscription: () => ({
  status: mocks.liveStatus, items: [], events: [], elapsed: mocks.elapsed, input: mocks.input, active: mocks.liveActive, start: mocks.start, stop: mocks.stop, commit: mocks.commit, cancel: mocks.cancel,
}) }));
const capabilities: TranscriptionCapabilities = {
  defaults: { file: 'openai/gpt-transcribe', live: 'openai/gpt-live-transcribe' },
  limits: { sessionMs: 900000, idleMs: 120000, finalizationMs: 30000, maxFrameBytes: 65536 },
  providers: [{ id: 'openai', configured: true, access: 'unverified', models: [
    { id: 'openai/gpt-transcribe', providerModel: 'gpt-transcribe', displayName: 'GPT Transcribe', modes: ['file', 'file-stream', 'live'], settings: ['prompt', 'keywords', 'languages'], formats: ['wav'], maxUploadBytes: 1024, turnDetections: ['server_vad', 'manual'], liveBehavior: 'committed-turn' },
    { id: 'openai/whisper-1', providerModel: 'whisper-1', displayName: 'Whisper', modes: ['file'], settings: ['prompt', 'languages'], languageHintMode: 'single', formats: ['wav'], maxUploadBytes: 1024 },
    { id: 'openai/gpt-live-transcribe', providerModel: 'gpt-live-transcribe', displayName: 'GPT Live Transcribe', modes: ['live'], settings: ['prompt', 'keywords', 'languages'], formats: [], delays: ['minimal', 'low', 'medium', 'high', 'xhigh'], turnDetections: ['manual'] },
  ] }],
};

describe('transcription page controls', () => {
  const metaModel = { id: 'meta/muse-voice-transcribe-1.0', providerModel: 'muse-voice-transcribe-1.0', displayName: 'Muse Voice Transcribe', modes: ['file' as const, 'file-stream' as const, 'live' as const], settings: ['keywords' as const, 'languages' as const, 'diarization' as const, 'timestamps' as const], formats: ['wav'], timestampGranularity: 'turn' as const, turnDetections: ['server_vad' as const], supportedLanguages: [{ code: 'en', name: 'English' }] };
  beforeEach(() => { localStorage.clear(); vi.clearAllMocks(); mocks.liveActive = false; mocks.liveStatus = 'Disconnected'; mocks.elapsed = 0; mocks.input = { level: 0, samples: 0, hasSignal: false }; });
  afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
  it('replaces unusable controls with a retry when no transcription provider is configured', async () => {
    mocks.transcriptionCapabilities
      .mockResolvedValueOnce({ ...capabilities, providers: [{ ...capabilities.providers[0], configured: false }] })
      .mockResolvedValueOnce(capabilities);
    render(<TranscriptionPage />);
    expect(await screen.findByText('No file or live transcription models are available.')).toBeVisible();
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.queryByText(/up to 0 MB/)).toBeNull();
    expect(screen.queryByRole('button', { name: /Record audio/ })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    expect(await screen.findByLabelText('Model')).toHaveValue('openai/gpt-transcribe');
  });

  it('opens the available live mode after a failed request and keeps unsupported file controls hidden', async () => {
    mocks.transcriptionCapabilities
      .mockRejectedValueOnce(new Error('Connection lost'))
      .mockResolvedValueOnce({
        ...capabilities,
        providers: [{ ...capabilities.providers[0], models: [capabilities.providers[0].models[2]] }],
      });
    render(<TranscriptionPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(await screen.findByLabelText('Transcription model')).toHaveValue('openai/gpt-live-transcribe');
    expect(screen.getByRole('tab', { name: 'File' })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.queryByLabelText('Upload or drop an audio file')).toBeNull();
  });

  it('does not silently select an unrelated provider when a server default is missing', () => {
    render(<FileTranscription capabilities={{ ...capabilities, defaults: {} }} />);
    expect(screen.getByLabelText('Provider')).toHaveValue('');
    expect(screen.getByLabelText('Model')).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Provider'), { target: { value: 'openai' } });
    expect(screen.getByLabelText('Model')).toHaveValue('openai/gpt-transcribe');
  });

  it('routes identically named Gemini Live models to the selected provider', async () => {
    const model = 'gemini-3.5-transcribe-live';

    const both: TranscriptionCapabilities = {
      ...capabilities,
      providers: ['google', 'vertex'].map(provider => ({
        id: provider, configured: true, access: 'unverified',
        models: [{ id: `${provider}/${model}`, providerModel: model, displayName: 'Gemini Live',
          modes: ['live'], settings: [], formats: [], turnDetections: ['manual'] }],
      })),
      defaults: { live: `google/${model}` },
    };
    render(<LiveTranscription capabilities={both} />);

    expect(screen.getByRole('option', { name: 'Google Gemini · Gemini Live' })).toHaveValue(`google/${model}`);
    expect(screen.getByRole('option', { name: 'Vertex AI · Gemini Live' })).toHaveValue(`vertex/${model}`);
    fireEvent.change(screen.getByLabelText('Transcription model'), { target: { value: `vertex/${model}` } });
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));

    await waitFor(() => expect(mocks.start).toHaveBeenCalledWith(expect.objectContaining({ model: `vertex/${model}` }), undefined));
  });
  it('allows Meta vocabulary with speaker/turn annotations and hides unsupported controls', () => {
    render(<TranscriptionContextControls model={metaModel} value={{ keywords: ['Gaia'], diarization: true, timestamps: true }} change={vi.fn()} disabled={false} />);
    expect(screen.getByLabelText('Keywords (comma-separated)')).toBeEnabled();
    expect(screen.getByLabelText('Identify speakers')).toBeEnabled();
    expect(screen.getByLabelText('Include turn timestamps')).toBeEnabled();
    expect(screen.queryByLabelText('Include word timestamps')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Context (optional)')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Transcript style')).not.toBeInTheDocument();
  });
  it('renders Meta cumulative snapshots without duplicated text and preserves annotations', async () => {
    const metaCapabilities: TranscriptionCapabilities = { ...capabilities, defaults: { file: metaModel.id, live: metaModel.id }, providers: [{ id: 'meta', configured: true, access: 'unverified', models: [metaModel] }] };
    mocks.streamTranscription.mockImplementation(async function* () {
      yield { type: 'transcript.snapshot', result: { text: 'He' } };
      yield { type: 'transcript.snapshot', result: { text: 'Hello' } };
      yield { type: 'transcript.completed', result: { text: 'Hello', segments: [{ id: 't1', text: 'Hello', speaker: 'A', startSeconds: 0, endSeconds: 1 }] } };
    });
    render(<FileTranscription capabilities={metaCapabilities} />);
    fireEvent.change(screen.getByLabelText('Output'), { target: { value: 'stream' } });
    fireEvent.change(screen.getByLabelText('Upload or drop an audio file'), { target: { files: [new File(['audio'], 'test.wav')] } });
    fireEvent.click(screen.getByRole('button', { name: 'Transcribe' }));
    await screen.findByText('[0.00–1.00s] Speaker A: Hello');
    expect(screen.queryByText('HeHello')).not.toBeInTheDocument();
    expect(localStorage).toHaveLength(0);
  });
  it('shows a conservative input hint and stops the meter when capture stops', () => {
    mocks.liveStatus = 'Listening'; mocks.liveActive = true; mocks.elapsed = 6;
    const page = render(<LiveTranscription capabilities={capabilities} />);
    expect(screen.getByText(/No audio signal detected yet/)).toBeInTheDocument();
    mocks.input = { level: 45, samples: 24000, hasSignal: true };
    page.rerender(<LiveTranscription capabilities={capabilities} />);
    expect(screen.queryByText(/No audio signal detected yet/)).not.toBeInTheDocument();
    expect(screen.getByRole('meter')).toHaveAttribute('value', '45');
    mocks.liveStatus = 'Completed'; mocks.liveActive = false;
    page.rerender(<LiveTranscription capabilities={capabilities} />);
    expect(screen.getByRole('meter')).toHaveAttribute('value', '0');
  });
  it('visibly enables required timestamps when requesting Google speaker labels', () => {
    const change = vi.fn();
    const model = { id: 'google/gemini-3.5-transcribe', providerModel: 'gemini-3.5-transcribe', displayName: 'Gemini', modes: ['file' as const], settings: ['diarization' as const, 'timestamps' as const], formats: ['wav'], diarizationRequiresTimestamps: true };
    const page = render(<TranscriptionContextControls model={model} value={{}} change={change} disabled={false} />);
    fireEvent.click(screen.getByLabelText('Identify speakers'));
    expect(change).toHaveBeenCalledWith({ diarization: true, timestamps: true });
    page.rerender(<TranscriptionContextControls model={model} value={{ diarization: true, timestamps: true }} change={change} disabled={false} />);
    expect(screen.getByLabelText('Include word timestamps')).toBeChecked();
    expect(screen.getByLabelText('Include word timestamps')).toBeDisabled();
    expect(screen.getByText(/Selecting speakers also enables timestamps/)).toBeInTheDocument();
  });
  it('gates Google settings and forwards annotations without leaking choices to OpenAI', async () => {
    const googleCapabilities: TranscriptionCapabilities = { ...capabilities, providers: [...capabilities.providers, { id: 'google', configured: true, access: 'unverified', models: [{ id: 'google/gemini-3.5-transcribe', providerModel: 'gemini-3.5-transcribe', displayName: 'Gemini 3.5 Transcribe', modes: ['file'], settings: ['keywords', 'languages', 'mode', 'diarization', 'timestamps'], languageHintFormat: 'bcp47', annotationExcludesKeywords: true, maxKeywords: 1000, formats: ['wav'], maxUploadBytes: 1024 }] }] };
    mocks.transcribe.mockResolvedValue({ text: 'Hello', words: [{ text: 'Hello', speaker: 'speaker_1', startSeconds: 0.1 }] });
    render(<FileTranscription capabilities={googleCapabilities} />);
    fireEvent.change(screen.getByLabelText('Provider'), { target: { value: 'google' } });
    expect(screen.queryByLabelText('Context (optional)')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Output')).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Transcript style'), { target: { value: 'smart' } });
    expect(screen.getByLabelText('Identify speakers')).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Transcript style'), { target: { value: 'verbatim' } });
    fireEvent.click(screen.getByLabelText('Identify speakers'));
    fireEvent.click(screen.getByLabelText('Include word timestamps'));
    expect(screen.getByLabelText('Keywords (comma-separated)')).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Upload or drop an audio file'), { target: { files: [new File(['audio'], 'test.wav')] } });
    fireEvent.click(screen.getByRole('button', { name: 'Transcribe' }));
    await waitFor(() => expect(mocks.transcribe).toHaveBeenCalledWith(expect.any(File), expect.objectContaining({ model: 'google/gemini-3.5-transcribe', mode: 'verbatim', diarization: true, timestamps: true })));
    await screen.findByText('speaker_1');
    expect(screen.getByText('Times are in seconds from the start of the recording.')).toBeVisible();
    fireEvent.click(screen.getByLabelText('Show word timings'));
    expect(screen.queryByText('Times are in seconds from the start of the recording.')).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Provider'), { target: { value: 'openai' } });
    expect(screen.queryByLabelText('Transcript style')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Keywords (comma-separated)')).toBeEnabled();
  });
  it.each(['Identify speakers', 'Include turn timestamps'])(
    'uses completed output when the model requires it for %s and restores the streamed choice afterward',
    async (annotation) => {
      const model = { ...metaModel, id: 'fixture/transcribe', annotationsRequireCompletedFile: true };
      const fixture: TranscriptionCapabilities = {
        ...capabilities,
        defaults: { file: model.id },
        providers: [{ id: 'fixture', configured: true, access: 'unverified', models: [model] }],
      };
      mocks.transcribe.mockResolvedValue({ text: 'Annotated transcript' });
      render(<FileTranscription capabilities={fixture} />);
      const output = screen.getByLabelText('Output');
      fireEvent.change(output, { target: { value: 'stream' } });
      fireEvent.click(screen.getByLabelText(annotation));
      expect(output).toBeDisabled();
      expect(output).toHaveValue('final');
      expect(output).toHaveAccessibleDescription(/completed file output/);

      const file = new File(['audio'], 'test.wav');
      fireEvent.change(screen.getByLabelText('Upload or drop an audio file'), {
        target: { files: [file] },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Transcribe' }));
      await screen.findByText('Annotated transcript');
      expect(mocks.transcribe).toHaveBeenCalledWith(
        file,
        expect.objectContaining({ model: model.id }),
      );
      expect(mocks.streamTranscription).not.toHaveBeenCalled();

      fireEvent.click(screen.getByLabelText(annotation));
      expect(output).toBeEnabled();
      expect(output).toHaveValue('stream');
    },
  );

  it('keeps streamed output available for annotations when the constraint is omitted', async () => {
    const fixture: TranscriptionCapabilities = {
      ...capabilities,
      defaults: { file: metaModel.id },
      providers: [{ id: 'meta', configured: true, access: 'unverified', models: [metaModel] }],
    };
    mocks.streamTranscription.mockImplementation(async function* () {
      yield { type: 'transcript.completed', result: { text: 'Streamed transcript' } };
    });
    render(<FileTranscription capabilities={fixture} />);
    const output = screen.getByLabelText('Output');
    fireEvent.change(output, { target: { value: 'stream' } });
    fireEvent.click(screen.getByLabelText('Identify speakers'));
    expect(output).toBeEnabled();
    expect(output).toHaveValue('stream');
    const file = new File(['audio'], 'test.wav');
    fireEvent.change(screen.getByLabelText('Upload or drop an audio file'), {
      target: { files: [file] },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Transcribe' }));
    await screen.findByText('Streamed transcript');
    expect(mocks.streamTranscription).toHaveBeenCalledWith(
      file,
      expect.objectContaining({ model: metaModel.id, diarization: true }),
    );
    expect(mocks.transcribe).not.toHaveBeenCalled();
  });

  it('prefers the new file model, preserves saved choices, and gates unsupported settings', () => {
    const page = render(<FileTranscription capabilities={capabilities} />);
    expect(screen.getByLabelText('Model')).toHaveValue('openai/gpt-transcribe');
    fireEvent.change(screen.getByLabelText('Model'), { target: { value: 'openai/whisper-1' } });
    expect(screen.queryByLabelText('Output')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Keywords (comma-separated)')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Language hint (one code)')).toBeInTheDocument();
    page.unmount(); render(<FileTranscription capabilities={capabilities} />);
    expect(screen.getByLabelText('Model')).toHaveValue('openai/whisper-1');
  });
  it('forwards structured context and file metadata and does not store transcripts', async () => {
    mocks.transcribe.mockResolvedValue({ text: 'Synthetic test', languages: [{ code: 'en' }] });
    render(<FileTranscription capabilities={capabilities} />);
    const file = new File(['audio'], 'test.wav', { type: 'audio/wav' });
    fireEvent.change(screen.getByLabelText('Upload or drop an audio file'), { target: { files: [file] } });
    fireEvent.change(screen.getByLabelText('Keywords (comma-separated)'), { target: { value: ' robot, books ' } });
    fireEvent.change(screen.getByLabelText('Language hints (comma-separated codes)'), { target: { value: 'en, fr' } });
    fireEvent.click(screen.getByRole('button', { name: 'Transcribe' }));
    await screen.findByText('Synthetic test');
    expect(screen.queryByText('Word timings')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Include word timestamps')).not.toBeInTheDocument();
    expect(screen.queryByText('Times are in seconds from the start of the recording.')).not.toBeInTheDocument();
    expect(mocks.transcribe).toHaveBeenCalledWith(file, expect.objectContaining({ model: 'openai/gpt-transcribe', keywords: ['robot', 'books'], languages: ['en', 'fr'] }));
    expect(localStorage).toHaveLength(0);
  });
  it('consumes streamed partials and replaces them with the final result', async () => {
    mocks.streamTranscription.mockImplementation(async function* () {
      yield { type: 'transcript.delta', delta: 'par' };
      yield { type: 'transcript.completed', result: { text: 'Complete transcript' } };
    });
    render(<FileTranscription capabilities={capabilities} />);
    fireEvent.change(screen.getByLabelText('Output'), { target: { value: 'stream' } });
    expect(screen.getByLabelText('Output')).toHaveAccessibleDescription(/Short recordings may appear all at once/);
    fireEvent.change(screen.getByLabelText('Upload or drop an audio file'), { target: { files: [new File(['audio'], 'test.wav')] } });
    fireEvent.click(screen.getByRole('button', { name: 'Transcribe' }));
    await screen.findByText('Complete transcript'); expect(screen.queryByText('parComplete transcript')).not.toBeInTheDocument();
  });
  it('uses verified model-specific live turn and delay capabilities', () => {
    render(<LiveTranscription capabilities={capabilities} />);
    expect(screen.getByLabelText('Transcription model')).toHaveValue('openai/gpt-live-transcribe');
    expect(screen.getByLabelText('Transcription model')).toHaveAccessibleDescription(/while you speak, before a turn ends/);
    expect(screen.getByLabelText('Turn boundaries')).toHaveValue('manual');
    expect(screen.getByLabelText('Transcription delay')).toHaveValue('low');
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    expect(mocks.start).toHaveBeenCalledWith({ model: 'openai/gpt-live-transcribe', delay: 'low', turnDetection: 'manual' }, undefined);
    fireEvent.change(screen.getByLabelText('Transcription model'), { target: { value: 'openai/gpt-transcribe' } });
    expect(screen.queryByLabelText('Transcription delay')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Turn boundaries')).toHaveValue('server_vad');
    expect(screen.getByLabelText('Transcription model')).toHaveAccessibleDescription(/after each phrase ends/);
    expect(screen.getByLabelText('Turn boundaries')).toHaveAccessibleDescription(/No Commit button needed/);
  });
  it('discards an oversized recording instead of submitting its first chunks', async () => {
    const release = vi.fn();
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop: release }] }) } });
    vi.stubGlobal('MediaRecorder', class {
      static isTypeSupported() { return true; }
      state = 'recording';
      ondataavailable?: (event: { data: Blob }) => void;
      onstop?: () => void;

      start() {
        queueMicrotask(() => {
          this.ondataavailable?.({ data: new Blob(['first chunk']) });
          this.ondataavailable?.({ data: new Blob([new Uint8Array(1024)]) });
        });
      }

      stop() {
        this.state = 'inactive';
        this.onstop?.();
      }
    });

    render(<FileTranscription capabilities={capabilities} />);
    fireEvent.click(screen.getByRole('button', { name: 'Record audio (up to 60 seconds)' }));
    await screen.findByText(/This recording exceeds the selected model upload limit/);
    expect(screen.getByRole('button', { name: 'Transcribe' })).toBeDisabled();
    expect(release).toHaveBeenCalledOnce();
  });

  it('releases microphone tracks if the recording encoder cannot start', async () => {
    const stop = vi.fn();
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: vi.fn().mockResolvedValue({ getTracks: () => [{ stop }] }) } });
    vi.stubGlobal('MediaRecorder', class { static isTypeSupported() { return true; } constructor() { throw new Error('Unsupported encoder'); } });
    render(<FileTranscription capabilities={capabilities} />);
    fireEvent.click(screen.getByRole('button', { name: 'Record audio (up to 60 seconds)' }));
    await screen.findByText('Microphone recording could not start. Check browser permissions.');
    expect(stop).toHaveBeenCalledOnce();
  });
  it('creates bounded page-local TXT and JSON downloads and revokes their URLs', async () => {
    const blobs: Blob[] = [];
    vi.stubGlobal('URL', { createObjectURL: vi.fn((blob: Blob) => { blobs.push(blob); return 'blob:test'; }), revokeObjectURL: vi.fn() });
    const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    render(<TranscriptActions text="Synthetic test" data={{ text: 'Synthetic test' }} clear={() => undefined} />);
    fireEvent.click(screen.getByRole('button', { name: 'Download TXT' }));
    fireEvent.click(screen.getByRole('button', { name: 'Download JSON' }));
    expect(blobs.map(blob => blob.type)).toEqual(['text/plain;charset=utf-8', 'application/json']);
    expect(anchorClick).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(URL.revokeObjectURL).toHaveBeenCalledTimes(2), { timeout: 2000 });
  });
  it('shows only relevant live actions and keeps cancellation available while finalizing', () => {
    const page = render(<LiveTranscription capabilities={capabilities} />);
    expect(screen.queryByRole('button', { name: 'Cancel' })).not.toBeInTheDocument();
    mocks.liveActive = true; mocks.liveStatus = 'Listening';
    page.rerender(<LiveTranscription capabilities={capabilities} />);
    expect(screen.queryByRole('button', { name: 'Start' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Commit turn' }));
    expect(mocks.commit).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Stop and finalize' }));
    expect(mocks.stop).toHaveBeenCalledOnce();
    mocks.liveStatus = 'Finalizing'; page.rerender(<LiveTranscription capabilities={capabilities} />);
    expect(screen.getByRole('button', { name: 'Stop and finalize' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(mocks.cancel).toHaveBeenCalledOnce();
  });
  it('replaces the helpful empty state with readable text, word count and terminal status', () => {
    const props = { label: 'File transcript', emptyTitle: 'Start here', emptyDescription: 'Select a recording.', actions: null };
    const page = render(<TranscriptPanel {...props} text="" status="Ready" />);
    expect(screen.getByText('Start here')).toBeInTheDocument();
    page.rerender(<TranscriptPanel {...props} text="" status="Listening" />);
    expect(screen.getByText('Listening to your audio')).toBeInTheDocument();
    expect(screen.queryByText('Start here')).not.toBeInTheDocument();
    page.rerender(<TranscriptPanel {...props} text="One clear transcript." status="Completed" />);
    expect(screen.queryByText('Start here')).not.toBeInTheDocument();
    expect(screen.getByText('3 words')).toBeInTheDocument();
    expect(screen.getByLabelText('File transcript')).toHaveTextContent('One clear transcript.');
    expect(screen.getByRole('status')).toHaveTextContent('Completed');
  });
});
