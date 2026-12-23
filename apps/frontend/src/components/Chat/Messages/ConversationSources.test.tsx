import { fireEvent, render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { ConversationSources } from './ConversationSources';

const getPage = vi.fn();
const messageService = { getPage };
vi.mock('../../../hooks/useServices', () => ({ useServices: () => ({ messageService }) }));

function renderSource(timestamp?: string) {
  const source = { conversationId: 'chat', messageId: 'turn', title: 'Launch', timestamp };
  return render(<MemoryRouter><ConversationSources origin="current"
    message={{ id: 'reply', role: 'assistant', content: [], conversationSources: [source] }} /></MemoryRouter>);
}

describe('ConversationSources', () => {
  it('labels same-minute citations and never reopens a hidden preview on expand', async () => {
    const source = { title: 'Release', timestamp: '2026-12-21T15:00:00Z' };
    const conversationSources = ['one', 'two'].map(id => ({ ...source, conversationId: id, messageId: id }));
    getPage.mockResolvedValueOnce({ messages: [{ id: 'two', content: [{ type: 'text', text: 'Decision' }] }] });
    const { getByRole, findByText, queryByText } = render(<MemoryRouter>
      <ConversationSources origin="active" message={{ id: 'answer', role: 'assistant', content: [], conversationSources }} />
    </MemoryRouter>);

    expect(getByRole('button', { name: /Source 1 · Release/ })).toBeInTheDocument();
    fireEvent.click(getByRole('button', { name: /more source/ }));
    fireEvent.click(getByRole('button', { name: /Source 2 · Release/ }));
    expect(await findByText('Decision')).toBeVisible();
    expect(getByRole('link')).toHaveAttribute('href', '/conversations/two?messageId=two&fromChat=active&fromAnswer=answer');
    fireEvent.click(getByRole('button', { name: /fewer/ }));
    fireEvent.click(getByRole('button', { name: /more source/ }));
    expect(queryByText('Decision')).toBeNull();
    expect(getPage).toHaveBeenCalledTimes(1);
  });

  it('rechecks an open excerpt on return and removes the link when access was withdrawn', async () => {
    getPage.mockResolvedValueOnce({ messages: [{ id: 'turn', content: [{ type: 'text', text: 'Earlier decision' }] }] })
      .mockRejectedValueOnce({ status: 404 });
    const { findByText, getByRole, queryByRole, queryByText } = renderSource();
    fireEvent.click(getByRole('button'));
    expect(await findByText('Earlier decision')).toBeVisible();
    expect(getByRole('link')).toBeVisible();
    fireEvent(document, new Event('visibilitychange'));
    expect(queryByText('Earlier decision')).toBeNull();
    expect(await findByText('This source is no longer available.')).toBeVisible();
    expect(queryByRole('link')).toBeNull();
  });

  it('lets a reader retry a temporary preview failure without leaving the answer', async () => {
    getPage.mockRejectedValueOnce({ status: 503 }).mockResolvedValueOnce({
      messages: [{ id: 'turn', content: [{ type: 'text', text: 'Recovered' }] }],
    });
    const { findByRole, getByRole, findByText } = renderSource();
    fireEvent.click(getByRole('button'));
    fireEvent.click(await findByRole('button', { name: 'Retry' }));
    expect(await findByText('Recovered')).toBeVisible();
  });

  it('withholds a preview from the wrong conversation even if the message ID matches', async () => {
    getPage.mockResolvedValueOnce({ messages: [
      { id: 'turn', conversationId: 'different', content: [{ type: 'text', text: 'Unrelated original' }] },
    ] });
    const { findByText, getByRole, queryByText } = renderSource();
    fireEvent.click(getByRole('button'));
    expect(await findByText('This source is no longer available.')).toBeInTheDocument();
    expect(queryByText('Unrelated original')).toBeNull();
  });

  it.each([undefined, 'invalid', '1970-01-01T00:00:00.000Z', '1969-12-31T19:00:00-05:00', '1970-01-01T08:00:00+08:00'])(
    'keeps the source link without displaying an unknown or legacy epoch time (%s)',
    timestamp => {
      const { container, getByRole } = renderSource(timestamp);
      expect(getByRole('button', { name: 'Earlier chat · Launch' })).toBeInTheDocument();
      expect(container.querySelector('time')).toBeNull();
    },
  );

  it.each(['2026-12-21T15:00:00-05:00', '1970-01-01T00:00:00.001Z'])('renders a recorded source date (%s)', timestamp => {
    const { container } = renderSource(timestamp);
    expect(container.querySelector('time')).toHaveAttribute('datetime', timestamp);
  });
});
