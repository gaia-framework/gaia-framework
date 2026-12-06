import { render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import useModels from '../hooks/useModels';
import { ModelsProvider } from './ModelsProvider';
import { ServicesContext } from './ServicesContext';

const Probe = () => {
  const { models, selectedModel, setSelectedModel } = useModels();
  return (
    <>
      <div data-testid="selected-model">{selectedModel}</div>
      <div data-testid="available-models">{models.join(',')}</div>
      <button type="button" onClick={() => setSelectedModel('openai/gpt-5.6-terra')}>Select Terra</button>
    </>
  );
};

describe('ModelsProvider', () => {
  const fetchModelCatalog = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    fetchModelCatalog.mockResolvedValue({
      models: [
        {
          id: 'openai/gpt-5.6-terra',
          providerModel: 'gpt-5.6-terra',
          displayName: 'GPT-5.6 Terra (OpenAI)',
          provider: 'OpenAI',
          type: 'llm',
        },
        {
          id: 'openai/gpt-5.6-sol',
          providerModel: 'gpt-5.6-sol',
          displayName: 'GPT-5.6 Sol (OpenAI)',
          provider: 'OpenAI',
          type: 'llm',
        },
      ],
      defaultModel: 'openai/gpt-5.6-sol',
    });
  });

  const renderProvider = () => render(
    <ServicesContext.Provider value={{ modelService: { fetchModelCatalog } } as any}>
      <ModelsProvider><Probe /></ModelsProvider>
    </ServicesContext.Provider>,
  );

  it('uses the backend-configured default when no preference is saved', async () => {
    renderProvider();
    await waitFor(() => {
      expect(screen.getByTestId('selected-model')).toHaveTextContent('openai/gpt-5.6-sol');
    });
  });
  it('selects Astra for a fresh user and retains reasoning catalog metadata', async () => {
    fetchModelCatalog.mockResolvedValueOnce({
      defaultModel: 'openai/gpt-6-astra',
      models: [{ id: 'openai/gpt-6-astra', supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'] }],
    });
    renderProvider();
    await waitFor(() => expect(screen.getByTestId('selected-model')).toHaveTextContent('openai/gpt-6-astra'));
    expect(localStorage.getItem('defaultModel')).toBe('openai/gpt-6-astra');
  });

  it('preserves an available saved user model over the backend default', async () => {
    localStorage.setItem('defaultModel', 'openai/gpt-5.6-terra');
    renderProvider();
    await waitFor(() => expect(fetchModelCatalog).toHaveBeenCalled());
    expect(screen.getByTestId('selected-model')).toHaveTextContent('openai/gpt-5.6-terra');
  });

  it('replaces the removed acceptance model with the available backend default', async () => {
    localStorage.setItem('defaultModel', 'lmstudio/gaia-acceptance');
    fetchModelCatalog.mockResolvedValueOnce({
      models: [
        {
          id: 'openai/gpt-5.6-terra',
          providerModel: 'gpt-5.6-terra',
          displayName: 'GPT-5.6 Terra (OpenAI)',
          provider: 'OpenAI',
          type: 'llm',
        },
      ],
      defaultModel: 'openai/gpt-5.6-terra',
    });

    renderProvider();

    await waitFor(() => {
      expect(screen.getByTestId('selected-model')).toHaveTextContent('openai/gpt-5.6-terra');
    });
    expect(localStorage.getItem('defaultModel')).toBe('openai/gpt-5.6-terra');
  });

  it.each([
    { saved: 'ollama/shared', backendDefault: 'ollama-cloud/shared' },
    { saved: null, backendDefault: 'ollama/shared' },
    { saved: 'lmstudio/shared', backendDefault: 'ollama-cloud/shared' },
    { saved: null, backendDefault: 'foundry-local/shared' },
  ])('keeps the selected local route when only Ollama Cloud is available', async ({ saved, backendDefault }) => {
    if (saved) localStorage.setItem('defaultModel', saved);
    fetchModelCatalog.mockResolvedValueOnce({ defaultModel: backendDefault, models: [{ id: 'ollama-cloud/shared' }] });
    renderProvider();
    await waitFor(() => expect(screen.getByTestId('available-models')).toHaveTextContent('ollama-cloud/shared'));
    expect(localStorage.getItem('defaultModel')).toBe(saved ?? backendDefault);
    expect(screen.getByTestId('selected-model')).toHaveTextContent(saved ?? backendDefault);
  });

  it.each([
    { saved: 'opencode/deepseek/shared', available: 'deepseek/shared' },
    { saved: 'huggingface/together/Qwen/example', available: 'huggingface/other/Qwen/example' },
    { saved: 'lmstudio/example', available: 'huggingface/together/Qwen/example' },
    { saved: 'alibaba/qwen4-max', available: 'togetherai/qwen4-max' },
    { saved: 'minimax/MiniMax-M4', available: 'openai/shared' },
    { saved: 'lmstudio/shared', available: 'minimax/MiniMax-M4' },
    { saved: 'lmstudio/qwen4-max', available: 'alibaba/qwen4-max' },
    { saved: 'togetherai/zai-org/shared', available: 'openai/shared' },
    { saved: 'lmstudio/shared', available: 'togetherai/zai-org/shared' },
    { saved: 'amazon/us.amazon.shared', available: 'openai/shared' },
    { saved: 'lmstudio/shared', available: 'amazon/us.amazon.shared' },
    { saved: 'lmstudio/shared', available: 'opencode/deepseek/shared' },
  ])('preserves the explicitly selected route when the available gateway changes', async ({ saved, available }) => {
    localStorage.setItem('defaultModel', saved);
    fetchModelCatalog.mockResolvedValueOnce({ defaultModel: available, models: [{ id: available }] });
    renderProvider();
    await waitFor(() => expect(screen.getByTestId('available-models')).toHaveTextContent(available));
    expect(screen.getByTestId('selected-model')).toHaveTextContent(saved);
    expect(localStorage.getItem('defaultModel')).toBe(saved);
  });

  it('uses GPT-6.2 Sol when the model catalog cannot be loaded', async () => {
    fetchModelCatalog.mockRejectedValueOnce(new Error('offline'));
    renderProvider();
    await waitFor(() => expect(fetchModelCatalog).toHaveBeenCalled());
    expect(screen.getByTestId('selected-model')).toHaveTextContent('openai/gpt-6.2-sol');
  });

  it('updates subscribers and persistent preference through the shared setter', async () => {
    renderProvider();
    await waitFor(() => expect(fetchModelCatalog).toHaveBeenCalled());

    screen.getByRole('button', { name: 'Select Terra' }).click();

    await waitFor(() => {
      expect(screen.getByTestId('selected-model')).toHaveTextContent('openai/gpt-5.6-terra');
    });
    expect(localStorage.getItem('defaultModel')).toBe('openai/gpt-5.6-terra');
  });
});
