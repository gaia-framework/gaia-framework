import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ChatContentItem, ToolInvocationContentItem } from '../../../types';
import Message from '../Messages/Message';
import { planAnswers } from './appendAnswers';
import { indexAnswers } from './AnswerHistory';

const appendAnswers = (content: ChatContentItem[]) => planAnswers(content).groups;

vi.mock('../../../hooks/audio/useAudio', () => ({ useAudio: () => ({ volume: 1 }) }));
vi.mock('../../../hooks/useServices', () => ({ useServices: () => ({}) }));
vi.mock('../../../hooks/useVoices', () => ({ default: () => ({}) }));
vi.mock('../../../hooks/useTheme', () => ({ useTheme: () => ({ theme: 'light' }) }));
vi.mock('../Messages/CodeBlock', () => ({ default: () => null }));

const base = { parent: '', kind: 'text', label: '', value: 'Take the lake path', items: [] };
const title = 'Trail plan';
const result = (id: string, count = 1, value = base.value) => ({
  value: {
    version: 2, title,
    nodes: Array.from({ length: count }, (_, index) => ({ ...base, id: id + index, value })),
  },
});
function call(toolInvocationId: string, displayResult: unknown = result(toolInvocationId)): ToolInvocationContentItem {
  return {
    type: 'tool_invocation', toolId: 'interactiveAnswers', functionName: 'present_ui',
    status: 'completed', toolInvocationId, displayResult,
  };
}

describe('interactive work per message', () => {
  it('keeps voice, user messages and duplicate calls out of the interactive history', () => {
    const first = call('plan');
    const second = call('plan');
    const entries = indexAnswers([
      { role: 'user', content: [call('user')] },
      { role: 'assistant', voice: { sessionId: 'session', kind: 'spoken' }, content: [call('voice')] },
      { role: 'assistant', content: [first, second] },
    ], 'test');
    expect([...entries.keys()]).toEqual([first]);
  });

  it('counts malformed completed calls and keeps pending approvals separate', () => {
    const pending = { ...call('review'), status: 'requires_approval' as const };
    const invalid = ['one', 'two', 'three', 'four'].map(id => call(id, { value: {} }));
    const extra = call('extra');
    const plan = planAnswers([...invalid, pending, extra]);
    expect(plan.limitedAt).toBe(extra);
    expect(plan.documents.has(pending)).toBe(false);
    expect([...plan.documents.values()]).toEqual([undefined, undefined, undefined, undefined]);
  });

  it('checks the original calls before appending and never reads a fifth result', () => {
    const calls = ['a', 'b', 'c', 'd'].map(id => call(id));
    const fifth = call('extra');
    Object.defineProperty(fifth, 'displayResult', { get() { throw new Error('Parsed an excess call'); } });
    const content = [...calls, fifth, call('sixth')];
    const plan = planAnswers(content);
    expect(plan.limitedAt).toBe(fifth);
    expect(plan.groups.get(calls[0])?.calls).toEqual(calls);
    const later = call('next', { value: { ...result('next').value, revises: 'previous' } });
    const history = indexAnswers([
      { role: 'assistant', content },
      { role: 'assistant', content: [later] },
    ], 'test');
    expect([...history.keys()]).toEqual([calls[0], later]);
    expect(history.get(later)?.previous?.parts.map(part => part.invocation)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('counts both saved formats and resets at the next message', () => {
    const row = { label: 'Guide', value: '', detail: '' };
    const legacy = call('old', { value: {
      version: 1, title, sections: [{ kind: 'checklist', heading: 'Prep', items: [row, row] }],
    } });
    const calls = [legacy, call('a', result('a', 48)), call('b', result('b', 15))];
    expect(planAnswers(calls).limitedAt).toBeUndefined();
    const excess = call('over');
    expect(planAnswers([...calls, excess]).limitedAt).toBe(excess);
    expect(planAnswers([excess]).limitedAt).toBeUndefined();
  });

  it('bounds aggregate item count independently of component count', () => {
    const table = (id: string, count: number) => {
      const doc = result(id, count);
      const nodes = doc.value.nodes.map(node => ({
        ...node, kind: 'table', items: Array(16).fill({ label: 'Town', value: '1', detail: '' }),
      }));
      return call(id, { value: { ...doc.value, nodes } });
    };
    const a = table('a', 6);
    const b = table('b', 4);
    const excess = table('c', 1);
    expect(planAnswers([a, b, excess]).limitedAt).toBe(excess);
  });

  it('counts UTF-8 bytes and stops at the first overflow even if later calls would fit', () => {
    const a = call('a', result('a', 9, '日'.repeat(620)));
    const b = call('b', result('b', 9, '日'.repeat(620)));
    const plan = planAnswers([a, b, call('small')]);
    expect(plan.limitedAt).toBe(b);
    expect([...plan.documents.keys()]).toEqual([a]);
  });

  it('shows one notice across streaming and reload while keeping unrelated content and controls', async () => {
    const calls = ['a', 'b', 'c', 'd', 'e', 'f'].map(id => call(id, { value: {
      version: 2, title: 'Lesson ' + id,
      nodes: [{ ...base, id, kind: 'checkbox', label: 'Task ' + id, value: 'false' }],
    } }));
    const first = { role: 'assistant' as const, content: calls.slice(0, 4) };
    const view = render(<Message message={{ ...first, isStreaming: true }} />);
    const checkbox = await screen.findByRole('checkbox', { name: 'Task a' }, { timeout: 6000 });
    fireEvent.click(checkbox);
    const content: ChatContentItem[] = [
      ...calls, { type: 'text', text: 'All lessons are listed above.' },
      { ...call('other'), functionName: 'lookup', toolId: 'search' },
    ];
    view.rerender(<Message message={{ ...first, content, isStreaming: true }} showToolInvocations={false} />);
    expect(screen.getAllByText(/reached its interactive limit/)).toHaveLength(1);
    expect(screen.getByText('All lessons are listed above.')).toBeVisible();
    expect(screen.getAllByRole('checkbox')).toHaveLength(4);
    expect(screen.queryByText('Lesson e')).toBeNull();
    view.rerender(<Message message={{ ...first, content: structuredClone(content) }} />);
    expect(checkbox).toBeChecked();
    expect(screen.getByText('lookup')).toBeVisible();
    expect(screen.getAllByText(/reached its interactive limit/)).toHaveLength(1);
  });
});

describe('appending interactive answers', () => {
  it('adds sections to the original surface while retaining user input, annotations and per-call details', async () => {
    const slider = { ...base, kind: 'slider', id: 'miles', label: 'Distance', value: '4|0|10|1' };
    const first = call('one', { value: { version: 2, title, nodes: [slider] } });
    const second = call('two');
    const message = { role: 'assistant' as const, content: [first, second] };
    const view = render(<Message message={{ ...message, content: [first] }} />);
    const header = screen.getByRole('button', { name: title });
    const input = await screen.findByRole('slider', { name: 'Distance' }, { timeout: 6000 });
    fireEvent.change(input, { target: { value: '7' } });

    const annotations = new Map([[second, { before: <span>Before</span>, after: <span>After</span> }]]);
    view.rerender(<Message message={message} contentAnnotations={annotations} />);
    expect(screen.getByRole('button', { name: title })).toBe(header);
    expect(await screen.findByText(base.value)).toBeVisible();
    expect(screen.getByRole('slider', { name: 'Distance' })).toHaveValue('7');
    expect(screen.getByText('Before')).toBeVisible();
    expect(screen.getByText('After')).toBeVisible();
    expect(screen.getAllByLabelText('Copy sanitized tool result as JSON')).toHaveLength(2);

    view.rerender(<Message message={message} showToolInvocations={false} />);
    expect(screen.getByRole('button', { name: title })).toBe(header);
    expect(screen.queryByText('Tool details')).toBeNull();
  });

  it('keeps a paged table usable while streaming text settles into the saved answer', async () => {
    const table = {
      ...base, kind: 'table', id: 'list', label: 'Landmark | Year | City', value: '',
      items: Array.from({ length: 8 }, (_, i) => ({ label: 'Tower ' + i, value: String(2000 + i), detail: 'Tokyo' })),
    };
    const first = call('one', { value: { version: 2, title, nodes: [table] } });
    const message = { role: 'assistant' as const, content: [first] };
    const view = render(<Message message={{ ...message, isStreaming: true }} />);
    const next = await screen.findByRole('button', { name: 'Next page' });
    expect(screen.getByRole('columnheader', { name: 'Year' })).toBeVisible();
    fireEvent.click(next);
    expect(screen.getByText('7–8 of 8')).toBeVisible();

    view.rerender(<Message message={{ ...message, id: 'saved', content: [
      { ...structuredClone(first), contentItemId: 'saved-table' },
      { type: 'text', text: 'Explore the towers.' },
    ] }} />);
    expect(screen.getByText('7–8 of 8')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Next page' })).toBe(next);
  });

  it('keeps the original order for multiple completed calls and breaks even on hidden content', () => {
    const calls = ['first', 'second', 'third'].map(id => call(id));
    const grouped = appendAnswers(calls);
    expect(grouped.get(calls[2])).toBe(grouped.get(calls[0]));
    expect(grouped.get(calls[0])?.calls).toEqual(calls);
    expect(grouped.get(calls[0])?.result.value.nodes.map(node => node.id)).toEqual(['first0', 'second0', 'third0']);
    const breaks: ChatContentItem[] = [
      { type: 'text', text: 'new section' },
      { type: 'reasoning_text', text: 'hidden' },
      { ...calls[1], toolId: 'other' },
      { ...calls[1], functionName: 'other' },
      { ...calls[1], status: 'executing' },
      { ...calls[1], status: 'failed' },
      { ...calls[1], pendingApproval: {
        approvalRequestId: 'a', checkpointId: 'c', status: 'pending', summary: '', createdAt: '', gatedToolCalls: [],
      } },
    ];
    for (const item of breaks) expect(appendAnswers([calls[0], item, calls[2]]).size).toBe(0);
  });

  it('leaves other titles, legacy, unsafe or oversized results separate and never renders arguments', () => {
    const first = call('first');
    const second = result('second');
    for (const displayResult of [
      { value: { ...second.value, title: 'New plan' } },
      { value: { version: 1, title, sections: [] } },
      { ...second, redactions: [{}] }, { ...second, collapsed: [{}] },
      result('first'), result('second', 1, 'Distance: {first0}'), result('second', 48),
    ]) {
      expect(appendAnswers([first, call('second', displayResult)]).size).toBe(0);
    }
    expect(appendAnswers([first, call('first', second)]).size).toBe(0);
    expect(appendAnswers([first, { ...call('second'), displayResult: undefined, displayArguments: second }]).size).toBe(0);
    const bytes = (id: string) => call(id, result(id, 18, 'x'.repeat(700)));
    expect(appendAnswers([bytes('first'), bytes('second')]).size).toBe(0);
  });
});
