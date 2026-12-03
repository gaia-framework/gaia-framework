import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { isAbsolute } from 'node:path';

interface Metadata {
  name: string;
  uid: string;
  resourceVersion: string;
  labels?: Record<string, string>;
  deletionTimestamp?: string;
}

interface Resources {
  configmap: { data: Record<string, string> };
  pod: {
    status: { phase: string };
    spec: {
      nodeName?: string;
      volumes: { name: string; persistentVolumeClaim?: { claimName: string } }[];
    };
  };
  pvc: { status: { phase: string }; spec: { volumeName?: string; storageClassName?: string } };
  pv: { spec: { claimRef?: { uid: string }; csi?: { driver: string; volumeHandle: string } } };
}

function snapshot(context: string, namespace: string, workspaceId: string) {
  const kubectlPath = process.env.GAIA_KUBECTL_PATH;
  assert.ok(kubectlPath && isAbsolute(kubectlPath), 'Set GAIA_KUBECTL_PATH to the absolute path of your trusted kubectl executable');
  const kubectl = realpathSync(kubectlPath);
  assert.match(namespace, /^[a-z0-9](?:[-a-z0-9]{0,61}[a-z0-9])?$/, 'Invalid namespace');
  assert.match(workspaceId, /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/, 'Invalid workspace ID');
  const claimName = 'gaia-workspace-' + workspaceId;
  function get<K extends keyof Resources>(kind: K, name: string): Resources[K] & { metadata: Metadata } {
    const json = execFileSync(kubectl, [
      '--context', context, '--namespace', namespace, '--request-timeout=10s', 'get', kind, name, '-o', 'json',
    ], { encoding: 'utf8', timeout: 15_000 });
    return JSON.parse(json);
  }

  const ledger = get('configmap', claimName);
  const { phase, generation, podUid, claimUid } = ledger.data;
  assert.equal(ledger.metadata.labels?.['gaia.io/workspace'], workspaceId, 'Unexpected workspace record');
  assert.ok(ledger.metadata.uid && ledger.metadata.resourceVersion, 'Missing workspace record identity or version');
  assert.equal(phase, 'active', 'Capture while the workspace has an active writer');
  assert.match(generation, /^[1-9]\d*$/, 'Invalid writer generation');
  assert.ok(podUid && claimUid, 'Missing writer or volume identity');
  const pod = get('pod', 'workspace-' + workspaceId + '-' + generation);
  const claim = get('pvc', claimName);
  assert.equal(pod.metadata.uid, podUid, 'Writer differs from the saved record');
  assert.equal(pod.metadata.labels?.['gaia.io/binding'], ledger.metadata.uid, 'Writer binding changed');
  assert.equal(pod.status.phase, 'Running', 'Capture while the writer is running');
  assert.ok(pod.spec.volumes.some(v => v.name === 'data' && v.persistentVolumeClaim?.claimName === claimName), 'Writer has a different claim');
  assert.equal(claim.metadata.uid, claimUid, 'Claim differs from the saved record');
  assert.equal(claim.metadata.labels?.['gaia.io/binding'], ledger.metadata.uid, 'Claim binding changed');
  assert.equal(claim.status.phase, 'Bound', 'Claim has no bound volume');
  assert.ok(claim.spec.volumeName && pod.spec.nodeName, 'Missing volume or node');

  const pv = get('pv', claim.spec.volumeName);
  assert.equal(pv.metadata.name, claim.spec.volumeName, 'Unexpected bound volume');
  assert.ok(pv.metadata.uid, 'Missing volume identity');
  assert.equal(pv.spec.claimRef?.uid, claimUid, 'Volume is bound to another claim');
  assert.ok(![ledger, pod, claim, pv].some(resource => resource.metadata.deletionTimestamp), 'A resource is being deleted');
  const csi = pv.spec.csi;
  if (csi) assert.ok(csi.driver && csi.volumeHandle, 'Missing CSI volume identity');
  assert.equal(get('configmap', claimName).metadata.resourceVersion, ledger.metadata.resourceVersion,
    'Writer changed during the capture. Repeat with a stable workspace.');

  return {
    storage: {
      namespace, workspaceId, bindingUid: ledger.metadata.uid, claimUid, volumeName: pv.metadata.name,
      volumeUid: pv.metadata.uid, storageClass: claim.spec.storageClassName,
      ...(csi && { csiDriver: csi.driver, csiHandleSha256: createHash('sha256').update(csi.volumeHandle).digest('hex') }),
    },
    writer: { generation, podUid, nodeName: pod.spec.nodeName },
  };
}

try {
  const [context, namespace, workspaceId, beforePath, ...extra] = process.argv.slice(2);
  if (!context || !namespace || !workspaceId || extra.length) {
    throw new Error('Usage: node verify-workspace-storage.ts CONTEXT NAMESPACE WORKSPACE_ID [FIRST_SNAPSHOT.json]');
  }
  const current = snapshot(context, namespace, workspaceId);
  if (beforePath) {
    const before: ReturnType<typeof snapshot> = JSON.parse(readFileSync(beforePath, 'utf8').replace(/^\uFEFF/, ''));
    assert.deepEqual(current.storage, before.storage, 'Replacement has a different storage identity');
    assert.notEqual(current.writer.podUid, before.writer.podUid, 'The original pod is still selected');
    assert.ok(Number(current.writer.generation) > Number(before.writer.generation), 'Writer generation did not advance');
  }
  console.log(JSON.stringify(current, null, 2));
} catch (error) {
  // Kubectl emits its diagnostic on stderr. Never print the raw JSON from a failed child process.
  console.error(error instanceof Error ? error.message.split('\n')[0] : 'Unable to verify workspace storage');
  process.exitCode = 1;
}
