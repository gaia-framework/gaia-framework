import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import PromptsPage from './PromptsPage';

const promptsService = vi.hoisted(() => ({ listPrompts: vi.fn(), createPrompt: vi.fn() }));
const { listPrompts } = promptsService;
let accessToken = 'token-one';

vi.mock('../../hooks/useTheme', () => ({ useTheme: () => ({ theme: 'light' }) }));
vi.mock('../../hooks', () => ({ useAuth: () => ({ accessToken }) }));
vi.mock('../../hooks/useServices', () => ({
  useServices: () => ({ promptsService }),
}));
vi.mock('../../hooks/useConversation', () => ({ useConversation: () => ({ startNewChat: vi.fn() }) }));
vi.mock('../../hooks/useAssistant', () => ({ useAssistant: () => ({ resetActiveAssistant: vi.fn() }) }));
vi.mock('../../hooks/usePromptInstructions', () => ({
  usePromptInstructions: () => ({ setPendingInstructions: vi.fn() }),
}));
vi.mock('./PromptVariableModal', () => ({ default: () => null }));

describe('PromptsPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    accessToken = 'token-one';
    listPrompts.mockResolvedValue([]);
  });

  it('loads once per authenticated session and reloads when the token changes', async () => {
    const { rerender } = render(<PromptsPage />);

    await waitFor(() => expect(listPrompts).toHaveBeenCalledTimes(1));
    rerender(<PromptsPage />);
    expect(listPrompts).toHaveBeenCalledTimes(1);

    accessToken = 'token-two';
    rerender(<PromptsPage />);
    await waitFor(() => expect(listPrompts).toHaveBeenCalledTimes(2));
  });

  it('keeps the submitted fields locked during save and editable again after a failure', async () => {
    let fail!: (reason: Error) => void;
    promptsService.createPrompt.mockImplementation(() => new Promise((_resolve, reject) => { fail = reject; }));
    render(<PromptsPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Create Prompt' }));
    const name = screen.getByRole('textbox', { name: /Name/ });
    const template = screen.getByRole('textbox', { name: 'Prompt' });
    fireEvent.change(name, { target: { value: 'Briefing' } });
    fireEvent.change(template, { target: { value: 'Summarize {{topic}}.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    expect(name).toBeDisabled();
    expect(template).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    fail(new Error('Unavailable'));
    await waitFor(() => expect(name).toBeEnabled());
    expect(template).toHaveValue('Summarize {{topic}}.');
  });

  it('shows prompt details and clearly labelled actions in a stable card', async () => {
    listPrompts.mockResolvedValue([{
      id: 'prompt-1',
      userId: 'user-1',
      name: 'Travel planner',
      description: 'Build a concise itinerary',
      content: [
        { type: 'text', text: 'Plan a trip to ' },
        { type: 'input_variable', name: 'destination' },
        { type: 'text', text: ' for ' },
        { type: 'input_variable', name: 'days' },
        { type: 'text', text: ' days.' },
      ],
      createdAt: '2026-09-20T12:00:00.000Z',
      updatedAt: '2026-09-20T12:00:00.000Z',
    }]);

    render(<PromptsPage />);

    expect(await screen.findByText('Travel planner')).toBeInTheDocument();
    expect(screen.getByText('Build a concise itinerary')).toBeInTheDocument();
    expect(screen.getByText('Plan a trip to {{destination}} for {{days}} days.')).toBeInTheDocument();
    expect(screen.getByText('destination')).toBeInTheDocument();
    expect(screen.getByText('days')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Use prompt' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'More actions for Travel planner' }));
    expect(screen.getByRole('menuitem', { name: 'Edit' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Delete' })).toBeInTheDocument();
  });
});
