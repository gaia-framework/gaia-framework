import { draftReceipt, linked, previewSequence, runSequence, inspectSequence } from './ReleaseSequence.js';
import type { Assignment, Scope, Step } from '../../domain/Assignment.js';
import { operation } from '../../domain/ReleaseOperation.js';
import type { Store } from '../../application/Ports.js';
import { changed, Remote, type Access } from './Remote.js';
import { createBranch, branchReceipt, describeBranch } from './Branches.js';
import { describeMerge, merge, merged, mergeBarrier } from './Integration.js';
import { publication, publish, published } from './Publication.js';
import { describeRetry, describeDispatch, runState, startRun } from './Workflow.js';

type GetAccess = (owner: string, scope: Scope, repository: string, write: boolean) => Promise<Access>;
export class ReleaseOperations {
  constructor(
    private readonly access: GetAccess,
    private readonly store: Store,
    private readonly frozen: () => boolean,
    private readonly image?: string,
    private readonly visible?: (owner: string, source: Assignment) => Promise<boolean>,
  ) {}

  async source(owner: string, scope: Scope, id: string) {
    const source = await this.store.load(owner, id);
    if (
      !source ||
      source.status !== 'completed' ||
      source.projectId !== scope.projectId ||
      source.assistantId !== scope.assistantId ||
      source.auditWarning ||
      (this.visible
        ? !(await this.visible(owner, source))
        : source.calendarGrants?.length || source.repositoryGrants?.length !== 1)
    )
      throw changed();
    return source;
  }

  async checkFence(owner: string, assignment: Assignment, grant: string) {
    const [row, policy] = await Promise.all([
      this.store.load(owner, assignment.id),
      this.store.policy(owner),
    ]);
    if (
      !row ||
      row.status !== 'running' ||
      row.revision !== assignment.revision ||
      Date.now() >= Date.parse(row.expiresAt) ||
      policy.frozen ||
      this.frozen() ||
      policy.revision !== row.policyRevision ||
      !row.repositoryGrants?.includes(grant)
    )
      throw changed();
  }

  private async open(
    owner: string,
    scope: Scope,
    label: string,
    assignment?: Assignment,
    verify?: () => Promise<void>,
  ) {
    const target = operation(label);
    if (!target) throw changed();
    const account = await this.access(owner, scope, target.repo, true);
    const source = target.kind === 'apply-patch' ? await this.source(owner, scope, target.source) : undefined;
    const fence = assignment
      ? async (verifyTarget?: () => Promise<void>) => {
          const current = await this.access(owner, assignment, target.repo, true);
          if (current.grant !== account.grant || current.info.private !== account.info.private)
            throw changed();
          if (source && (await this.source(owner, assignment, source.id)).revision !== source.revision)
            throw changed();
          await verify?.();
          await verifyTarget?.();
          // Provider checks can take seconds. Revalidate the local stop and policy after them.
          await this.checkFence(owner, assignment, current.grant);
        }
      : undefined;
    return { remote: new Remote(account, fence), target, source };
  }

  async preview(owner: string, scope: Scope, label: string) {
    const { remote, target: t, source } = await this.open(owner, scope, label);
    if (linked(t)) return previewSequence(remote, t, label);
    let description: string;
    switch (t.kind) {
      case 'tag':
      case 'draft-release':
        throw changed();
      case 'branch':
      case 'apply-patch': {
        const prepared = await describeBranch(remote, t, scope, source, this.image);
        return { detail: remote.identity + prepared.detail, patch: prepared.patch };
      }
      case 'merge':
        description = await describeMerge(remote, t);
        break;
      case 'publish':
        description = await publication(remote, t);
        break;
      case 'rerun':
        description = await describeRetry(remote, t);
        break;
      case 'dispatch':
        description = await describeDispatch(remote, t);
        break;
    }
    return { detail: remote.identity + description };
  }

  async blocker(owner: string, a: Assignment, s: Step) {
    const { remote, target } = await this.open(owner, a, s.label);
    if (target.kind !== 'merge') throw changed();
    return mergeBarrier(remote, target);
  }

  async dispatch(owner: string, a: Assignment, s: Step, verify: () => Promise<void>) {
    const { remote, target: t, source } = await this.open(owner, a, s.label, a, verify);
    if (!s.authorizedAt || t.kind !== s.kind || !s.detail.startsWith(remote.identity)) throw changed();
    if (linked(t)) return runSequence(remote, a, s, t);
    if (t.kind === 'tag' || t.kind === 'draft-release') throw changed();
    if (t.kind === 'branch' || t.kind === 'apply-patch')
      return createBranch(remote, t, a, s, source, this.image);
    if (t.kind !== 'merge')
      remote.beforeWrite = async () => {
        const description =
          t.kind === 'publish'
            ? await publication(remote, t)
            : t.kind === 'dispatch'
              ? await describeDispatch(remote, t)
              : await describeRetry(remote, t);
        if (remote.identity + description !== s.detail) throw changed();
      };
    switch (t.kind) {
      case 'merge':
        return merge(remote, t);
      case 'publish':
        return publish(remote, t);
      case 'rerun':
      case 'dispatch':
        return startRun(remote, t);
    }
  }

  async receipt(owner: string, a: Assignment, s: Step) {
    const { remote, target: t, source } = await this.open(owner, a, s.label);
    if (!s.authorizedAt || t.kind !== s.kind || !s.detail.startsWith(remote.identity)) return;
    if (linked(t)) {
      if (!s.executionId && t.kind === 'draft-release') return draftReceipt(remote, a, s, t);
      return s.executionId;
    }
    // A matching branch or draft may have been created or published by somebody else.
    if (!s.executionId && (t.kind === 'branch' || t.kind === 'publish')) return;
    switch (t.kind) {
      case 'branch':
      case 'apply-patch':
        return branchReceipt(remote, t, a, s, source);
      case 'publish':
        return published(remote, t, s.detail);
      case 'merge':
        return merged(remote, t);
      case 'rerun':
        return (await runState(remote, t, String(t.id))) !== 'unknown' ? String(t.id) : undefined;
      // A recent run at the same ref might belong to another user action.
      case 'dispatch':
        return s.executionId;
    }
  }

  async inspect(owner: string, id: string, a: Assignment, s: Step) {
    if (!s.authorizedAt) return 'unknown';
    const template = operation(s.label);
    if (template && linked(template)) {
      const { remote } = await this.open(owner, a, s.label);
      if (s.kind !== template.kind || !s.detail.startsWith(remote.identity) || s.executionId !== id)
        return 'unknown';
      return inspectSequence(remote, a, s, id, template).catch(() => 'unknown' as const);
    }
    if (s.kind === 'rerun' || s.kind === 'dispatch') {
      const { remote, target: t } = await this.open(owner, a, s.label);
      if (!s.detail.startsWith(remote.identity) || (t.kind !== 'rerun' && t.kind !== 'dispatch'))
        return 'unknown';
      return runState(remote, t, id);
    }
    if (s.kind === 'publish') {
      const { remote, target: t } = await this.open(owner, a, s.label);
      if (t.kind !== 'publish' || id !== String(t.id) || !s.detail.startsWith(remote.identity))
        return 'unknown';
      return (await published(remote, t, s.detail)) === id ? 'completed' : 'needs_attention';
    }
    return (await this.receipt(owner, a, s)) === id ? 'completed' : 'unknown';
  }
}
