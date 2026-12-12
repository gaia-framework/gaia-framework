import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import type { LLMInfo } from '@gaia-framework/browser-sdk';
import { describe, expect, it, vi } from 'vitest';
import GenerationSettingsMenu from './GenerationSettingsMenu';

vi.mock('../../../hooks/useTheme', () => ({
  useTheme: () => ({ theme: 'dark' }),
}));

vi.mock('@mui/material', () => ({
  Popover: ({ children, open }: { children: ReactNode; open: boolean }) => open ? children : null,
}));

const catalog = [
  {
    id: 'openai/gpt-6-astra',
    provider: 'OpenAI',
    providerModel: 'gpt-6-astra',
    displayName: 'Astra',
    supportedReasoningEfforts: ['low', 'medium', 'high', 'max'],
  },
  {
    id: 'anthropic/claude-sonnet',
    provider: 'Anthropic',
    providerModel: 'claude-sonnet',
    displayName: 'Claude Sonnet',
  },
] as LLMInfo[];

describe('GenerationSettingsMenu', () => {
  it('allows a saved Bedrock model to recover without changing it or hiding other providers', async () => {
    const user = userEvent.setup();
    const onRetryCatalog = vi.fn();
    const onModelChange = vi.fn();
    render(
      <GenerationSettingsMenu
        models={catalog.map(model => model.id)}
        modelCatalog={catalog}
        selectedModel="amazon/unavailable"
        onRetryCatalog={onRetryCatalog}
        allowedEfforts={[]}
        modelSelectionDisabled={false}
        effortSelectionDisabled={false}
        modelLocked={false}
        onModelChange={onModelChange}
        onEffortChange={vi.fn()}
      />,
    );
    await user.click(screen.getByRole('button', { name: /Amazon Bedrock.*model unavailable/i }));
    expect(screen.getByRole('status')).toHaveTextContent('The selected model is unavailable.');
    expect(screen.getAllByRole('option')).toHaveLength(2);
    await user.click(screen.getByRole('button', { name: 'Refresh models' }));
    expect(onRetryCatalog).toHaveBeenCalledOnce();
    expect(onModelChange).not.toHaveBeenCalled();
  });

  it('filters by adjustable reasoning and search without changing the active model', async () => {
    const user = userEvent.setup();
    const onModelChange = vi.fn();
    render(
      <GenerationSettingsMenu
        models={catalog.map(model => model.id)}
        modelCatalog={catalog}
        selectedModel={catalog[1].id}
        allowedEfforts={[]}
        modelSelectionDisabled={false}
        effortSelectionDisabled={false}
        modelLocked={false}
        onModelChange={onModelChange}
        onEffortChange={vi.fn()}
      />,
    );

    const trigger = screen.getByRole('button', { name: /Claude Sonnet/ });
    await user.click(trigger);
    expect(screen.getByText(/doesn’t offer adjustable reasoning/)).toBeInTheDocument();
    expect(screen.getByRole('option', { selected: true })).toHaveAttribute('tabindex', '0');
    expect(screen.getByRole('option', { selected: false })).toHaveAttribute('tabindex', '-1');
    await user.click(screen.getByRole('checkbox', { name: 'Adjustable reasoning only' }));
    expect(screen.getByRole('option')).toHaveTextContent('Astra');
    expect(screen.getByRole('option')).toHaveAttribute('tabindex', '0');
    await user.type(screen.getByRole('searchbox'), 'anthropic');
    expect(screen.getByText('No matching models.')).toBeInTheDocument();
    expect(onModelChange).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Done' }));
    await user.click(trigger);
    expect(screen.getAllByRole('option')).toHaveLength(2);
    expect(screen.getByRole('option', { selected: true })).toHaveTextContent('Claude Sonnet');
  });

  it.each([
    ['loading', 'Loading models…'],
    ['error', 'Couldn’t load chat models.'],
    ['ready', 'No chat models are available on this server.'],
  ] as const)('distinguishes an empty %s catalog from a failed search', async (catalogStatus, message) => {
    const user = userEvent.setup();
    const retry = vi.fn();
    render(
      <GenerationSettingsMenu
        models={[]}
        modelCatalog={[]}
        catalogStatus={catalogStatus}
        onRetryCatalog={retry}
        allowedEfforts={[]}
        modelSelectionDisabled={false}
        effortSelectionDisabled={false}
        modelLocked={false}
        onModelChange={vi.fn()}
        onEffortChange={vi.fn()}
      />,
    );
    await user.click(screen.getByRole('button', { name: /Generation settings/ }));
    expect(screen.getByRole('status')).toHaveTextContent(message);
    expect(screen.queryByRole('searchbox')).not.toBeInTheDocument();
    if (catalogStatus === 'loading') {
      expect(screen.queryByText('Try again')).not.toBeInTheDocument();
    } else {
      await user.click(screen.getByRole('button', { name: 'Try again' }));
      expect(retry).toHaveBeenCalledOnce();
    }
  });

  it.each(['ready', 'error'] as const)('allows a locked assistant to retry an empty %s catalog without changing its model', async catalogStatus => {
    const user = userEvent.setup();
    const retry = vi.fn();
    const onModelChange = vi.fn();
    render(
      <GenerationSettingsMenu
        models={[]}
        modelCatalog={[]}
        catalogStatus={catalogStatus}
        onRetryCatalog={retry}
        selectedModel={catalog[0].id}
        allowedEfforts={[]}
        modelSelectionDisabled
        effortSelectionDisabled={false}
        modelLocked
        onModelChange={onModelChange}
        onEffortChange={vi.fn()}
      />,
    );

    await user.click(screen.getByRole('button', { name: /controlled by assistant/i }));
    expect(screen.getByText(catalog[0].id)).toBeInTheDocument();
    expect(screen.queryByRole('searchbox')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(retry).toHaveBeenCalledOnce();
    expect(onModelChange).not.toHaveBeenCalled();
  });

  it('keeps delegation inside settings and allows keyboard toggling without changing the model', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const onModelChange = vi.fn();

    render(
      <GenerationSettingsMenu
        models={[]}
        modelCatalog={[]}
        selectedModel="openai/gpt-6-astra"
        allowedEfforts={[]}
        modelSelectionDisabled
        effortSelectionDisabled
        modelLocked={false}
        onModelChange={onModelChange}
        onEffortChange={vi.fn()}
        delegation={{ enabled: false, onChange }}
      />,
    );

    expect(screen.queryByRole('switch')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Generation settings/ }));
    const toggle = screen.getByRole('switch', { name: /Allow subagents/ });
    expect(toggle).not.toBeChecked();
    toggle.focus();
    await user.keyboard(' ');
    expect(onChange).toHaveBeenCalledWith(true);
    expect(onModelChange).not.toHaveBeenCalled();
  });

  it('searches provider-aware models and exposes supported reasoning choices', async () => {
    const user = userEvent.setup();
    const onModelChange = vi.fn();
    const onEffortChange = vi.fn();

    render(
      <GenerationSettingsMenu
        models={catalog.map(model => model.id)}
        modelCatalog={catalog}
        selectedModel="openai/gpt-6-astra"
        selectedEffort="medium"
        allowedEfforts={['low', 'medium', 'high', 'max']}
        modelSelectionDisabled={false}
        effortSelectionDisabled={false}
        modelLocked={false}
        onModelChange={onModelChange}
        onEffortChange={onEffortChange}
      />,
    );

    await user.click(screen.getByRole('button', { name: /astra.*medium/i }));
    expect(screen.getByRole('dialog', { name: 'Chat settings' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /astra.*openai\/gpt-6-astra/i })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('radio', { name: 'Medium' })).toHaveAttribute('aria-checked', 'true');

    await user.type(screen.getByRole('searchbox', { name: 'Search models' }), 'anthropic');
    expect(screen.queryByRole('option', { name: /astra/i })).not.toBeInTheDocument();
    await user.click(screen.getByRole('option', { name: /claude sonnet.*anthropic\/claude-sonnet/i }));
    expect(onModelChange).toHaveBeenCalledWith('anthropic/claude-sonnet');

    await user.click(screen.getByRole('radio', { name: 'Max' }));
    expect(onEffortChange).toHaveBeenCalledWith('max');

    await user.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('dialog', { name: 'Chat settings' })).not.toBeInTheDocument();
  });

  it('keeps an assistant-controlled model locked while allowing supported effort changes', async () => {
    const user = userEvent.setup();
    const onModelChange = vi.fn();
    const onEffortChange = vi.fn();

    render(
      <GenerationSettingsMenu
        models={catalog.map(model => model.id)}
        modelCatalog={catalog}
        selectedModel="openai/gpt-6-astra"
        allowedEfforts={['low', 'high']}
        modelSelectionDisabled
        effortSelectionDisabled={false}
        modelLocked
        onModelChange={onModelChange}
        onEffortChange={onEffortChange}
      />,
    );

    await user.click(screen.getByRole('button', { name: /astra.*default.*controlled by assistant/i }));
    expect(screen.getByText('Controlled by assistant')).toBeInTheDocument();
    expect(screen.queryByRole('searchbox')).not.toBeInTheDocument();
    await user.click(screen.getByRole('radio', { name: 'High' }));

    expect(onModelChange).not.toHaveBeenCalled();
    expect(onEffortChange).toHaveBeenCalledWith('high');
  });

  it('keeps the OpenCode route when selecting a hosted model with the same name as a direct model', async () => {
    const user = userEvent.setup();
    const onModelChange = vi.fn();
    const models = ['deepseek/deepseek-v4.1-flash', 'opencode/deepseek/deepseek-v4.1-flash'];
    render(<GenerationSettingsMenu models={models} modelCatalog={[]} selectedModel={models[1]}
      allowedEfforts={[]} modelSelectionDisabled={false} effortSelectionDisabled={false}
      modelLocked={false} onModelChange={onModelChange} onEffortChange={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: /deepseek-v4.1-flash.*OpenCode/ }));
    expect(screen.getByRole('group', { name: 'OpenCode' })).toBeInTheDocument();
    await user.click(screen.getByRole('option', { name: /opencode\/deepseek\/deepseek-v4\.1-flash/ }));
    expect(onModelChange).toHaveBeenCalledWith(models[1]);
  });

  it('distinguishes local and hosted copies of the same model tag', async () => {
    const user = userEvent.setup();
    const onModelChange = vi.fn();
    const models = ['ollama/shared', 'ollama-cloud/shared'];
    render(<GenerationSettingsMenu models={models} modelCatalog={[]} selectedModel={models[0]}
      allowedEfforts={[]} modelSelectionDisabled={false} effortSelectionDisabled={false}
      modelLocked={false} onModelChange={onModelChange} onEffortChange={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: /shared.*Ollama \(local\)/ }));
    expect(screen.getByRole('group', { name: 'Ollama (local)' })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Ollama Cloud' })).toBeInTheDocument();
    await user.click(screen.getByRole('option', { name: /ollama-cloud\/shared/ }));
    expect(onModelChange).toHaveBeenCalledWith('ollama-cloud/shared');
  });
});
