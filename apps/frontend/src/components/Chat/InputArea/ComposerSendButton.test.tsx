import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import ComposerSendButton from './ComposerSendButton';

type Props = ComponentProps<typeof ComposerSendButton>;

const idle: Props = {
  voiceInput: { active: false, ready: false, busy: false },
  isWaitingForResponse: false,
  isStoppingRun: false,
  isActiveRunCancelling: false,
  isUpdatingConversationModel: false,
  hasText: false,
  hasAttachments: false,
  onSend: () => undefined,
  onStop: () => undefined,
};

const cases: Array<{ name: string; props: Partial<Props>; label: string; disabled: boolean; stops?: boolean }> = [
  { name: 'empty chat draft', props: {}, label: 'Send message', disabled: true },
  { name: 'text chat draft', props: { hasText: true }, label: 'Send message', disabled: false },
  { name: 'attachment-only chat draft', props: { hasAttachments: true }, label: 'Send message', disabled: true },
  { name: 'model update', props: { hasText: true, isUpdatingConversationModel: true }, label: 'Send message', disabled: true },
  { name: 'running response', props: { isWaitingForResponse: true }, label: 'Stop response', disabled: false, stops: true },
  { name: 'pending cancellation request', props: { isWaitingForResponse: true, isStoppingRun: true }, label: 'Stop response', disabled: true, stops: true },
  { name: 'cancelling response', props: { isWaitingForResponse: true, isActiveRunCancelling: true }, label: 'Stop response', disabled: true, stops: true },
  { name: 'empty ready call', props: { voiceInput: { active: true, ready: true, busy: false } }, label: 'Send to call', disabled: true },
  { name: 'call starting', props: { hasText: true, voiceInput: { active: true, ready: false, busy: false } }, label: 'Send to call', disabled: true },
  { name: 'call uploading', props: { hasText: true, voiceInput: { active: true, ready: true, busy: true } }, label: 'Send to call', disabled: true },
  { name: 'text in ready call', props: { hasText: true, voiceInput: { active: true, ready: true, busy: false } }, label: 'Send to call', disabled: false },
  { name: 'image-only call while another Run cancels', props: { hasAttachments: true, isWaitingForResponse: true,
    isStoppingRun: true, isActiveRunCancelling: true, isUpdatingConversationModel: true,
    voiceInput: { active: true, ready: true, busy: false } }, label: 'Send to call', disabled: false },
];

describe('composer send/stop control', () => {
  it.each(cases)('preserves action and availability for $name', ({ props, label, disabled, stops = false }) => {
    const onSend = vi.fn();
    const onStop = vi.fn();
    render(<ComposerSendButton {...idle} {...props} onSend={onSend} onStop={onStop} />);
    const button = screen.getByRole('button', { name: label });
    expect(button).toHaveProperty('disabled', disabled);
    expect(button).toHaveAttribute('title', label);
    expect(button.classList.contains('stop-button')).toBe(stops);
    expect(button).toHaveAttribute('aria-busy', String(props.voiceInput?.busy ?? false));
    fireEvent.click(button);
    expect(onStop).toHaveBeenCalledTimes(!disabled && stops ? 1 : 0);
    expect(onSend).toHaveBeenCalledTimes(!disabled && !stops ? 1 : 0);
  });
});
