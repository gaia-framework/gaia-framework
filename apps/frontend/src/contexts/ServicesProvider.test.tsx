import { render } from '@testing-library/react';
import { SubagentsClient, type RunDto } from '@gaia-framework/browser-sdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ServicesProvider } from './ServicesProvider';
import { ServicesContext, type ServicesContextValue } from './ServicesContext';

const auth = vi.hoisted(() => ({ currentUser: { id: 'user-a' } as { id: string } | null }));
vi.mock('../hooks/useAuth', () => ({ useAuth: () => auth }));

const content = [{ type: 'text' as const, text: 'Continue the original assignment' }];
let current: ServicesContextValue | undefined;
const tree = () => <ServicesProvider><ServicesContext.Consumer>{value => {
  current = value ?? undefined;
  return null;
}}</ServicesContext.Consumer></ServicesProvider>;
const services = () => {
  if (!current) throw new Error('ServicesProvider did not render');
  return current;
};

describe('ServicesProvider follow-up identity', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    auth.currentUser = { id: 'user-a' };
    current = undefined;
  });
  afterEach(() => vi.restoreAllMocks());

  it('restores the original uncertain request when the provider remounts after a reload', async () => {
    const createRun = vi.spyOn(SubagentsClient.prototype, 'createRun')
      .mockRejectedValueOnce(new Error('Response lost')).mockResolvedValue({ id: 'admitted' } as RunDto);
    const original = render(tree());
    await expect(services().subagentsService.followUp('worker', content, 'original-key', 'original-parent')).rejects.toThrow('Response lost');
    original.unmount();
    render(tree());

    expect(services().subagentsService.getPendingFollowUp('worker')?.key).toBe('original-key');
    await services().subagentsService.recoverPendingFollowUp('worker');
    expect(createRun).toHaveBeenLastCalledWith('worker', { content, parentRunId: 'original-parent' }, { idempotencyKey: 'original-key' });
  });

  it('changes only the scoped subagent service on identity changes and restores no other user request', async () => {
    const createRun = vi.spyOn(SubagentsClient.prototype, 'createRun').mockRejectedValue(new Error('Response lost'));
    const view = render(tree());
    const original = services();
    await expect(original.subagentsService.followUp('worker', content, 'user-a-key', 'parent')).rejects.toThrow('Response lost');

    auth.currentUser = { id: 'user-b' };
    view.rerender(tree());
    const changed = services();
    expect(changed.subagentsService).not.toBe(original.subagentsService);
    for (const name of Object.keys(original) as Array<keyof ServicesContextValue>) {
      if (name === 'libraryRenderService') expect(changed[name]).not.toBe(original[name]);
      else if (name !== 'subagentsService') expect(changed[name]).toBe(original[name]);
    }
    expect(changed.subagentsService.getPendingFollowUp('worker')).toBeUndefined();
    expect(await changed.subagentsService.recoverPendingFollowUp('worker')).toBeUndefined();

    auth.currentUser = null;
    view.rerender(tree());
    await expect(services().subagentsService.followUp('worker', content, 'anonymous-key', 'parent')).rejects.toThrow('Sign in');

    auth.currentUser = { id: 'user-a' };
    view.rerender(tree());
    expect(services().subagentsService.getPendingFollowUp('worker')?.key).toBe('user-a-key');
    expect(createRun).toHaveBeenCalledTimes(1);
  });
});
