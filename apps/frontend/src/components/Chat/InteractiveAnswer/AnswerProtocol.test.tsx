import { render, screen } from '@testing-library/react';
import { AgentToRendererMessageSchema, MessageProcessor } from '@a2ui/web_core/v1_0';
import { afterEach, describe, expect, it, vi } from 'vitest';
import AnswerSurface from './AnswerSurface';
import CompositionSurface from './CompositionSurface';
import { resolveBlocks, type Composition } from './composition';

afterEach(() => vi.restoreAllMocks());

describe('A2UI protocol compatibility', () => {
  it('renders both saved formats through strict 1.0 messages and binds only to local data', async () => {
    const process = vi.spyOn(MessageProcessor.prototype, 'processMessagesWithErrors');
    const item = { label: 'Pack', value: '', detail: '' };
    render(<AnswerSurface invocation="old" answer={{
      version: 1, title: 'Travel',
      sections: [{ kind: 'checklist', heading: 'Trip', items: [item, { ...item, label: 'Check in' }] }],
    }} />);
    expect(await screen.findByRole('checkbox', { name: /Pack/ })).toBeVisible();

    const answer: Composition = {
      version: 2, title: 'Trip cost',
      nodes: [
        { id: 'nights', parent: '', kind: 'input', label: 'Nights', value: '3', items: [] },
        { id: 'total', parent: '', kind: 'metric', label: 'Total', value: '={nights}*80', items: [] },
      ],
    };
    const surface = (nights: string) => (
      <CompositionSurface answer={answer} invocation="new" onChange={vi.fn()}
        blocks={resolveBlocks(answer, new Map([['nights', nights]]))} />
    );
    const view = render(surface('3'));
    expect(screen.getByRole('region', { name: 'Total' })).toHaveTextContent('240');
    view.rerender(surface('5'));
    expect(screen.getByRole('region', { name: 'Total' })).toHaveTextContent('400');

    const messages = process.mock.calls
      .flatMap(([payload]) => Array.isArray(payload) ? payload : [payload])
      .map(message => AgentToRendererMessageSchema.parse(message));
    expect(messages.filter(message => 'createSurface' in message)).toHaveLength(2);
    for (const message of messages) {
      expect(message.version).toBe('1.0');
      expect('createSurface' in message || 'updateComponents' in message || 'updateDataModel' in message).toBe(true);
    }
    const layouts = messages.flatMap(message => 'updateComponents' in message ? message.updateComponents.components : []);
    expect(layouts).toContainEqual(expect.objectContaining({ value: { '@path': '/blocks/1/value' } }));
  });
});
