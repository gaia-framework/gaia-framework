import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import TranslationPage from './TranslationPage';

const capabilities = {
  providers: [
    { id: 'google', configured: true, models: [{ id: 'gemini-4-live-translate', label: 'Gemini 4 Live Translate' }],
      targetLanguages: [{ code: 'pt-BR', label: 'Portuguese (Brazil)' }], supportsNoiseReduction: false },
    { id: 'openai', configured: true, models: [{ id: 'gpt-realtime-translate', label: 'GPT Realtime Translate' }],
      targetLanguages: [{ code: 'fr', label: 'French' }, { code: 'es', label: 'Spanish' }], supportsNoiseReduction: true },
  ],
};

const speechService = vi.hoisted(() => ({ translationCapabilities: vi.fn() }));
vi.mock('../../hooks/useServices', () => ({ useServices: () => ({ speechService }) }));

const mocks = vi.hoisted(() => ({ status: 'Disconnected', source: '', translated: '', transcriptLanguage: 'es', start: vi.fn(), stop: vi.fn(), clear: vi.fn(), options: vi.fn() }));
vi.mock('../../utils/websocketUtils', () => ({ getWebSocketRouteUrl: () => 'ws://localhost/realtime/translations' }));
vi.mock('../../hooks/useRealtimeTranslation', () => ({ useRealtimeTranslation: (options: unknown) => {
  mocks.options(options);
  return { connectionStatus: mocks.status, sourceTranscript: mocks.source, translatedTranscript: mocks.translated, transcriptLanguage: mocks.transcriptLanguage,
    events: [], startSession: mocks.start, endSession: mocks.stop, clearTranscripts: mocks.clear };
} }));

beforeEach(() => { vi.clearAllMocks(); speechService.translationCapabilities.mockResolvedValue(capabilities); mocks.status = 'Disconnected'; mocks.source = ''; mocks.translated = ''; });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
describe('Translation workspace', () => {
  it('keeps target and audio controls labeled and forwards choices to the production hook', async () => {
    render(<TranslationPage />);
    expect(await screen.findByLabelText('Translation model')).toHaveValue('openai/gpt-realtime-translate');
    fireEvent.change(screen.getByLabelText('Target Language'), { target: { value: 'fr' } });
    fireEvent.click(screen.getByLabelText('Play translated audio'));
    expect(mocks.options).toHaveBeenLastCalledWith(expect.objectContaining({ targetLanguage: 'fr', playTranslatedAudio: false, noiseReductionEnabled: true }));
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    expect(mocks.start).toHaveBeenCalledOnce();
    expect(screen.getByText('Session diagnostics').closest('details')).not.toHaveAttribute('open');
  });
  it('uses the selected model’s language codes and microphone options', async () => {
    render(<TranslationPage />);
    fireEvent.change(await screen.findByLabelText('Translation model'), {
      target: { value: 'google/gemini-4-live-translate' },
    });
    expect(screen.getByLabelText('Target Language')).toHaveValue('pt-BR');
    expect(screen.queryByRole('option', { name: 'Spanish' })).toBeNull();
    expect(screen.queryByLabelText('Noise reduction')).toBeNull();
    expect(mocks.options).toHaveBeenLastCalledWith(expect.objectContaining({
      platform: 'google', model: 'gemini-4-live-translate', targetLanguage: 'pt-BR',
      noiseReductionEnabled: undefined,
    }));
  });
  it('offers only configured models and prevents starting if none are available', async () => {
    speechService.translationCapabilities.mockResolvedValue({
      providers: capabilities.providers.map(provider => ({ ...provider, configured: false })),
    });
    render(<TranslationPage />);
    expect(await screen.findByText('No live translation models are available.')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Start' })).toBeNull();
    speechService.translationCapabilities.mockResolvedValue(capabilities);
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    expect(await screen.findByLabelText('Translation model')).toBeEnabled();
  });
  it('locks session configuration but permits playback control and stopping', async () => {
    mocks.status = 'Ready'; mocks.source = 'Hello'; mocks.translated = 'Hola';
    render(<TranslationPage />);
    expect(await screen.findByLabelText('Translation model')).toBeDisabled();
    expect(screen.getByLabelText('Target Language')).toBeDisabled();
    expect(screen.getByLabelText('Noise reduction')).toBeDisabled();
    expect(screen.getByLabelText('Play translated audio')).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Clear' })).toBeDisabled();
    expect(screen.getByLabelText('Original speech transcript')).toHaveTextContent('Hello');
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(mocks.stop).toHaveBeenCalledOnce();
  });
  it('keeps a completed translation labeled with its original language after switching providers', async () => {
    mocks.translated = 'Hola';
    render(<TranslationPage />);
    fireEvent.change(await screen.findByLabelText('Translation model'), { target: { value: 'google/gemini-4-live-translate' } });

    expect(screen.getByLabelText('Target Language')).toHaveValue('pt-BR');
    expect(screen.getByRole('heading', { name: 'Spanish' })).toBeVisible();
    expect(screen.getByLabelText('Translated speech transcript')).toHaveTextContent('Hola');
  });

  it('reports clipboard failure without losing the translation', async () => {
    mocks.translated = 'Hola';
    vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn().mockRejectedValue(new Error('Denied')) } });
    render(<TranslationPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Copy translated text' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not copy');
    expect(screen.getByLabelText('Translated speech transcript')).toHaveTextContent('Hola');
  });
});
