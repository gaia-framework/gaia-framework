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
