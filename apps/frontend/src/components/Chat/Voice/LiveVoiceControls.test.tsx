import { fireEvent, render, screen } from '@testing-library/react';
import { useSyncExternalStore, type ReactNode } from 'react';
import { expect, it, vi } from 'vitest';
import { LiveVoiceControls } from './LiveVoiceControls';
import { voiceTaskPresentation } from '../../../services/voice/VoiceTaskPresentation';
import type { useLiveVoiceProtocol } from '../../../hooks/voice/useLiveVoiceProtocol';

const review = vi.hoisted(() => ({ state: { run: { status: 'running' }, snapshot: {},
  result: { message: { id: 'saved-result', content: [] } } } }));
vi.mock('../../../hooks/voice/useVoiceTaskReview', () => ({ useVoiceTaskReview: () => review }));
vi.mock('../Subagents/SubagentsPanel', () => ({ SubagentsPanel: () => null }));
vi.mock('../Subagents/ConversationSubagents', () => ({ ConversationSubagents: ({ children }: { children: ReactNode }) => children }));
vi.mock('../../../hooks/useSubagentTaskGroups', () => ({ useSubagentTaskGroups: () => ({ groups: [], retry: vi.fn() }) }));
vi.mock('../../../hooks/useTheme', () => ({ useTheme: () => ({ theme: 'dark' }) }));
vi.mock('../Messages/Message', () => ({ default: () => null }));
vi.mock('./VoiceRecordingsButton', () => ({ VoiceRecordingsButton: () => null }));
vi.mock('./LiveVoiceInput', () => ({ LiveVoiceInput: () => null }));

function History() {
  const presented = useSyncExternalStore(voiceTaskPresentation.subscribe, voiceTaskPresentation.getSnapshot);
  return presented.has('saved-result') ? null : <section aria-label="Saved task details">Verified result</section>;
}

it('keeps saved task details available when Activity closes or its last task completes', () => {
  review.state.run.status = 'running';
  const live = { conversationId: 'conversation', taskIds: ['run'], pendingRequests: [], recordingStatus: 'off' } as unknown as ReturnType<typeof useLiveVoiceProtocol>;
  const content = () => <><LiveVoiceControls live={live} ready recordingAllowed={false} compact /><History /></>;
  const view = render(content());
  fireEvent.click(screen.getByRole('button', { name: 'Activity (1)' }));
  expect(screen.getByRole('dialog', { name: 'Activity' })).toBeVisible();
  expect(screen.getByRole('link', { name: 'Review contacts, drafts and files in Desk' }))
    .toHaveAttribute('href', '/desk');
  expect(screen.queryByRole('region', { name: 'Saved task details' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  expect(screen.getByRole('region', { name: 'Saved task details' })).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Activity (1)' }));
  review.state.run.status = 'completed'; view.rerender(content());
  expect(screen.getByRole('dialog')).toBeVisible();
  expect(screen.queryByRole('region', { name: 'Saved task details' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  expect(screen.getByRole('region', { name: 'Saved task details' })).toBeVisible();
  expect(screen.getByRole('button', { name: 'Activity' })).toHaveAttribute('aria-expanded', 'false');
  view.unmount();
  expect(voiceTaskPresentation.getSnapshot().size).toBe(0);
});
