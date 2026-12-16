import { describe, expect, it } from 'vitest';
import { canChoose } from './decision';
import type { DelegationCapabilities } from '@gaia-framework/browser-sdk';

const caps: DelegationCapabilities = {
  mode: 'execute',
  enabled: true,
  frozen: false,
  policyRevision: 0,
  maxSteps: 16,
  context: true,
  reminders: true,
  selectedReminders: true,
  drafts: true,
  workflows: true,
};
const step = (kind: string) => ({
  label: kind + ' example',
  status: 'pending',
  kind,
  detail: 'Exact target',
});
const plan = {
  actions: ['authorize', 'start', 'stop'],
  status: 'proposed',
  permission: 'selected' as const,
  steps: [step('artifact'), step('remind')],
};

describe('Reviewing delegated work', () => {
  it('allows a signed publication check but requires every writer to be enabled', () => {
    const releaseActions = ['merge', 'tag', 'draft-release', 'dispatch', 'publish'];
    const draft = {
      ...plan,
      permission: 'release' as const,
      steps: [...releaseActions, 'provenance'].map(step),
    };
    const server = { ...caps, releases: true, releaseActions };
    expect(canChoose('authorize', draft, server)).toBe(true);
    for (const kind of releaseActions) {
      expect(
        canChoose('authorize', draft, {
          ...server,
          releaseActions: releaseActions.filter((name) => name !== kind),
        }),
      ).toBe(false);
    }
  });
  it('requires an explicit one-time choice and one last reminder', () => {
    expect(canChoose('authorize', plan, caps)).toBe(true);
    expect(canChoose('start', plan, caps)).toBe(false);
    expect(canChoose('authorize', { ...plan, projectId: 'project' }, caps)).toBe(false);
    for (const steps of [
      [step('remind'), step('wait')],
      [step('new_verb'), step('remind')],
      [step('remind'), step('remind')],
    ]) {
      expect(canChoose('authorize', { ...plan, steps }, caps)).toBe(false);
    }
  });
  it('fails closed on unknown actions, older deployments and frozen permissions', () => {
    expect(canChoose('publish', { ...plan, actions: ['publish'] }, caps)).toBe(false);
    expect(canChoose('authorize', plan, { ...caps, selectedReminders: undefined })).toBe(false);
    expect(canChoose('authorize', plan, { ...caps, frozen: true })).toBe(false);
    expect(canChoose('stop', plan, { ...caps, frozen: true })).toBe(true);
  });
  it('shows read-only review and corrections only for authorized outcomes', () => {
    const completed = { ...plan, status: 'completed', actions: ['audit', 'wrong_result'] };
    expect(canChoose('audit', completed, caps)).toBe(true);
    expect(canChoose('wrong_result', completed, caps)).toBe(true);
    expect(canChoose('bad_timing', completed, caps)).toBe(false);
    expect(canChoose('audit', { ...completed, status: 'running' }, caps)).toBe(false);
    expect(
      canChoose('authorize', { ...plan, steps: [step('published'), step('build'), step('remind')] }, caps),
    ).toBe(true);
  });
  it('only approves a pending pinned workflow', () => {
    const workflow = { ...step('workflow'), version: 3 };
    const review = {
      ...plan,
      actions: ['approve'],
      status: 'review',
      permission: 'review' as const,
      steps: [workflow],
    };
    expect(canChoose('approve', review, caps)).toBe(true);
    expect(canChoose('approve', { ...review, steps: [step('workflow')] }, caps)).toBe(false);
    expect(canChoose('approve', { ...review, steps: [{ ...workflow, executionId: 'admitted' }] }, caps)).toBe(
      false,
    );
  });
});

describe('Release authorization', () => {
  const releaseCaps = { ...caps, releases: true, releaseActions: ['merge', 'apply-patch'] };
  const release = { ...plan, permission: 'release' as const, steps: [step('build'), step('merge')] };
  it('never offers an advance grant when replacing paused work', () => {
    const replaces = { id: 'previous', revision: 3 };
    expect(canChoose('authorize', { ...release, replaces }, releaseCaps)).toBe(false);
    expect(canChoose('authorize', { ...plan, replaces }, caps)).toBe(false);
  });
  it('keeps the explicit grant separate from starting or reviewing a plan', () => {
    expect(canChoose('authorize', release, releaseCaps)).toBe(true);
    expect(canChoose('start', release, releaseCaps)).toBe(false);
    expect(canChoose('authorize', release, { ...releaseCaps, frozen: true })).toBe(false);
    expect(canChoose('authorize', release, { ...releaseCaps, releaseActions: [] })).toBe(false);
    expect(canChoose('authorize', release, caps)).toBe(false);
  });
  it('rejects unsupported actions, edited labels, mixed permissions and missing diffs', () => {
    for (const invalid of ['manual', 'workflow', 'remind', 'appointment', 'apply-patch', 'unknown'])
      expect(
        canChoose('authorize', { ...release, steps: [...release.steps, step(invalid)] }, releaseCaps),
      ).toBe(false);
    expect(
      canChoose('authorize', { ...release, steps: [{ ...step('merge'), label: 'rerun job' }] }, releaseCaps),
    ).toBe(false);
    const review = {
      ...release,
      steps: [{ ...step('apply-patch'), patch: 'diff' }],
      actions: ['approve'],
      status: 'review',
    };
    expect(canChoose('approve', review, releaseCaps)).toBe(true);
    expect(canChoose('approve', { ...review, steps: [step('apply-patch')] }, releaseCaps)).toBe(false);
  });
});
