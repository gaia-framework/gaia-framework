import type { ContextType } from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { AuthContext } from '../../../contexts/AuthContext';
import { ServicesContext, type ServicesContextValue } from '../../../contexts/ServicesContext';
import type { ChatMessage, ToolInvocationContentItem } from '../../../types';
import ToolInvocationContent from '../Tools/ToolInvocationContent';
import { AnswerHistoryProvider, type Storage } from './AnswerHistory';
import { planAnswers } from './appendAnswers';

type State = Awaited<ReturnType<Storage['api']['getInteractiveState']>>;

function service(seed: Record<string, State> = {}) {
  const saved = new Map(Object.entries(seed));
  return {
    getInteractiveState: vi.fn<Storage['api']['getInteractiveState']>(async (_chat, _message, id) =>
      saved.get(id) ?? { revision: 0, values: {} }),
    putInteractiveState: vi.fn<Storage['api']['putInteractiveState']>(async (_chat, _message, id, state) => {
      const next = { ...state, revision: state.revision + 1 };
      saved.set(id, next);
      return next;
    }),
  };
}

function call(toolInvocationId: string, value: unknown): ToolInvocationContentItem {
  return {
    type: 'tool_invocation', status: 'completed', toolId: 'interactiveAnswers',
    functionName: 'present_ui', toolInvocationId, displayResult: { value },
  };
}

function transcript(api: Storage['api'], messages: ChatMessage[], owner = 'alex') {
  const auth = { currentUser: { id: owner }, loggedIn: true, authResolved: true };
  const services = { messageService: { interactiveState: api } };
  return (
    <AuthContext.Provider value={auth as ContextType<typeof AuthContext>}>
      <ServicesContext.Provider value={services as ServicesContextValue}>
        <AnswerHistoryProvider messages={messages} conversation="trip">
          {messages.map(message => {
            const { groups } = planAnswers(message.content);
            return message.content.map(item => item.type === 'tool_invocation' && (
              <ToolInvocationContent key={item.toolInvocationId} item={item} appended={groups.get(item)}
                fallbackId="fallback" showDetails={false} />
            ));
          })}
        </AnswerHistoryProvider>
      </ServicesContext.Provider>
    </AuthContext.Provider>
  );
}

const item = (label: string, value = '') => ({ label, value, detail: '' });
const tasks = [item('Book train'), item('Pack passport')];
const initial = {
  version: 2, title: 'Japan itinerary',
  nodes: [
    { id: 'stay', parent: '', kind: 'options', label: 'Hotel', value: '120',
      items: [item('Hostel', '120'), item('Ryokan', '180')] },
    { id: 'cost', parent: '', kind: 'metric', label: 'Two nights', value: '={stay}*2', items: [] },
    { id: 'prep', parent: '', kind: 'checklist', label: 'Before the trip', value: '', items: tasks },
    { id: 'notes', parent: '', kind: 'input', label: 'Notes', value: '', items: [] },
  ],
};
const original = { role: 'assistant', id: 'message-one', content: [call('plan', initial)] };

describe('interactive answer history in chat', () => {
  it('saves selected options and checklist progress, then restores the live calculation without free text', async () => {
    const api = service();
    const view = render(transcript(api, [original]));
    const choice = await screen.findByRole('radio', { name: /Ryokan/ }, { timeout: 6000 });
    await screen.findByText('Choices save automatically');
    fireEvent.click(choice);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Book train' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Notes' }), { target: { value: 'Local only' } });
    expect(screen.getByRole('region', { name: 'Two nights' })).toHaveTextContent('360');
    await screen.findByText('Choices saved');
    expect(api.putInteractiveState).toHaveBeenLastCalledWith('trip', 'message-one', 'plan', {
      revision: 0, values: { stay: '1', prep: '10' },
    });

    view.unmount();
    render(transcript(api, [structuredClone(original)]));
    await screen.findByText('Choices saved');
    expect(screen.getByRole('radio', { name: /Ryokan/ })).toBeChecked();
    expect(screen.getByRole('region', { name: 'Two nights' })).toHaveTextContent('360');
    expect(screen.getByRole('checkbox', { name: 'Book train' })).toBeChecked();
    expect(screen.getByRole('textbox', { name: 'Notes' })).toHaveValue('');
  });

  it('hydrates a legacy checklist by section index and writes the next revision', async () => {
    const api = service({ old: { revision: 4, values: { section1: '01' } } });
    const legacy = call('old', {
      version: 1, title: 'Departure', sections: [
        { kind: 'bars', heading: 'Nights', items: [item('Kyoto', '3'), item('Tokyo', '4')] },
        { kind: 'checklist', heading: 'Preparation', items: tasks },
      ],
    });
    render(transcript(api, [{ role: 'assistant', id: 'history', content: [legacy] }]));
    const passport = await screen.findByRole('checkbox', { name: 'Pack passport' }, { timeout: 6000 });
    await waitFor(() => expect(passport).toBeChecked());
    expect(screen.getByText('1 of 2 done')).toBeVisible();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Book train' }));
    await waitFor(() => expect(api.putInteractiveState).toHaveBeenCalledWith('trip', 'history', 'old', {
      revision: 4, values: { section1: '11' },
    }));
  });

  it('remounts on owner change even when the conversation, invocation and service are reused', async () => {
    const api = service();
    api.getInteractiveState.mockResolvedValueOnce({ revision: 1, values: { stay: '1', prep: '10' } });
    const view = render(transcript(api, [original]));
    await screen.findByText('Choices saved');
    const notes = screen.getByRole('textbox', { name: 'Notes' });
    fireEvent.change(notes, { target: { value: 'Local only' } });
    expect(screen.getByRole('radio', { name: /Ryokan/ })).toBeChecked();

    view.rerender(transcript(api, [original], 'jamie'));
    await screen.findByText('Choices save automatically');
    expect(notes).not.toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Notes' })).toHaveValue('');
    expect(screen.getByRole('radio', { name: /Hostel/ })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Book train' })).not.toBeChecked();
    expect(api.putInteractiveState).not.toHaveBeenCalled();
  });

  it('carries compatible selections into a revision and navigates between the original and updated answers', async () => {
    const api = service({ plan: { revision: 2, values: { stay: '1', prep: '10' } } });
    const [stay, cost, prep] = initial.nodes;
    const update = call('revision', {
      version: 2, title: 'Revised itinerary', revises: 'previous',
      nodes: [
        { ...stay, items: [item('Ryokan', '210'), item('Hostel', '120')] },
        cost,
        { ...prep, items: [...tasks].reverse() },
      ],
    });
    render(transcript(api, [
      original,
      { role: 'user', id: 'request', content: [{ type: 'text', text: 'Update the room prices.' }] },
      { role: 'assistant', id: 'message-two', content: [update] },
    ]));
    await waitFor(() => expect(api.putInteractiveState).toHaveBeenCalledWith('trip', 'message-two', 'revision', {
      revision: 0, values: { stay: '0', prep: '01' },
    }));
    const before = within(screen.getByRole('region', { name: 'Japan itinerary' }));
    const after = within(screen.getByRole('region', { name: 'Revised itinerary' }));
    expect(before.getByRole('region', { name: 'Two nights' })).toHaveTextContent('360');
    expect(after.getByRole('region', { name: 'Two nights' })).toHaveTextContent('420');
    expect(after.getByRole('checkbox', { name: 'Book train' })).toBeChecked();
    const first = before.getByRole('button', { name: 'Japan itinerary' });
    const second = after.getByRole('button', { name: 'Revised itinerary' });
    first.scrollIntoView = vi.fn();
    second.scrollIntoView = vi.fn();
    fireEvent.click(before.getByRole('button', { name: /Updated version/ }));
    expect(second).toHaveFocus();
    fireEvent.click(after.getByRole('button', { name: /Previous version/ }));
    expect(first).toHaveFocus();
  });
});
