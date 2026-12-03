import { describe, expect, it } from 'vitest';
import { hasRenderableToolContent, retainToolContent, startedWorkspaceId } from './toolPresentation';
import type { ToolInvocationContentItem } from '../types';

describe('tool presentation filtering', () => {
  it.each(['workspace_run_start', 'workspace_gui_run_start'])('retains %s for delayed structured desktop discovery with details hidden', functionName => {
    const runId = '11111111-1111-4111-8111-111111111111';
    const item = { type: 'tool_invocation' as const, toolInvocationId: 'original-workspace-start', toolId: 'workspace',
      functionName, status: 'executing' as const } satisfies ToolInvocationContentItem;
    expect(retainToolContent(item, false)).toBe(true);
    expect(hasRenderableToolContent(item, false)).toBe(false);
    const completed = { ...item, status: 'completed' as const, displayResult: { value: { runId, status: 'running' }, redactions: [], collapsed: [] } };
    expect(hasRenderableToolContent(completed, false)).toBe(false);
    expect(startedWorkspaceId(completed)).toBe(runId);
    for (const value of ['Open desktop '+runId, { text: runId }, { runId, status: 'failed' }, { runId: '/some/path', status: 'running' }]) {
      expect(startedWorkspaceId({ ...completed, displayResult: { value, redactions: [], collapsed: [] } })).toBeUndefined();
    }
    expect(startedWorkspaceId({ ...completed, functionName: 'workspace_exec' })).toBeUndefined();
    expect(startedWorkspaceId({ ...completed, status: 'failed' })).toBeUndefined();
    for (const displayResult of [undefined, null, 'Open desktop '+runId, [{ value: { runId, status: 'running' } }], { runId, status: 'running' }]) {
      expect(startedWorkspaceId({ ...completed, displayResult })).toBeUndefined();
    }
  });
  it('accepts the JSON-serialized start results inside the maintained display-value envelope', () => {
    const runId = '11111111-1111-4111-8111-111111111111';
    // WorkspaceToolService/WorkspaceGuiToolService outputs, JSON-normalized by DefaultToolInvocationService,
    // then wrapped by ToolArgumentDisplayService. No prose or provider-specific navigation format.
    const outputs = [
      { functionName: 'workspace_run_start', toolId: 'workspace', value: { runId, status: 'running',
        runnerProvider: 'docker', runnerImage: 'sha256:'+'a'.repeat(64), createdAt: '2026-11-12T00:00:00.000Z' } },
      { functionName: 'workspace_gui_run_start', toolId: 'workspace_gui', value: { version: 1, runId, status: 'running' } },
    ];
    for (const output of outputs) {
      const item = { type: 'tool_invocation' as const, toolInvocationId: 'saved-start', toolId: output.toolId,
        functionName: output.functionName, status: 'completed' as const,
        displayResult: JSON.parse(JSON.stringify({ value: output.value, redactions: [], collapsed: [] })) as unknown } satisfies ToolInvocationContentItem;
      expect(startedWorkspaceId(item)).toBe(runId);
    }
  });
  it('retains video invocation identity but requires completed usable video to render it', () => {
    const item = {
      type: 'tool_invocation' as const,
      toolInvocationId: 'video-call',
      toolId: 'videoGeneration',
      functionName: 'generate_video',
      status: 'completed' as const,
    };

    for (const status of ['started', 'executing', 'completed', 'failed'] as const) {
      expect(retainToolContent({ ...item, status }, false)).toBe(true);
    }

    for (const value of [
      undefined,
      {},
      { videos: [] },
      { videos: [{ type: 'video', mediaId: 'saved' }] },
      { videos: [{ type: 'video', mediaId: 'saved', url: ' ' }] },
      { videos: [{ type: 'image', mediaId: 'saved', url: '/image.png' }] },
    ]) {
      const displayResult = { value, redactions: [], collapsed: [] };

      expect(hasRenderableToolContent({ ...item, displayResult }, false)).toBe(false);
    }

    const displayResult = {
      value: { videos: [{ type: 'video', mediaId: 'saved', url: '/video.mp4' }] },
      redactions: [],
      collapsed: [],
    };

    expect(hasRenderableToolContent({ ...item, displayResult }, false)).toBe(true);
    expect(hasRenderableToolContent({ ...item, displayResult, status: 'executing' }, false)).toBe(false);
    expect(hasRenderableToolContent({ ...item, displayResult, status: 'failed' }, false)).toBe(false);
  });

  it.each(['generate_image', 'edit_image'])('requires completed usable %s output to show a hidden technical card', functionName => {
    const item = { type: 'tool_invocation' as const, toolInvocationId: 'call', functionName, status: 'completed' as const };
    for (const displayResult of [undefined, {}, { images: [] }, { images: [{ type: 'image', mediaId: 'saved' }] }]) {
      expect(hasRenderableToolContent({ ...item, displayResult } as any, false)).toBe(false);
    }
    const displayResult = { images: [{ type: 'image', mediaId: 'saved', url: '/saved.png' }] };
    expect(hasRenderableToolContent({ ...item, displayResult } as any, false)).toBe(true);
    expect(hasRenderableToolContent({ ...item, displayResult, status: 'failed' } as any, false)).toBe(false);
    expect(hasRenderableToolContent({ ...item, status: 'executing' } as any, false)).toBe(false);
    expect(hasRenderableToolContent({ ...item, pendingApproval: {} } as any, false)).toBe(true);
  });
  it.each(['generate_image', 'edit_image'])('retains %s identity before and after completion', functionName => {
    for (const status of ['started', 'executing', 'completed', 'failed'] as const) {
      expect(retainToolContent({ type: 'tool_invocation', toolInvocationId: 'image-call', toolId: 'images', functionName, status }, false)).toBe(true);
    }
  });
  it('continues hiding unrelated diagnostics and retaining ordinary messages', () => {
    expect(retainToolContent({ type: 'tool_invocation', toolInvocationId: 'weather-call', toolId: 'weather', functionName: 'weather', status: 'completed' }, false)).toBe(false);
    expect(retainToolContent({ type: 'text', text: 'Hello' }, false)).toBe(true);
  });
});
