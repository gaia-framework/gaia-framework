import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import Message from './Message';
import type { ChatMessage } from '../../../types';

vi.mock('../../../hooks/useTheme', () => ({ useTheme: () => ({ theme: 'light' }) }));
vi.mock('../../../hooks/useVoices', () => ({ default: () => ({}) }));
vi.mock('../../../hooks/useServices', () => ({ useServices: () => ({}) }));
vi.mock('../../../hooks/audio/useMessagePlayback', () => ({ useMessagePlayback: () => ({ status: 'idle' }) }));
vi.mock('../../../hooks/audio/useVoiceRecordingPlayback', () => ({ useVoiceRecordingPlayback: () => ({}) }));

describe('Message Markdown identity', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each(['text', 'reasoning_text'] as const)('retains code copy feedback when %s updates', async type => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    const markdown = '```typescript\nconst answer = 42;\n```';
    const message: ChatMessage = {
      id: 'streaming-code', role: 'assistant', isStreaming: true,
      content: [{ type, text: markdown }],
    };
    const view = render(<Message message={message} />);
    if (type === 'reasoning_text') fireEvent.click(screen.getByRole('button', { name: 'Show Reasoning' }));
    const button = screen.getByRole('button', { name: 'Copy' });
    fireEvent.click(button);
    await act(async () => {});
    expect(screen.getByRole('button', { name: 'Copied!' })).toBe(button);

    view.rerender(<Message message={{ ...message, content: [{ type, text: markdown + '\nUpdated explanation.' }] }} />);

    expect(screen.getByRole('button', { name: 'Copied!' })).toBe(button);
    expect(screen.getByText('Updated explanation.')).toBeVisible();
    expect(writeText).toHaveBeenCalledExactlyOnceWith('const answer = 42;\n');
  });
});
