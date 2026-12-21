import { StrictMode } from 'react';
import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import InteractiveAnswer from './InteractiveAnswer';
import { parseAnswer } from './answerSchema';
import { hasRenderableToolContent, retainToolContent } from '../../../utils/toolPresentation';
import { personalChatTools } from '../../../utils/runTools';

const section = {
  kind: 'checklist',
  heading: 'Before departure',
  items: [
    { label: 'Pack bag', detail: 'Include spare socks', value: '' },
    { label: 'Book train', detail: '', value: '' },
  ],
};
const value = { version: 1, title: 'Trip plan', sections: [section] };

describe('Interactive answers', () => {
  it('mounts a native checklist, preserves progress on live updates and isolates unauthenticated mounts', async () => {
    const view = render(<StrictMode><InteractiveAnswer result={{ value }} invocation="trip" /></StrictMode>);
    const task = await screen.findByRole('checkbox', { name: /Pack bag/ }, { timeout: 4000 });
    fireEvent.click(task);
    expect(screen.getByText('1 of 2 done')).toBeVisible();
    view.rerender(<StrictMode><InteractiveAnswer result={structuredClone({ value })} invocation="trip" /></StrictMode>);
    expect(task).toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: 'Trip plan' }));
    expect(task).not.toBeVisible();
    view.unmount();

    render(<InteractiveAnswer result={{ value }} invocation="trip" />);
    const fresh = await screen.findByRole('checkbox', { name: /Pack bag/ });
    expect(fresh).not.toBeChecked();
    fireEvent.click(fresh);
    fireEvent.click(screen.getByRole('button', { name: 'Reset checklist' }));
    expect(screen.getByText('0 of 2 done')).toBeVisible();
  });

  it('renders multiple sections from one surface and keeps interactions local', async () => {
    const items = ['2', '7', '3', '5'].map((v, i) => ({ label: 'Day ' + i, detail: 'Notes', value: v }));
    const sections = [
      { kind: 'bars', heading: 'Miles', items },
      { kind: 'comparison', heading: 'Options', items },
      { kind: 'quiz', heading: 'Review', items: [
        { label: 'What is the capital of France?', detail: 'Paris', value: '' },
        { label: 'Capital of Japan?', detail: 'Tokyo', value: '' },
      ] },
    ];
    render(<InteractiveAnswer result={{ value: { ...value, sections } }} invocation="multi" />);
    const chart = within(await screen.findByRole('region', { name: 'Miles' }));
    fireEvent.click(chart.getByText('Highest first'));
    expect(chart.getAllByText(/Day/)[0]).toHaveTextContent('Day 1');
    const compare = within(screen.getByRole('region', { name: 'Options' }));
    fireEvent.click(compare.getByRole('button', { name: 'Day 2' }));
    expect(compare.getAllByText('Notes')).toHaveLength(1);
    fireEvent.click(compare.getByText('Show all'));
    expect(compare.getAllByText('Notes')).toHaveLength(4);
    expect(screen.getByText('Paris')).not.toBeVisible();
    fireEvent.click(screen.getByText('Reveal answer'));
    expect(screen.getByText('Paris')).toBeVisible();
    fireEvent.click(screen.getByLabelText('Next card'));
    expect(screen.getByText('Tokyo')).not.toBeVisible();
  });

  it('offers the complete text on demand without losing checklist state', async () => {
    render(<InteractiveAnswer result={{ value }} invocation="switch" />);
    const task = await screen.findByRole('checkbox', { name: /Pack bag/ });
    fireEvent.click(task);
    const toggle = screen.getByRole('button', { name: 'Text view' });
    fireEvent.click(toggle);
    expect(task).not.toBeVisible();
    const list = screen.getByRole('list');
    expect(list).toHaveTextContent('Done · Pack bag — Include spare socks');
    expect(list).toHaveTextContent('To do · Book train');
    fireEvent.click(toggle);
    expect(task).toBeVisible();
    expect(task).toBeChecked();
  });

  it('leaves redacted or collapsed records out of both views', () => {
    for (const field of ['redactions', 'collapsed']) {
      expect(parseAnswer({ value, [field]: [{ path: '/title' }] })).toBeUndefined();
    }
  });

  it('rejects unknown components, malformed or oversized content, bindings and injected actions', () => {
    for (const invalid of [
      { ...value, version: 2 }, { ...value, sections: [] }, { ...value, title: 'a'.repeat(91) },
      { ...value, title: { path: '/settings' } }, { ...value, action: 'run' },
      ...[{ kind: 'iframe' }, { kind: 'bars' }, { kind: 'quiz' }, { items: Array(9).fill(section.items[0]) },
        { items: [...section.items, { ...section.items[0], onClick: 'run()' }] },
      ].map(extra => ({ ...value, sections: [{ ...section, ...extra }] })),
    ]) expect(parseAnswer({ value: invalid })).toBeUndefined();
  });

  it('shows content as inert text and never executes HTML', async () => {
    const title = '<img src="https://example.invalid" onerror="alert(1)">';
    const { container } = render(<InteractiveAnswer result={{ value: { ...value, title } }} invocation="markup" />);
    expect(await screen.findByText(title)).toBeVisible();
    expect(container.querySelector('img')).toBeNull();
  });

  it('keeps the actual tool result when diagnostics are hidden and respects model support', () => {
    const item = {
      type: 'tool_invocation' as const, status: 'completed' as const, toolInvocationId: '123',
      toolId: 'interactiveAnswers', functionName: 'present_ui', displayResult: { value },
    };
    expect(retainToolContent(item, false)).toBe(true);
    expect(hasRenderableToolContent(item, false)).toBe(true);
    expect(hasRenderableToolContent({ ...item, status: 'failed' }, false)).toBe(false);
    expect(hasRenderableToolContent({ ...item, toolId: 'untrusted' }, false)).toBe(false);
    const tools = ['search', 'present_ui'];
    expect(personalChatTools(tools, true)).toEqual(tools);
    expect(personalChatTools(tools, false)).toEqual(['search']);
    expect(personalChatTools(tools)).toEqual(['search']);
    expect(personalChatTools([], true)).toEqual([]);
  });
});
