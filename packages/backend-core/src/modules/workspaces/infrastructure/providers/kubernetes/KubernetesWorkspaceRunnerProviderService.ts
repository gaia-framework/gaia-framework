import { setTimeout as delay } from 'node:timers/promises';
import { WorkspacePoolRecoveryError, type WorkspacePoolRecoveryReason } from '../../../domain/errors/WorkspacePoolRecoveryError.js';
import type { WorkspaceKubernetesProfile, WorkspaceProviderSelection } from '../../../../../shared/domain/models/workspaces/WorkspaceExecutionPlacement.js';
import type { WorkspaceLifecycleContext, WorkspaceRunnerProviderService, WorkspaceRunnerStartRequest,
  WorkspaceStorageBinding } from '../../../domain/ports/providers/WorkspaceRunnerProviderService.js';
import { KubernetesWorkspaceClient, type KubeResource, type CreateResource, type PodContainerStatus } from './KubernetesWorkspaceClient.js';
import { digest, managedBy, runnerBootstrap, workspacePod, writerFinalizer, writerGate } from './KubernetesWorkspacePod.js';

type State = 'provisioning' | 'released' | 'reserved' | 'active' | 'deleting';
type Labels = Record<string, string>;
type WorkspaceApi = Pick<KubernetesWorkspaceClient, 'get' | 'create' | 'patch' | 'remove'>;
interface Writer {
  phase: State;
  generation: number;
  operation: string;
  podUid: string;
}
interface Binding {
  workspace: string;
  generation: number;
  claim: string;
  labels: Labels;
  signal?: AbortSignal;
}

function binding(placement?: WorkspaceProviderSelection, lifecycle?: WorkspaceLifecycleContext): Binding {
  const lease = lifecycle?.lease;
  if (!lease || !placement || !('profileRevision' in placement) || placement.provider !== 'kubernetes' ||
    !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(lease.workspaceId) || !lease.owner ||
    !Number.isSafeInteger(lease.generation) || lease.generation < 0) {
    throw new Error('Kubernetes workspace lifecycle requires its original placement and lease');
  }
  lifecycle.abortSignal?.throwIfAborted();
  return {
    workspace: lease.workspaceId, generation: lease.generation, claim: 'gaia-workspace-' + lease.workspaceId,
    labels: { 'app.kubernetes.io/managed-by': managedBy, 'gaia.io/workspace': lease.workspaceId,
      'gaia.io/profile': digest(placement.profileId + ':' + placement.profileRevision).slice(0, 40) },
    signal: lifecycle.abortSignal,
  };
}

function storageBinding(storage: WorkspaceStorageBinding, scope: Binding) {
  if (storage.workspace !== scope.claim || storage.state !== 'gaia-workspace-state-' + scope.workspace) {
    throw new Error('Retained storage does not belong to this workspace');
  }
}

function owned(resource: KubeResource | undefined, name: string, labels: Labels, recovery?: WorkspacePoolRecoveryReason): KubeResource {
  if (!resource?.metadata.uid || !resource.metadata.resourceVersion || resource.metadata.name !== name ||
    !Object.entries(labels).every(([key, value]) => resource.metadata.labels?.[key] === value)) {
    const detail = 'Kubernetes workspace resource identity could not be verified';
    if (recovery) throw new WorkspacePoolRecoveryError(recovery, detail);
    throw new Error(detail);
  }
  return resource;
}

function readWriter(record: KubeResource): Writer {
  const data = record.data;
  const generation = Number(data?.generation);
  if (!data || !Number.isSafeInteger(generation) || generation < 0 ||
    !['provisioning', 'released', 'reserved', 'active', 'deleting'].includes(data.phase) ||
    typeof data.podUid !== 'string' || typeof data.operation !== 'string' || typeof data.firstMountPodUid !== 'string' ||
    (data.phase === 'active' && !data.podUid) ||
    (data.phase === 'provisioning' && (generation !== 0 || data.podUid || data.operation || data.firstMountPodUid))) {
    throw new Error('Invalid workspace writer record');
  }
  return { phase: data.phase as State, generation, operation: data.operation, podUid: data.podUid };
}

function runnerName(scope: Binding, generation: number) { return 'workspace-' + scope.workspace + '-' + generation; }

function requestedGeneration(scope: Binding, name: string) {
  const parsed = Number(name.split('-').at(-1));
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > scope.generation || runnerName(scope, parsed) !== name) {
    throw new Error('Invalid workspace runner generation');
  }
  return parsed;
}

function writerLabels(scope: Binding, record: KubeResource, writer: Writer) {
  return { ...scope.labels, 'gaia.io/binding': record.metadata.uid, 'gaia.io/generation': String(writer.generation),
    'gaia.io/operation': writer.operation };
}

function ledgerOwner(record: KubeResource) {
  return { apiVersion: 'v1', kind: 'ConfigMap', name: record.metadata.name, uid: record.metadata.uid };
}

function verifyClaimOwner(claim: KubeResource, record: KubeResource, allowProvisional: boolean) {
  const owners = claim.metadata.ownerReferences;
  if (!owners?.length) return;
  const [owner] = owners;
  if (!allowProvisional || owners.length !== 1 || owner.apiVersion !== 'v1' || owner.kind !== 'ConfigMap' ||
      owner.name !== record.metadata.name || owner.uid !== record.metadata.uid || owner.controller || owner.blockOwnerDeletion) {
    throw new WorkspacePoolRecoveryError('storage_unavailable', 'The retained workspace claim has an unexpected dependency');
  }
}

function checkPod(pod: KubeResource | undefined, name: string, scope: Binding, record: KubeResource, writer: Writer): KubeResource {
  const result = owned(pod, name, writerLabels(scope, record, writer), 'writer_unconfirmed');
  if (writer.podUid && result.metadata.uid !== writer.podUid) throw new WorkspacePoolRecoveryError('writer_unconfirmed', 'Workspace pod was replaced outside GAIA');
  return result;
}

function gated(pod: KubeResource): boolean {
  return !pod.spec?.nodeName && pod.spec?.schedulingGates?.some(gate => gate.name === writerGate) === true;
}

function confirmedExit(container?: PodContainerStatus): boolean {
  const exit = container?.state?.terminated;
  return Boolean(exit?.containerID && exit.reason !== 'ContainerStatusUnknown' && Date.parse(exit.finishedAt ?? '') > 0);
}

function stopped(pod: KubeResource): boolean {
  if (!pod.spec?.nodeName) return Boolean(pod.metadata.deletionTimestamp);
  if (!['Succeeded', 'Failed'].includes(pod.status?.phase ?? '')) return false;
  if (pod.status?.reason === 'NodeLost' || pod.status?.conditions?.some(condition =>
    condition.type === 'Ready' && (condition.status === 'Unknown' || condition.reason === 'NodeNotReady'))) return false;
  const init = pod.status?.initContainerStatuses?.find(container => container.name === 'prepare');
  if (!confirmedExit(init)) return false;
  const apps = ['supervisor', 'workload'].map(name => pod.status?.containerStatuses?.find(container => container.name === name));
  if (apps.every(confirmedExit)) return true;

  // A Never-restarting pod cannot start either app until its sole init container succeeds.
  // Require first-attempt failure and explicit never-started states from the original kubelet.
  return pod.spec.restartPolicy === 'Never' && pod.status?.phase === 'Failed' && init?.restartCount === 0 &&
    Boolean(init.state?.terminated?.exitCode) && pod.status.conditions?.some(c => c.type === 'Initialized' && c.status === 'False') === true &&
    apps.every(c => c?.state?.waiting?.reason === 'PodInitializing' && c.restartCount === 0 &&
      !c.containerID && !Object.keys(c.lastState ?? {}).length);
}

function ready(pod: KubeResource): boolean {
  const statuses = pod.status?.containerStatuses;
  const podReady = pod.status?.conditions?.find(condition => condition.type === 'Ready');
  return !pod.metadata.deletionTimestamp && pod.status?.phase === 'Running' &&
    podReady?.status === 'True' &&
    ['supervisor', 'workload'].every(name => statuses?.some(s => s.name === name && s.ready));
}

/** A retained PVC and independent control-plane record outlive every non-restarting workspace pod. */
export class KubernetesWorkspaceRunnerProviderService implements WorkspaceRunnerProviderService {
  constructor(private readonly options: WorkspaceKubernetesProfile, private readonly defaultImage?: string,
    private readonly api: WorkspaceApi = new KubernetesWorkspaceClient(options)) {}

  async poolPodLimit(): Promise<number> {
    const quota = await this.api.get('resourcequotas', 'gaia-workspaces');
    const requested = quota?.spec?.hard?.pods;
    const enforced = quota?.status?.hard?.pods;
    if (quota?.metadata.namespace !== this.options.namespace || quota.metadata.name !== 'gaia-workspaces'
      || quota.metadata.deletionTimestamp || quota.spec?.scopes?.length || quota.spec?.scopeSelector
      || !requested || !enforced || !/^\d+$/.test(requested) || !/^\d+$/.test(enforced)) {
      throw new Error('An enforced namespace pod quota is required for workspace admission');
    }
    const limit = Math.min(Number(requested), Number(enforced));
    if (!Number.isSafeInteger(limit)) throw new Error('Workspace namespace pod quota is out of range');

    return limit;
  }

  async resolveImage(image: string): Promise<string> {
    if ((image !== this.defaultImage && image !== this.options.supervisorImage) ||
      !/@sha256:[a-f0-9]{64}$/.test(this.options.supervisorImage) || !/@sha256:[a-f0-9]{64}$/.test(this.options.workloadImage)) {
      throw new Error('Kubernetes workspace requires the configured digest-pinned images');
    }
    return this.options.supervisorImage;
  }

  private async ledger(scope: Binding) {
    const record = owned(await this.api.get('configmaps', scope.claim, scope.signal), scope.claim, scope.labels, 'storage_unavailable');
    if (record.metadata.deletionTimestamp) throw new WorkspacePoolRecoveryError('storage_unavailable', 'Workspace writer record is being deleted');
    return record;
  }

  private async claim(scope: Binding, record: KubeResource, expectedUid = record.data?.claimUid, allowProvisional = false) {
    const labels = { ...scope.labels, 'gaia.io/binding': record.metadata.uid };
    const claim = owned(await this.api.get('persistentvolumeclaims', scope.claim, scope.signal), scope.claim, labels, 'storage_unavailable');
    verifyClaimOwner(claim, record, allowProvisional);
    if (!expectedUid || claim.metadata.uid !== expectedUid || claim.metadata.deletionTimestamp ||
      claim.status?.phase === 'Lost' || claim.spec?.storageClassName !== this.options.storageClassName ||
      claim.spec.volumeMode !== 'Filesystem' || claim.spec.accessModes?.length !== 1 || claim.spec.accessModes[0] !== this.options.accessMode) {
      throw new WorkspacePoolRecoveryError('storage_unavailable', 'Retained workspace claim is missing, lost or mismatched');
    }

    return claim;
  }

  private async retainClaim(scope: Binding, record: KubeResource) {
    const claim = await this.claim(scope, record, record.data?.claimUid, true);
    if (!claim.metadata.ownerReferences?.length) return;
    // Only a provisionally allocated, empty claim depends on the ledger. Detach the exact
    // UID/resourceVersion before any writer can mount it, and verify the retained identity.
    await this.api.patch('persistentvolumeclaims', claim.metadata, { metadata: { ownerReferences: [] } }, scope.signal);
    await this.claim(scope, record);
  }

  async prepareStorage(storage: WorkspaceStorageBinding, placement?: WorkspaceProviderSelection, lifecycle?: WorkspaceLifecycleContext): Promise<void> {
    const scope = binding(placement, lifecycle);
    storageBinding(storage, scope);
    // The durable admission transaction allows this operation only before storage has ever
    // been confirmed. A cancelled, never-scheduled workspace can already have a lease generation.
    const metadata = { name: scope.claim, labels: scope.labels };
    let record = owned(await this.api.create('configmaps', {
      apiVersion: 'v1', kind: 'ConfigMap', metadata,
      data: { phase: 'provisioning', generation: '0', operation: '', podUid: '', claimUid: '', firstMountPodUid: '' },
    }, scope.signal), scope.claim, scope.labels);
    const writer = readWriter(record);
    if (record.metadata.deletionTimestamp || writer.generation !== 0 || !['released', 'provisioning'].includes(writer.phase)) {
      throw new Error('Unbound retained workspace record requires recovery');
    }
    if (!record.data?.claimUid) {
      // Older controllers refuse this phase throughout a rolling upgrade. They cannot publish
      // a writer against a provisional claim if its new controller disappears midway.
      if (writer.phase !== 'provisioning') record = await this.updateWriter(record, { ...writer, phase: 'provisioning' }, scope.signal);
      const labels = { ...scope.labels, 'gaia.io/binding': record.metadata.uid };
      const claim = owned(await this.api.create('persistentvolumeclaims', { apiVersion: 'v1', kind: 'PersistentVolumeClaim',
        metadata: { name: scope.claim, labels, ownerReferences: [ledgerOwner(record)] }, spec: { storageClassName: this.options.storageClassName,
          volumeMode: 'Filesystem', accessModes: [this.options.accessMode],
          resources: { requests: { storage: String(this.options.storageSizeGiB) + 'Gi' } } },
      }, scope.signal), scope.claim, labels);
      verifyClaimOwner(claim, record, true);
      record = await this.api.patch('configmaps', record.metadata, { data: { claimUid: claim.metadata.uid } }, scope.signal);
    }
    await this.retainClaim(scope, record);
    if (record.data?.phase === 'provisioning') await this.updateWriter(record, { ...writer, phase: 'released' }, scope.signal);
  }

  private async updateWriter(record: KubeResource, writer: Writer, signal?: AbortSignal, firstMountPodUid?: string) {
    const data = { ...writer, generation: String(writer.generation), ...(firstMountPodUid !== undefined && { firstMountPodUid }) };
    return this.api.patch('configmaps', record.metadata, { data }, signal);
  }

  async startWorkspace(args: WorkspaceRunnerStartRequest) {
    const scope = binding(args.placement, args.lifecycle);
    if (args.abortSignal) scope.signal = scope.signal ? AbortSignal.any([scope.signal, args.abortSignal]) : args.abortSignal;
    if (!args.storage || args.runnerProvider !== 'kubernetes' || scope.workspace !== args.runId || scope.generation < 1 ||
      args.runnerImage !== await this.resolveImage(args.runnerImage)) throw new Error('Invalid Kubernetes workspace startup');
    storageBinding(args.storage, scope);
    const bootstrap = runnerBootstrap(args);
    const name = runnerName(scope, scope.generation);
    let record = await this.ledger(scope);
    const claim = await this.claim(scope, record);
    let writer = readWriter(record);
    const operation = digest(bootstrap).slice(0, 40);
    if (writer.phase === 'released' && scope.generation > writer.generation) {
      if (writer.operation) await this.removeGeneration(scope, record, writer, runnerName(scope, writer.generation));
      writer = { phase: 'reserved', generation: scope.generation, operation, podUid: '' };
      record = await this.updateWriter(record, writer, scope.signal);
    }
    if (writer.generation !== scope.generation || writer.operation !== operation || !['active', 'reserved'].includes(writer.phase)) {
      throw new Error('Workspace has an unretired writer or stale generation');
    }
    const labels = writerLabels(scope, record, writer);
    const ownerReferences = [ledgerOwner(record)];
    await this.ensureBootstrap(scope, writer, name, labels, bootstrap, ownerReferences);
    // A create that arrives after a lost lease cannot start a writer. Scheduling requires a
    // second API call after an exact pod UID is committed to the CAS record.
    let pod = writer.phase === 'active' ? await this.api.get('pods', name, scope.signal)
      : await this.api.create('pods', workspacePod(this.options, args, name, labels, claim, record.data!.firstMountPodUid === '', ownerReferences), scope.signal);
    pod = checkPod(pod, name, scope, record, writer);
    if (pod.metadata.deletionTimestamp || (!gated(pod) && !pod.metadata.finalizers?.includes(writerFinalizer))) {
      throw new WorkspacePoolRecoveryError('writer_unconfirmed', 'Workspace pod requires recovery');
    }
    if (writer.phase === 'reserved') {
      if (!gated(pod)) throw new Error('Unbound workspace pod was scheduled');
      writer = { ...writer, phase: 'active', podUid: pod.metadata.uid };
      record = await this.updateWriter(record, writer, scope.signal, record.data!.firstMountPodUid || pod.metadata.uid);
    }
    pod = await this.releaseSchedulingGate(pod, scope.signal);

    return this.waitForReady(scope, record, writer, name, pod);
  }

  private async releaseSchedulingGate(pod: KubeResource, signal?: AbortSignal) {
    if (!gated(pod)) return pod;
    const schedulingGates = pod.spec!.schedulingGates!.filter(gate => gate.name !== writerGate);
    const finalizers = [...new Set([...(pod.metadata.finalizers ?? []), writerFinalizer])];
    return this.api.patch('pods', pod.metadata, { metadata: { finalizers }, spec: { schedulingGates } }, signal);
  }

  private async waitForReady(scope: Binding, record: KubeResource, writer: Writer, name: string, pod: KubeResource | undefined) {
    const deadline = performance.now() + 600_000;
    for (;;) {
      pod = checkPod(pod, name, scope, record, writer);
      if (ready(pod)) return { runnerId: name, startedAt: new Date(), status: 'running' as const };
      if (pod.metadata.deletionTimestamp || ['Failed', 'Succeeded'].includes(pod.status?.phase ?? '') || performance.now() >= deadline) {
        throw new Error('Kubernetes workspace failed to become ready');
      }
      await delay(400, undefined, { signal: scope.signal });
      pod = await this.api.get('pods', name, scope.signal);
    }
  }

  private async ensureBootstrap(scope: Binding, writer: Writer, name: string, labels: Labels, bootstrap: string,
    ownerReferences: CreateResource['metadata']['ownerReferences']) {
    const encoded = Buffer.from(bootstrap).toString('base64');
    const resource = writer.phase === 'active' ? await this.api.get('secrets', name, scope.signal) :
      await this.api.create('secrets', {
        apiVersion: 'v1', kind: 'Secret', metadata: { name, labels, ownerReferences },
        immutable: true, type: 'Opaque',
        data: { 'connection.json': encoded },
      }, scope.signal);
    const secret = owned(resource, name, labels);
    if (!secret.immutable || secret.type !== 'Opaque' || secret.metadata.deletionTimestamp || secret.data?.['connection.json'] !== encoded) {
      throw new Error('Workspace callback credential conflicts');
    }
  }

  async inspectWorkspaceState(name: string, placement?: WorkspaceProviderSelection, lifecycle?: WorkspaceLifecycleContext) {
    const scope = binding(placement, lifecycle), generation = requestedGeneration(scope, name);
    const record = await this.ledger(scope);
    await this.claim(scope, record);
    const writer = readWriter(record);
    if (writer.phase === 'released' && writer.generation <= generation) return 'stopped' as const;
    if (writer.generation !== generation || writer.phase === 'deleting') throw new Error('Workspace writer generation conflicts');
    const pod = await this.api.get('pods', name, scope.signal);
    if (!pod && writer.phase === 'reserved') return 'starting' as const;
    const original = checkPod(pod, name, scope, record, writer);
    if (stopped(original)) return 'stopped' as const;
    if (writer.phase === 'active' && (original.metadata.deletionTimestamp || ['Unknown', 'Failed', 'Succeeded'].includes(original.status?.phase ?? '') ||
        original.status?.conditions?.some(condition => condition.type === 'Ready' &&
          (condition.status === 'Unknown' || ['NodeLost', 'NodeNotReady'].includes(condition.reason ?? ''))))) {
      throw new WorkspacePoolRecoveryError('writer_unconfirmed', 'The execution node has not confirmed the workspace writer state');
    }

    return ready(original) ? 'running' as const : 'starting' as const;
  }

  async inspectWorkspace(id: string, placement?: WorkspaceProviderSelection, lifecycle?: WorkspaceLifecycleContext) {
    return { runnerId: id, state: await this.inspectWorkspaceState(id, placement, lifecycle) };
  }

  async stopWorkspace(name: string, placement?: WorkspaceProviderSelection, lifecycle?: WorkspaceLifecycleContext): Promise<void> {
    const scope = binding(placement, lifecycle), generation = requestedGeneration(scope, name);
    let record = await this.ledger(scope);
    const writer = readWriter(record);
    if (writer.phase === 'released' && writer.generation < generation) {
      if (writer.operation) await this.removeGeneration(scope, record, writer, runnerName(scope, writer.generation));
      await this.updateWriter(record, { generation, phase: 'released', operation: '', podUid: '' }, scope.signal);
      return;
    }
    if (writer.generation !== generation || writer.phase === 'deleting') throw new Error('Cannot retire a different workspace writer');
    const pod = await this.api.get('pods', name, scope.signal);
    if (writer.phase !== 'released') {
      // Only a persisted UID can ever be ungated. A late unbound create stays gated, and cannot
      // acquire this (now retired) generation. A missing already-admitted UID is uncertain.
      let unscheduled = false;
      if (pod) unscheduled = await this.observeTermination(checkPod(pod, name, scope, record, writer), scope);
      else if (writer.phase === 'active') throw new WorkspacePoolRecoveryError('writer_unconfirmed', 'Original workspace writer disappeared before termination was confirmed');
      const unusedFirstMount = unscheduled && record.data?.firstMountPodUid === pod?.metadata.uid;
      record = await this.updateWriter(record, { ...writer, phase: 'released', podUid: pod?.metadata.uid ?? '' },
        scope.signal, unusedFirstMount ? '' : undefined);
    }
    await this.removeGeneration(scope, record, writer, name);
  }

  private async observeTermination(pod: KubeResource, scope: Binding): Promise<boolean> {
    const name = pod.metadata.name, uid = pod.metadata.uid;
    if (!pod.metadata.finalizers?.includes(writerFinalizer)) {
      // The admission gate and writer finalizer change in the same resourceVersion compare-and-swap.
      // A conditional deletion of that gated version cannot race a successful scheduling admission.
      if (!gated(pod)) throw new WorkspacePoolRecoveryError('writer_unconfirmed', 'Workspace writer fence is missing');
      if (!pod.metadata.deletionTimestamp) await this.api.remove('pods', pod.metadata, scope.signal, true);
      return true;
    }
    if (!pod.metadata.deletionTimestamp) await this.api.remove('pods', pod.metadata, scope.signal);
    const timeout = performance.now() + 45_000;
    while (performance.now() < timeout) {
      const current = await this.api.get('pods', name, scope.signal);
      if (current?.metadata.uid !== uid || !current.metadata.finalizers?.includes(writerFinalizer)) {
        throw new WorkspacePoolRecoveryError('writer_unconfirmed', 'Unable to verify original workspace writer termination');
      }
      if (current.metadata.deletionTimestamp && stopped(current)) return !current.spec?.nodeName;
      await delay(400, undefined, { signal: scope.signal });
    }
    throw new WorkspacePoolRecoveryError('writer_unconfirmed', 'Workspace writer termination is unconfirmed; storage remains fenced');
  }

  private async removeGeneration(scope: Binding, record: KubeResource, writer: Writer, name: string) {
    let pod = await this.api.get('pods', name, scope.signal);
    if (pod) {
      checkPod(pod, name, scope, record, writer);
      // A delayed POST from a previously reserved attempt may have reached the API after
      // that generation was retired. A still-gated pod has never mounted the claim.
      if (!writer.podUid && gated(pod) && !pod.metadata.deletionTimestamp) {
        await this.observeTermination(pod, scope);
        pod = await this.api.get('pods', name, scope.signal);
        if (pod) checkPod(pod, name, scope, record, writer);
      }
    }
    if (pod) {
      if (!pod.metadata.deletionTimestamp || !stopped(pod)) throw new Error('Unconfirmed workspace pod cannot be finalized');
      if (pod.metadata.finalizers?.includes(writerFinalizer)) {
        const finalizers = pod.metadata.finalizers.filter(f => f !== writerFinalizer);
        await this.api.patch('pods', pod.metadata, { metadata: { finalizers } }, scope.signal);
      }
    }
    const secret = await this.api.get('secrets', name, scope.signal);
    if (secret) await this.api.remove('secrets', owned(secret, name, writerLabels(scope, record, writer)).metadata, scope.signal);
  }

  async deleteStorage(storage: WorkspaceStorageBinding, placement?: WorkspaceProviderSelection, lifecycle?: WorkspaceLifecycleContext): Promise<void> {
    const scope = binding(placement, lifecycle);
    storageBinding(storage, scope);
    let record = await this.api.get('configmaps', scope.claim, scope.signal);
    if (!record) {
      if (await this.api.get('persistentvolumeclaims', scope.claim, scope.signal)) throw new Error('Retained claim is missing its binding');
      return;
    }
    owned(record, scope.claim, scope.labels);
    const writer = readWriter(record);
    if (writer.generation > scope.generation || !['provisioning', 'released', 'deleting'].includes(writer.phase)) {
      throw new Error('Cannot release storage before the original writer is fenced');
    }
    // An initial PVC create can succeed while its reply or the UID checkpoint is lost.
    // Recover the same binding as prepareStorage, without allocating storage just to delete it.
    if (record.data?.claimUid === '' && writer.generation === 0 && !writer.operation && !writer.podUid &&
        record.data.firstMountPodUid === '') {
      const provisional = await this.api.get('persistentvolumeclaims', scope.claim, scope.signal);
      if (provisional) {
        const original = await this.claim(scope, record, provisional.metadata.uid, true);
        record = await this.api.patch('configmaps', record.metadata, { data: { claimUid: original.metadata.uid } }, scope.signal);
      }
    }
    if (writer.phase !== 'deleting') {
      if (writer.generation > 0) await this.removeGeneration(scope, record, writer, runnerName(scope, writer.generation));
      record = await this.updateWriter(record, { ...writer, phase: 'deleting' }, scope.signal);
    }
    await this.removeBoundClaim(scope, record);
    await this.api.remove('configmaps', record.metadata, scope.signal);
  }

  private async removeBoundClaim(scope: Binding, record: KubeResource): Promise<void> {
    const claim = await this.api.get('persistentvolumeclaims', scope.claim, scope.signal);
    if (!claim) return;
    owned(claim, scope.claim, { ...scope.labels, 'gaia.io/binding': record.metadata.uid });
    verifyClaimOwner(claim, record, true);
    if (claim.metadata.uid !== record.data?.claimUid) throw new Error('Retained claim identity changed before deletion');
    if (!claim.metadata.deletionTimestamp) await this.api.remove('persistentvolumeclaims', claim.metadata, scope.signal);
    const timeout = performance.now() + 10_000;
    let remaining = await this.api.get('persistentvolumeclaims', scope.claim, scope.signal);
    while (remaining && performance.now() < timeout) {
      if (remaining.metadata.uid !== claim.metadata.uid) throw new Error('Workspace claim was replaced during deletion');
      await delay(250, undefined, { signal: scope.signal });
      remaining = await this.api.get('persistentvolumeclaims', scope.claim, scope.signal);
    }
    if (remaining) throw new Error('Workspace claim deletion is pending');
  }
}
