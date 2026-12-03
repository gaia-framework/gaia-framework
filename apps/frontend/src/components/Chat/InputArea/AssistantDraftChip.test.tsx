import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Assistant } from '@gaia-framework/browser-sdk';
import AssistantDraftChip from './AssistantDraftChip';

const assistant = { id: 'reviewer', name: 'Reviewer', model: 'test/model', description: 'Reviews your work',
  instructions: 'Review carefully', createdAt: '2026-10-25T00:00:00Z', createdBy: 'owner' } satisfies Assistant;

describe('assistant chip integration', () => {
  it('omits the chip when no assistant is selected', () => {
    const { container } = render(<AssistantDraftChip assistant={null} hasConversation={false} onClear={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });

  it.each([false, true])('opens real assistant details and keeps clear-selection ownership when conversation exists: %s', async (hasConversation) => {
    const onClear = vi.fn();
    render(<AssistantDraftChip assistant={assistant} hasConversation={hasConversation} onClear={onClear} />);
    fireEvent.mouseOver(screen.getByRole('button', { name: 'View details for Reviewer' }));
    const tooltip = await screen.findByRole('tooltip');
    expect(tooltip).toHaveTextContent('Reviewer'); expect(tooltip).toHaveTextContent('test/model');
    expect(tooltip).toHaveTextContent('Reviews your work');
    if (hasConversation) expect(screen.queryByRole('button', { name: 'Clear Reviewer assistant selection' })).not.toBeInTheDocument();
    else {
      fireEvent.click(screen.getByRole('button', { name: 'Clear Reviewer assistant selection' }));
      expect(onClear).toHaveBeenCalledOnce();
    }
  });
});
