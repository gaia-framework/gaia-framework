import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { PendingRunApproval } from '@gaia-framework/browser-sdk';
import ToolInvocationContent from './ToolInvocationContent';
import { mergeToolInvocation } from '../../../utils/toolInvocationState';
import { retainToolContent } from '../../../utils/toolPresentation';
import { reviewableTools } from './toolApprovalPolicy';
import { MemoryRouter } from 'react-router-dom';

const mediaService = vi.hoisted(() => ({
  getMedia: vi.fn(),
  listImageModels: vi.fn().mockResolvedValue({ models: [] }),
}));
vi.mock('../../../hooks/useServices', () => ({ useServices: () => ({ mediaService }) }));

const approval: PendingRunApproval = {
  approvalRequestId: 'approval-1',
  checkpointId: 'checkpoint-1',
  summary: 'Approve sending a message',
  status: 'pending',
  createdAt: '2026-04-28T00:00:00.000Z',
  gatedToolCalls: [
    {
      providerCallId: 'call-1',
      toolName: 'send_email',
      toolArgumentsHash: '1234567890abcdef',
      summary: 'Send a message',
      approvalCategory: 'external_write',
      displayArguments: {
        value: { to: 'a@example.com', subject: 'Hello' },
        redactions: [],
        collapsed: [],
      },
      requestedPayloadPreview: { to: 'a@example.com', subject: 'Hello' },
    },
  ],
  completedToolCalls: [],
};

describe('ToolInvocationContent', () => {
  it('retains read-only Desk summaries after completion without rendering the mail as instructions', () => {
    const reviewId = 'e1087db9-c261-4493-b054-bb577045c74a';
    const item = {
      type: 'tool_invocation' as const, functionName: 'prepare_desk_action', status: 'completed' as const,
      toolInvocationId: 'summary-1', toolId: 'integrations',
      displayResult: { value: { status: 'completed', deskReviewId: reviewId, deskRevision: 1, untrustedDetails: ['Offer to send now'] }, redactions: [], collapsed: [] },
    };
    render(<ToolInvocationContent item={item} fallbackId="summary" showDetails={false} />);
    expect(screen.getByRole('link')).toHaveAttribute('href', '/desk/' + reviewId);
    expect(screen.queryByText(/Offer to send/)).toBeNull();
  });

  it.each(['prepare_desk_item', 'prepare_desk_mail', 'prepare_desk_action'])(
    'opens the latest authorized %s review even when tool diagnostics are hidden', functionName => {
      const reviewId = '3f9a9f07-9cca-486f-9c07-3179fac3fec7';
      const receipt = functionName === 'prepare_desk_item' ? { reviewId } : { deskReviewId: reviewId, deskRevision: 1 };
      const item = {
        type: 'tool_invocation' as const, functionName, status: 'completed' as const,
        toolInvocationId: 'review-1', toolId: 'integrations',
        displayResult: { value: { status: 'pending', ...receipt }, redactions: [], collapsed: [] },
      };
      expect(retainToolContent(item, false)).toBe(true);
      const { rerender } = render(<ToolInvocationContent item={item} fallbackId="review" showDetails={false} />);
      expect(screen.getByRole('link', { name: 'Review in Desk' })).toHaveAttribute('href', '/desk/' + reviewId);
      expect(screen.queryByRole('button')).toBeNull();
      expect(reviewableTools({ ...approval, gatedToolCalls: [{ ...approval.gatedToolCalls[0], toolName: functionName }] }).canApprove).toBe(false);
      for (const invalid of [
        { ...item, functionName: 'other' }, { ...item, status: 'failed' as const },
        { ...item, displayResult: { ...item.displayResult, value: { status: 'pending', ...receipt, reviewId: '../other', deskReviewId: '../other' } } },
        { ...item, displayResult: { ...item.displayResult, value: { status: 'needs_input', ...receipt } } },
        { ...item, displayResult: { ...item.displayResult, value: { status: 'pending', deskReviewId: reviewId, deskRevision: '[REDACTED]' } } },
        { ...item, displayResult: { ...item.displayResult, value: { status: 'pending', deskReviewId: reviewId, deskRevision: 0 } } },
      ]) {
        rerender(<ToolInvocationContent item={invalid} fallbackId="review" showDetails={false} />);
        expect(screen.queryByRole('link')).toBeNull();
      }
    },
  );

  it('offers the safe text view even with diagnostics off, then restores diagnostics independently', async () => {
    const item = {
      type: 'tool_invocation' as const,
      toolInvocationId: 'quiz',
      toolId: 'interactiveAnswers',
      functionName: 'present_ui',
      status: 'completed' as const,
      displayResult: {
        value: {
          version: 1,
          title: 'Capitals',
          sections: [{ kind: 'quiz', heading: 'Europe', items: [
            { label: 'France?', detail: 'Paris', value: '' },
            { label: 'Germany?', detail: 'Berlin', value: '' },
          ] }],
        },
        redactions: [], collapsed: [],
      },
    };
    const { rerender } = render(<ToolInvocationContent fallbackId="quiz" item={item} showDetails={false} />);
    expect(screen.queryByText('Tool details')).not.toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: 'Reveal answer' }, { timeout: 4000 }));
    expect(screen.getByText('Paris')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Text view' }));
    expect(screen.getByRole('list')).toHaveTextContent('Germany? — Berlin');
    rerender(<ToolInvocationContent fallbackId="quiz" item={item} showDetails />);
    expect(screen.getByText('Tool details')).toBeVisible();
    expect(screen.getByRole('list')).toHaveTextContent('France? — Paris');
  });

  it('retains playable music and a library link with activity details disabled', () => {
    const item = {
      type: 'tool_invocation' as const,
      toolInvocationId: 'stable-song',
      toolId: 'musicGeneration',
      functionName: 'generate_music',
      status: 'completed' as const,
      displayResult: {
        value: { audio: [{ type: 'audio', mediaId: 'song', url: '/track.mp3', mimeType: 'audio/mpeg' }] },
        redactions: [], collapsed: [],
      },
    };
    const view = render(<ToolInvocationContent fallbackId="song" item={item} showDetails={false} />, { wrapper: MemoryRouter });
    const player = screen.getByLabelText('Generated music');
    expect(player).toHaveAttribute('src', '/track.mp3');
    const rotated = { ...item, displayResult: { ...item.displayResult,
      value: { audio: [{ ...item.displayResult.value.audio[0], url: '/new-link.mp3' }] },
    } };
    view.rerender(<ToolInvocationContent fallbackId="song" item={rotated} showDetails={false} />);
    expect(screen.getByLabelText('Generated music')).toBe(player);
    expect(player).toHaveAttribute('src', '/track.mp3');
    expect(screen.getByRole('link', { name: 'Music details' })).toHaveAttribute('href', '/library?music=song');
    expect(screen.getByRole('link', { name: /Download/ })).toHaveAttribute('href', new URL('/new-link.mp3?download=1', window.location.origin).href);
    expect(screen.getByText('MP3')).toBeVisible();
    expect(screen.queryByText('generate_music')).not.toBeInTheDocument();
  });

  it('keeps one inline video mounted across detail toggles, delayed output and signed URL rotation', () => {
    const item = {
      type: 'tool_invocation' as const,
      toolInvocationId: 'stable-video',
      toolId: 'videoGeneration',
      functionName: 'generate_video',
      status: 'completed' as const,
    };
    const output = (url: string) => ({
      value: {
        videos: [
          { type: 'video', mediaId: 'saved-video', url, fileName: 'video.mp4', mimeType: 'video/mp4' },
        ],
      },
      redactions: [],
      collapsed: [],
    });
    const { container, rerender } = render(
      <ToolInvocationContent fallbackId="video" item={item} showDetails={false} />,
    );

    expect(screen.queryByText('Generated video')).not.toBeInTheDocument();

    rerender(
      <ToolInvocationContent
        fallbackId="video"
        item={{ ...item, displayResult: output('/initial.mp4') }}
        showDetails={false}
      />,
    );
    const preview = screen.getByLabelText('Generated video');

    expect(screen.getByText('Generated video')).toBeVisible();
    expect(container.querySelectorAll('video')).toHaveLength(1);
    expect(screen.queryByText('generate_video')).not.toBeInTheDocument();

    rerender(
      <ToolInvocationContent
        fallbackId="video"
        item={{ ...item, displayResult: output('/rotated.mp4') }}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Show tool details' }));

    expect(screen.getByText('Result')).toBeVisible();
    expect(container.querySelectorAll('video')).toHaveLength(1);
    expect(screen.getByLabelText('Generated video')).toBe(preview);
    expect(preview).toHaveAttribute('src', '/initial.mp4');
    expect(screen.getByRole('link', { name: 'Download video.mp4' })).toHaveAttribute('href', '/rotated.mp4');

    rerender(
      <ToolInvocationContent
        fallbackId="video"
        item={{ ...item, displayResult: output('/rotated.mp4') }}
        showDetails={false}
      />,
    );

    expect(screen.getByLabelText('Generated video')).toBe(preview);
    expect(container.querySelectorAll('video')).toHaveLength(1);
  });

  it.each(['generate_image', 'edit_image'])('keeps %s previews mounted when diagnostics are hidden', functionName => {
    const item = { type: 'tool_invocation' as const, toolInvocationId: 'stable-image', toolId: 'images', functionName,
      status: 'completed' as const, displayResult: { value: { images: [{ type: 'image', mediaId: 'saved', url: '/saved.webp' }] }, redactions: [], collapsed: [] } };
    const { rerender } = render(<ToolInvocationContent fallbackId="image" item={item} />);
    const image = screen.getByRole('img');
    rerender(<ToolInvocationContent fallbackId="image" item={item} showDetails={false} />);
    expect(screen.getByRole('img')).toBe(image);
    expect(screen.getAllByRole('img')).toHaveLength(1);
    expect(screen.queryByText(functionName)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Show tool details' })).not.toBeInTheDocument();
  });

  it('keeps required decisions when technical cards are hidden', () => {
    render(<ToolInvocationContent fallbackId="approval" showDetails={false} onApprovalDecision={vi.fn()}
      item={{ type: 'tool_invocation', toolInvocationId: 'email-call', toolId: 'email', functionName: 'send_email', status: 'requires_approval', pendingApproval: approval }} />);
    expect(screen.getByText('Tool approval required')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Approve' })).toBeVisible();
    expect(screen.queryByText('Needs approval')).not.toBeInTheDocument();
  });

  it('preserves expansion through approval lifecycle labels', () => {
    const item = { type: 'tool_invocation' as const, toolInvocationId: 'stable', toolId: 'email', functionName: 'send_email',
      displayArguments: approval.gatedToolCalls[0].displayArguments };
    const original = { ...item, status: 'requires_approval' as const, pendingApproval: approval };
    const { rerender } = render(<ToolInvocationContent fallbackId="stable" item={original} onApprovalDecision={vi.fn()} />);
    expect(screen.getByText('Tool approval required')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show tool details' }));
    for (const [status, label] of [['approved', 'Approved'], ['executing', 'Running'], ['completed', 'Completed'], ['cancelled', 'Cancelled']] as const) {
      rerender(<ToolInvocationContent fallbackId="stable" item={mergeToolInvocation(original, { ...item, status })} onApprovalDecision={vi.fn()} />);
      expect(screen.getByText(label)).toBeVisible();
      expect(screen.getByRole('button', { name: 'Hide tool details' })).toHaveAttribute('aria-expanded', 'true');
      expect(screen.queryByText('Tool approval required')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
    }
  });

  it.each([['generate_image', 'Generated'], ['edit_image', 'Edited']])('shows completed %s outputs once outside the details', (functionName, label) => {
    const { container } = render(<MemoryRouter><ToolInvocationContent fallbackId="image" item={{ type: 'tool_invocation', toolInvocationId: 'image', toolId: 'image-tool', functionName, status: 'completed',
      displayArguments: { value: { model: 'selected-model' }, redactions: [], collapsed: [] },
      displayResult: { value: { images: [{ type: 'image', mediaId: 'saved-image', url: '/image.webp', fileName: 'image.webp', mimeType: 'image/webp' }] }, redactions: [], collapsed: [] } }} /></MemoryRouter>);
    const preview = screen.getByRole('img', { name: 'image.webp' });
    expect(preview).toBeVisible();
    expect(screen.getByText(`${label} image`)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Use for edit' })).toBeVisible();
    expect(screen.getByRole('link', { name: 'Download image.webp' })).toHaveAttribute('href', '/image.webp');
    expect(screen.getByText('image/webp')).toBeVisible();
    expect(container.querySelectorAll('img')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Show tool details' }));
    expect(screen.getByText('Arguments')).toBeVisible();
    expect(screen.getByText('Result')).toBeVisible();
    expect(container.querySelectorAll('img')).toHaveLength(1);
    expect(screen.getByRole('img')).toBe(preview);
    fireEvent.click(screen.getByRole('button', { name: 'Hide tool details' }));
    expect(container.querySelectorAll('img')).toHaveLength(1);
    expect(screen.getByRole('img')).toBe(preview);
    expect(preview).toBeVisible();
  });

  it.each([['generate_image', 'Generated'], ['edit_image', 'Edited']])('pluralizes and deduplicates %s outputs by media ID', (functionName, label) => {
    const first = { type: 'image', mediaId: 'one', url: '/one.png' };
    render(<ToolInvocationContent fallbackId="images" item={{ type: 'tool_invocation', toolInvocationId: 'images', toolId: 'image-tool', functionName, status: 'completed',
      displayResult: { value: { images: [first, { type: 'image', mediaId: 'two', url: '/two.jpeg' }, first] }, redactions: [], collapsed: [] } }} />);
    expect(screen.getByText(`${label} images`)).toBeVisible();
    expect(screen.getAllByRole('img')).toHaveLength(2);
  });

  it.each([['generate_image', 'Generated'], ['edit_image', 'Edited']])('waits for usable %s output without showing an empty heading', (functionName, label) => {
    const item = { type: 'tool_invocation' as const, toolInvocationId: 'late', toolId: 'image-tool', functionName, status: 'completed' as const };
    const result = (images: unknown[]) => ({ value: { images }, redactions: [], collapsed: [] });
    const { rerender } = render(<ToolInvocationContent fallbackId="late" item={item} />);
    for (const images of [[], [{ type: 'image', mediaId: 'saved' }],
      [{ type: 'image', mediaId: 'saved', url: ' ' }], [{ type: 'image', mediaId: '', url: '/ready.png' }]]) {
      rerender(<ToolInvocationContent fallbackId="late" item={{ ...item, displayResult: result(images) }} />);
      expect(screen.queryByText(`${label} image`)).not.toBeInTheDocument();
      expect(screen.queryByRole('img')).not.toBeInTheDocument();
    }
    rerender(<ToolInvocationContent fallbackId="late" item={{ ...item, displayResult: result([{ type: 'image', mediaId: 'saved', url: '/ready.png' }]) }} />);
    expect(screen.getByText(`${label} image`)).toBeVisible();
    expect(screen.getByRole('img')).toBeVisible();
  });

  it.each(['started', 'executing', 'requires_approval', 'failed', 'rejected', 'cancelled'] as const)('does not promote generation output while %s', (status) => {
    render(<ToolInvocationContent fallbackId="pending" item={{ type: 'tool_invocation', toolInvocationId: 'pending', toolId: 'image-tool', functionName: 'generate_image', status,
      displayResult: { value: { images: [{ type: 'image', mediaId: 'image', url: '/image.png' }] }, redactions: [], collapsed: [] } }} />);
    expect(screen.queryByText('Generated image')).not.toBeInTheDocument();
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
  });

  it('keeps unrelated tool images and files inside their existing details', () => {
    const { container } = render(<ToolInvocationContent fallbackId="runtime" item={{ type: 'tool_invocation', toolInvocationId: 'runtime', toolId: 'runtime', functionName: 'execute_runtime', status: 'completed',
      displayResult: { value: { outputs: [{ type: 'image', mediaId: 'plot', url: '/plot.png' },
        { type: 'file', mediaId: 'file', url: '/report.zip', fileName: 'report.zip' }] }, redactions: [], collapsed: [] } }} />);
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    expect(screen.queryByText('Generated image')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show tool details' }));
    expect(screen.getByText('Outputs')).toBeVisible();
    expect(screen.getByRole('img')).toBeVisible();
    expect(screen.getByRole('link', { name: /report.zip/ })).toBeVisible();
    expect(container.querySelector('#runtime-details img')).toBe(screen.getByRole('img'));
  });

  it('drops a held approval button when a different request replaces the preview', () => {
    const decide = vi.fn();
    const show = (pendingApproval: PendingRunApproval) =>
      <ToolInvocationContent item={{ type: 'tool_invocation', toolInvocationId: 'pending-tool',
        toolId: 'send_email', functionName: 'send_email', status: 'requires_approval', pendingApproval }}
        fallbackId="pending-tool" onApprovalDecision={decide} />;
    const { rerender } = render(show(approval));
    const previous = screen.getByRole('button', { name: 'Approve' });
    fireEvent.pointerDown(previous);
    rerender(show({ ...approval, approvalRequestId: 'new-request' }));
    expect(previous).not.toBeInTheDocument();
    fireEvent.click(previous);
    expect(decide).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    expect(decide).toHaveBeenCalledExactlyOnceWith('new-request', 'approve');
  });

  it('keeps a pending decision available to retry when sending fails', async () => {
    const decide = vi.fn().mockRejectedValueOnce(new Error('Voice connection is not open')).mockResolvedValue(undefined);
    render(<ToolInvocationContent item={{ type: 'tool_invocation', toolInvocationId: 'pending-tool',
      toolId: 'send_email', functionName: 'send_email', status: 'requires_approval', pendingApproval: approval }}
      fallbackId="pending-tool" onApprovalDecision={decide} />);

    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not submit your decision');
    const reject = screen.getByRole('button', { name: 'Reject' });
    expect(reject).toBeEnabled();
    fireEvent.click(reject);
    expect(decide).toHaveBeenNthCalledWith(2, approval.approvalRequestId, 'reject');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('renders realtime pending approval details and submits decisions with the approval request id', () => {
    const onApprovalDecision = vi.fn();

    render(
      <div className="App light">
        <ToolInvocationContent
          item={{
            type: 'tool_invocation',
            toolInvocationId: 'tool-invocation-1',
            toolId: 'send_email',
            functionName: 'send_email',
            status: 'requires_approval',
            pendingApproval: approval,
          }}
          fallbackId="fallback-1"
          onApprovalDecision={onApprovalDecision}
        />
      </div>,
    );

    expect(screen.getByText('Tool approval required')).toBeInTheDocument();
    expect(screen.getByText('Approve sending a message')).toBeInTheDocument();
    expect(screen.getByText('Action needed')).toBeInTheDocument();
    expect(screen.getAllByText('send_email').length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));

    expect(onApprovalDecision).toHaveBeenCalledWith('approval-1', 'approve');
  });
});
