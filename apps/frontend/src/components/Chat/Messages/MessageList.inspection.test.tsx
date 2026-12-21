import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import type { RunDto } from '@gaia-framework/browser-sdk';
import type { ChatMessage } from '../../../types';
import { RunDock } from '../Companion/RunDock';
import MessageList from './MessageList';

const service = vi.hoisted(() => ({ getRunInspection: vi.fn() }));
vi.mock('../../../hooks/useServices', () => ({ useServices: () => ({ runChatService: service }) }));
vi.mock('../../../hooks/useTheme', () => ({ useTheme: () => ({ theme: 'light' }) }));
vi.mock('../../../hooks/useVoices', () => ({ default: () => ({}) }));
vi.mock('../../../hooks/audio/useAudio', () => ({ useAudio: () => ({ volume: 1 }) }));

const request: ChatMessage = { id: 'request', role: 'user', content: [{ type: 'text', text: 'First request' }] };
const run: RunDto = { id: 'run', conversationId: 'chat', triggerMessageId: request.id, status: 'running' };

beforeEach(() => { service.getRunInspection.mockReset().mockReturnValue(new Promise(() => {})); });

it.each(['failed', 'cancelled'] as const)('offers one inspection after the original request for a %s run without a reply', async status => {
  const user = userEvent.setup();
  const terminal = { ...run, status };
  const messages: ChatMessage[] = [request, { ...request, id: 'later', content: [{ type: 'text', text: 'Later request' }] }];
  const props = { messages, runs: [terminal, terminal, { ...terminal, id: 'older', triggerMessageId: 'offscreen' }] };
  const view = render(<MessageList {...props} showRunStatusAndDuration={false} />);
  expect(screen.queryByRole('group', { name: 'Run status' })).toBeNull();
  view.rerender(<MessageList {...props} />);
  const row = screen.getByRole('group', { name: 'Run status' });
  expect(row.previousElementSibling).toHaveTextContent('First request');
  expect(row.nextElementSibling).toHaveTextContent('Later request');
  await user.click(within(row).getByRole('button', { name: 'Inspect run' }));
  expect(service.getRunInspection).toHaveBeenCalledWith(run.id, expect.any(AbortSignal));
});

it('keeps inspection available when the inline companion replaces the active status row', async () => {
  const user = userEvent.setup();
  const dock = { runId: run.id, conversationId: 'chat', mount: vi.fn() };
  const stream: ChatMessage = { runId: run.id, role: 'assistant', isStreaming: true, content: [] };
  const chat = (enabled: boolean, showStatus = true) => (
    <RunDock.Provider value={enabled ? dock : null}>
      <MessageList conversationId="chat" messages={[request, stream]} runs={[run]} showRunStatusAndDuration={showStatus} />
    </RunDock.Provider>
  );
  const view = render(chat(true, false));
  expect(screen.queryByRole('button', { name: 'Inspect run' })).toBeNull();
  view.rerender(chat(true));
  expect(screen.queryByRole('group', { name: 'Run status' })).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Inspect run' }));
  expect(service.getRunInspection).toHaveBeenCalledWith(run.id, expect.any(AbortSignal));
  const dialog = screen.getByRole('dialog');
  view.rerender(chat(false));
  expect(screen.getByRole('dialog')).toBe(dialog);
  await user.keyboard('{Escape}');
  expect(screen.getByRole('button', { name: 'Inspect run' })).toHaveFocus();
});

it('retains the open inspector through streaming, persistence and replacement of the launcher', async () => {
  const user = userEvent.setup();
  const view = render(<MessageList conversationId="chat" messages={[request]} runs={[run]}
    pendingRun={{ runId: run.id, conversationId: 'chat', createdAt: 'local', recoveryState: 'attached' }} />);
  await user.click(screen.getByRole('button', { name: 'Inspect run' }));
  const dialog = screen.getByRole('dialog');
  const signal = service.getRunInspection.mock.calls[0][1];
  const stream: ChatMessage = { runId: run.id, role: 'assistant', isStreaming: true, content: [] };
  view.rerender(<MessageList conversationId="chat" messages={[request, stream]} runs={[run]} />);
  expect(screen.getByRole('dialog')).toBe(dialog);
  const answer: ChatMessage = { id: 'answer', role: 'assistant', content: [{ type: 'text', text: 'Saved response' }] };
  view.rerender(<MessageList conversationId="chat" messages={[request, answer]}
    runs={[{ ...run, status: 'completed', resultMessageId: answer.id }]} />);
  expect(screen.getByRole('dialog')).toBe(dialog);
  expect(signal.aborted).toBe(false);
  expect(service.getRunInspection).toHaveBeenCalledOnce();
  await user.keyboard('{Escape}');
  expect(signal.aborted).toBe(true);
  expect(screen.queryByRole('button', { name: 'Inspect run' })).toBeNull();
  const more = screen.getByRole('button', { name: 'More' });
  expect(more).toHaveFocus();
  await user.keyboard('{Enter}');
  await user.click(screen.getByRole('menuitem', { name: 'Inspect run' }));
  expect(service.getRunInspection).toHaveBeenLastCalledWith(run.id, expect.any(AbortSignal));
  view.rerender(<MessageList conversationId="different" messages={[]} />);
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(service.getRunInspection.mock.calls[1][1].aborted).toBe(true);
});
