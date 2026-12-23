import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '../../../types';
import MessageList from './MessageList';
import ToolInvocationContent from '../Tools/ToolInvocationContent';

const mediaService = vi.hoisted(() => ({
  getMedia: vi.fn(),
  listImageModels: vi.fn().mockResolvedValue({ models: [] }),
}));
vi.mock('../../../hooks/useServices', () => ({ useServices: () => ({ mediaService }) }));
vi.mock('../../Modals/ImageModal', () => ({ default: () => null }));
vi.mock('./Message', () => ({ default: ({ message }: { message: ChatMessage }) => <>
  {message.content.map((item, index) => item.type === 'tool_invocation'
    ? <ToolInvocationContent key={item.toolInvocationId} fallbackId={`tool-${index}`} item={item} />
    : item.type === 'text' ? <p key={index}>{item.text}</p> : null)}
</> }));

describe('Streaming image row identity', () => {
  it('keeps the uploaded image mounted when task history adds its canonical content ID', () => {
    const initial: ChatMessage = { id: 'voice-input', role: 'user', content: [
      { type: 'image', mediaId: 'uploaded', url: 'data:image/png;base64,bG9jYWw=' },
    ] };
    const { rerender, container } = render(<MessageList messages={[initial]} />);
    const preview = screen.getByRole('img');
    fireEvent.load(preview);
    rerender(<MessageList messages={[{ ...initial, sequence: 4,
      content: initial.content.map(item => ({ ...item, contentItemId: 'canonical-image' })),
    }]} />);
    expect(screen.getByRole('img')).toBe(preview);
    expect(container.querySelector('.spinner-container')).toBeNull();
  });
  it.each(['generate_image', 'edit_image'])('does not remount %s when text arrives or the assistant gains its persisted ID', (functionName) => {
    const initial = { renderKey: 'local-assistant', role: 'assistant', isStreaming: true, content: [
      { type: 'tool_invocation' as const, toolInvocationId: 'image-tool-1', toolId: 'image-tool', functionName, status: 'completed' as const,
        displayResult: { value: { images: [{ type: 'image', mediaId: 'image-1', url: '/edited.png' }] }, redactions: [], collapsed: [] } },
    ] };
    const { rerender } = render(<MessageList messages={[initial]} />);
    const preview = screen.getByRole('img');
    fireEvent.load(preview);
    const withText = { ...initial, content: [...initial.content, { type: 'text' as const, text: 'Done.' }] };
    rerender(<MessageList messages={[withText]} />);
    expect(screen.getByRole('img')).toBe(preview);
    rerender(<MessageList messages={[{ ...withText, id: 'database-assistant', sequence: 2, isStreaming: false }]} />);
    expect(screen.getByRole('img')).toBe(preview);
    expect(screen.getByText('Done.')).toBeVisible();
  });
});
