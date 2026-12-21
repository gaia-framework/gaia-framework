import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import AddAssistantModal from './AddAssistantModal';

const {
  getAssistantMock,
  listToolsMock,
  servicesMock,
} = vi.hoisted(() => {
  const getAssistant = vi.fn();
  const listTools = vi.fn();

  return {
    getAssistantMock: getAssistant,
    listToolsMock: listTools,
    servicesMock: {
      assistantService: { getAssistant },
      toolService: { listTools },
    },
  };
});

vi.mock('../../hooks/useTheme', () => ({
  useTheme: () => ({ theme: 'dark' }),
}));

vi.mock('../../hooks/useModels', () => ({
  default: () => ({ selectedModel: 'model-a', models: ['model-a', 'model-b'] }),
}));

vi.mock('../../hooks/useServices', () => ({
  useServices: () => servicesMock,
}));

vi.mock('../../utils/logger', () => ({
  default: { error: vi.fn() },
}));

vi.mock('react-toastify', () => ({
  toast: { error: vi.fn() },
}));

describe('AddAssistantModal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    listToolsMock.mockResolvedValue([
      {
        id: 'interactiveAnswers', provider: 'gaia-framework', description: 'Personal chat',
        functions: [{ name: 'present_ui' }],
      },
      {
        id: 'knowledge',
        description: 'Search connected knowledge.',
        provider: 'GAIA',
        functions: [
          { name: 'search_docs', description: 'Find relevant documents.' },
        ],
      },
      {
        id: 'github',
        description: 'GitHub tool',
        provider: 'GAIA',
        functions: [
          { name: 'generate_github_authorization_url', description: 'Generate a GitHub OAuth URL.' },
        ],
      },
    ]);
  });

  it('loads choices and submits every assistant value through the semantic form', async () => {
    const user = userEvent.setup();
    const addAssistant = vi.fn();
    const onHide = vi.fn();

    render(
      <AddAssistantModal
        show
        onHide={onHide}
        addAssistant={addAssistant}
      />,
    );

    await screen.findByRole('option', { name: 'model-b' });
    await waitFor(() => expect(screen.queryByText('Loading tools…')).not.toBeInTheDocument());

    const name = screen.getByLabelText('Name');
    const description = screen.getByLabelText('Description');
    const instructions = screen.getByLabelText('Instructions');
    await user.type(name, 'Research helper');
    await user.selectOptions(screen.getByLabelText('Model'), 'model-b');
    await user.type(description, 'Finds project context');
    await user.type(instructions, 'Cite the source material.');
    await user.click(screen.getByRole('checkbox', { name: 'Toggle enabled for search_docs' }));

    expect(screen.getByLabelText('Live voice tool handling')).toHaveValue('');
    await user.selectOptions(screen.getByLabelText('Live voice tool handling'), 'responses');
    const create = screen.getByRole('button', { name: 'Create' });
    expect(create).toHaveAttribute('type', 'submit');
    expect(create).toHaveAttribute('form', 'add-assistant-form');
    await user.click(create);

    expect(addAssistant).toHaveBeenCalledWith(
      'Research helper',
      'model-b',
      'Finds project context',
      'Cite the source material.',
      ['search_docs'],
      { enabled: false },
      'responses',
    );
    expect(onHide).toHaveBeenCalledTimes(1);
    expect(name).toHaveValue('');
    expect(description).toHaveValue('Finds project context');
    expect(instructions).toHaveValue('Cite the source material.');
  });

  it('keeps the draft after a failed create and allows a retry', async () => {
    const user = userEvent.setup();
    const addAssistant = vi.fn().mockRejectedValueOnce(new Error('Request failed')).mockResolvedValueOnce(undefined);
    const onHide = vi.fn();
    render(<AddAssistantModal show addAssistant={addAssistant} onHide={onHide} />);

    await screen.findByRole('option', { name: 'model-b' });
    await user.type(screen.getByLabelText('Name'), 'Workshop guide');
    await user.type(screen.getByLabelText('Instructions'), 'Summarize notes.');
    await user.click(screen.getByRole('button', { name: 'Create' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Could not create the assistant');
    expect(screen.getByLabelText('Instructions')).toHaveValue('Summarize notes.');
    expect(onHide).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Create' }));
    expect(addAssistant).toHaveBeenCalledTimes(2);
    expect(addAssistant.mock.calls[1]).toEqual(addAssistant.mock.calls[0]);
    expect(onHide).toHaveBeenCalledOnce();
  });

  it('keeps a saved model selectable when its provider is absent from the catalog', async () => {
    const user = userEvent.setup();
    const updateAssistant = vi.fn();
    getAssistantMock.mockResolvedValue({
      id: 'assistant-1',
      name: 'Research helper',
      instructions: 'Cite the source material.',
      model: 'amazon/saved',
    });
    render(
      <AddAssistantModal show assistantId="assistant-1" onHide={vi.fn()} updateAssistant={updateAssistant} />,
    );

    const model = await screen.findByLabelText('Model');
    expect(model).toHaveValue('amazon/saved');
    await user.selectOptions(model, 'model-a');
    await user.selectOptions(model, 'amazon/saved');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(updateAssistant).toHaveBeenCalledWith('assistant-1', expect.objectContaining({ model: 'amazon/saved' }));
  });

  it('prefills an existing assistant and saves every edited field', async () => {
    const user = userEvent.setup();
    const updateAssistant = vi.fn().mockResolvedValue(undefined);
    const onHide = vi.fn();
    getAssistantMock.mockResolvedValue({
      id: 'assistant-1',
      name: 'Research helper',
      description: 'Finds project context',
      instructions: 'Cite the source material.',
      model: 'model-a',
      voiceDelegationMode: 'client',
      tools: [{ name: 'search_docs' }, { name: 'present_ui' }],
    });

    render(
      <AddAssistantModal
        show
        onHide={onHide}
        assistantId="assistant-1"
        updateAssistant={updateAssistant}
      />,
    );

    expect(await screen.findByText('Edit assistant')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByLabelText('Name')).toHaveValue('Research helper'));
    await waitFor(() => expect(screen.queryByText('Loading tools…')).not.toBeInTheDocument());
    expect(screen.getByLabelText('Description')).toHaveValue('Finds project context');
    expect(screen.getByLabelText('Instructions')).toHaveValue('Cite the source material.');
    expect(screen.getByLabelText('Model')).toHaveValue('model-a');
    expect(screen.getByLabelText('Live voice tool handling')).toHaveValue('client');
    expect(screen.queryByText('present_ui')).toBeNull();
    await user.selectOptions(screen.getByLabelText('Live voice tool handling'), '');
    expect(screen.getByRole('checkbox', { name: 'Toggle enabled for search_docs' })).toBeChecked();

    await user.clear(screen.getByLabelText('Name'));
    await user.type(screen.getByLabelText('Name'), 'Research lead');
    await user.selectOptions(screen.getByLabelText('Model'), 'model-b');
    await user.clear(screen.getByLabelText('Description'));
    await user.type(screen.getByLabelText('Description'), 'Leads research reviews');
    await user.clear(screen.getByLabelText('Instructions'));
    await user.type(screen.getByLabelText('Instructions'), 'Ask for sources first.');
    await user.click(screen.getByRole('checkbox', { name: 'Toggle enabled for search_docs' }));

    const save = screen.getByRole('button', { name: 'Save' });
    expect(save).toHaveAttribute('type', 'submit');
    expect(save).toHaveAttribute('form', 'edit-assistant-form');
    await user.click(save);

    expect(updateAssistant).toHaveBeenCalledWith('assistant-1', {
      name: 'Research lead',
      model: 'model-b',
      description: 'Leads research reviews',
      instructions: 'Ask for sources first.',
      voiceDelegationMode: null,
      tools: [],
      delegation: { enabled: false },
    });
    expect(onHide).toHaveBeenCalledTimes(1);
  });

  it('ignores a stale assistant response after another assistant is opened', async () => {
    let resolveFirst: ((assistant: {
      id: string;
      name: string;
      description: string;
      instructions: string;
      model: string;
      tools: Array<{ name: string }>;
    }) => void) | undefined;

    getAssistantMock.mockImplementation((id: string) => {
      if (id === 'assistant-1') {
        return new Promise(resolve => {
          resolveFirst = resolve;
        });
      }

      return Promise.resolve({
        id: 'assistant-2',
        name: 'Support helper',
        description: 'Answers support questions',
        instructions: 'Stay concise.',
        model: 'model-b',
        tools: [],
      });
    });

    const { rerender } = render(
      <AddAssistantModal
        show
        onHide={vi.fn()}
        assistantId="assistant-1"
        updateAssistant={vi.fn()}
      />,
    );

    expect(await screen.findByText('Loading assistant…')).toBeInTheDocument();

    rerender(
      <AddAssistantModal
        show
        onHide={vi.fn()}
        assistantId="assistant-2"
        updateAssistant={vi.fn()}
      />,
    );

    await waitFor(() => expect(screen.getByLabelText('Name')).toHaveValue('Support helper'));
    expect(screen.getByLabelText('Instructions')).toHaveValue('Stay concise.');

    resolveFirst?.({
      id: 'assistant-1',
      name: 'Stale research helper',
      description: 'Should not appear',
      instructions: 'Ignore this.',
      model: 'model-a',
      tools: [{ name: 'search_docs' }],
    });

    await waitFor(() => expect(screen.getByLabelText('Name')).toHaveValue('Support helper'));
    expect(screen.getByLabelText('Description')).toHaveValue('Answers support questions');
    expect(screen.getByLabelText('Instructions')).toHaveValue('Stay concise.');
    expect(screen.getByLabelText('Model')).toHaveValue('model-b');
  });

  it('does not save an assistant when instructions are cleared', async () => {
    const user = userEvent.setup();
    const updateAssistant = vi.fn().mockResolvedValue(undefined);
    getAssistantMock.mockResolvedValue({
      id: 'assistant-1',
      name: 'Research helper',
      description: 'Finds project context',
      instructions: 'Cite the source material.',
      model: 'model-a',
      tools: [{ name: 'search_docs' }],
    });

    render(
      <AddAssistantModal
        show
        onHide={vi.fn()}
        assistantId="assistant-1"
        updateAssistant={updateAssistant}
      />,
    );

    await waitFor(() => expect(screen.getByLabelText('Name')).toHaveValue('Research helper'));
    await user.clear(screen.getByLabelText('Instructions'));
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(updateAssistant).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  });

  it('does not persist tools when a legacy assistant has no stored allowlist and tools are untouched', async () => {
    const user = userEvent.setup();
    const updateAssistant = vi.fn().mockResolvedValue(undefined);
    getAssistantMock.mockResolvedValue({
      id: 'assistant-1',
      name: 'Research helper',
      description: 'Finds project context',
      instructions: 'Cite the source material.',
      model: 'model-a',
    });

    render(
      <AddAssistantModal
        show
        onHide={vi.fn()}
        assistantId="assistant-1"
        updateAssistant={updateAssistant}
      />,
    );

    await waitFor(() => expect(screen.getByLabelText('Name')).toHaveValue('Research helper'));
    await user.clear(screen.getByLabelText('Name'));
    await user.type(screen.getByLabelText('Name'), 'Research lead');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(updateAssistant).toHaveBeenCalledWith('assistant-1', {
      name: 'Research lead',
      model: 'model-a',
      description: 'Finds project context',
      instructions: 'Cite the source material.',
      delegation: { enabled: false },
    });
  });

  it('filters the tool list by search without changing enabled tools', async () => {
    const user = userEvent.setup();
    render(
      <AddAssistantModal
        show
        onHide={vi.fn()}
        addAssistant={vi.fn()}
      />,
    );

    await waitFor(() => expect(screen.queryByText('Loading tools…')).not.toBeInTheDocument());
    const searchDocsToggle = screen.getByRole('checkbox', { name: 'Toggle enabled for search_docs' });
    expect(searchDocsToggle).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Toggle enabled for generate_github_authorization_url' })).toBeInTheDocument();

    await user.click(searchDocsToggle);
    expect(searchDocsToggle).toBeChecked();

    await user.type(screen.getByLabelText('Search tools'), 'github');

    expect(screen.queryByRole('checkbox', { name: 'Toggle enabled for search_docs' })).not.toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Toggle enabled for generate_github_authorization_url' })).toBeInTheDocument();

    await user.clear(screen.getByLabelText('Search tools'));
    expect(screen.getByRole('checkbox', { name: 'Toggle enabled for search_docs' })).toBeChecked();

    await user.type(screen.getByLabelText('Search tools'), 'no-such-tool');
    expect(screen.getByText('No tools match this search.')).toBeInTheDocument();
  });

  it('shows a catalog empty message when no tools load and no search is entered', async () => {
    listToolsMock.mockResolvedValue([]);

    render(
      <AddAssistantModal
        show
        onHide={vi.fn()}
        addAssistant={vi.fn()}
      />,
    );

    await waitFor(() => expect(screen.queryByText('Loading tools…')).not.toBeInTheDocument());
    expect(screen.getByText('No tools are available.')).toBeInTheDocument();
    expect(screen.queryByText('No tools match this search.')).not.toBeInTheDocument();
  });
  it('loads and updates the persisted delegation switch', async () => {
    getAssistantMock.mockResolvedValue({ id: 'assistant-1', name: 'Research', model: 'model-a', instructions: 'Research carefully.', description: '', delegation: { enabled: true } });
    const updateAssistant = vi.fn();
    render(<AddAssistantModal show onHide={vi.fn()} assistantId="assistant-1" updateAssistant={updateAssistant} />);
    const toggle = await screen.findByRole('checkbox', { name: 'Allow subagents' });
    expect(toggle).toBeChecked();
    await userEvent.click(toggle);
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(updateAssistant).toHaveBeenCalledWith('assistant-1', expect.objectContaining({ delegation: { enabled: false } }));
  });

});
