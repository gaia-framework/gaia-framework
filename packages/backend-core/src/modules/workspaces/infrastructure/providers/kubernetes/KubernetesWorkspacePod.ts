import { createHash } from 'node:crypto';
import { WorkspaceConnectionAuthoritySchema } from '@gaia-framework/workspace-machine-protocol';
import { kubernetesSandboxConfigurationError, type WorkspaceKubernetesProfile } from '../../../../../shared/domain/models/workspaces/WorkspaceExecutionPlacement.js';
import type { WorkspaceRunnerStartRequest } from '../../../domain/ports/providers/WorkspaceRunnerProviderService.js';
import type { KubeResource } from './KubernetesWorkspaceClient.js';

export const writerGate = 'gaia.io/writer-authorized';
export const writerFinalizer = 'gaia.io/observe-writer-stop';
export const managedBy = 'gaia-workspaces';
export const digest = (value: string) => createHash('sha256').update(value).digest('hex');

export function runnerBootstrap(args: WorkspaceRunnerStartRequest) {
  if (args.env.RUN_ID !== args.runId || Number(args.env.RUN_GENERATION) !== args.lifecycle?.lease.generation || args.ports) {
    throw new Error('Unsupported Kubernetes runner binding or ports');
  }
  const authority = WorkspaceConnectionAuthoritySchema.parse({
    workspaceId: args.runId, generation: Number(args.env.RUN_GENERATION), token: args.env.RUN_TOKEN,
    refreshToken: args.env.RUN_REFRESH_TOKEN, expiresAt: args.env.RUN_TOKEN_EXPIRES_AT,
    httpUrl: args.env.BACKEND_HTTP_URL, websocketUrl: args.env.BACKEND_WS_URL,
  });
  if (Date.parse(authority.expiresAt) <= Date.now()) throw new Error('Expired Kubernetes runner credentials');
  return JSON.stringify(authority);
}

// Runs only in the trusted, non-root init container. The workload never sees the volume root,
// the journal, the credential Secret or the PVC's immutable filesystem binding.
const initWorkspace = [
  "const fs = require('node:fs');",
  "const root = '/retained';",
  "const marker = root + '/.gaia-volume';",
  "const expected = process.env.GAIA_VOLUME_BINDING;",
  "if (!fs.existsSync(marker)) {",
  "  if (process.env.GAIA_FIRST_WRITER !== 'true' || fs.readdirSync(root).some(n => n !== 'lost+found')) throw Error('Retained filesystem identity is missing');",
  "  fs.writeFileSync(marker, expected, { flag: 'wx', mode: 0o600, flush: true });",
  "}",
  "if (fs.readFileSync(marker, 'utf8') !== expected) throw Error('Retained filesystem identity changed');",
  "for (const dir of ['files', 'state', 'home']) {",
  "  const path = root + '/' + dir;",
  "  fs.mkdirSync(path, { recursive: true, mode: 0o700 });",
  "  if (!fs.lstatSync(path).isDirectory()) throw Error('Invalid retained directory');",
  "  fs.chmodSync(path, 0o700);",
  "}",
  "const temp = root + '/state/.connection-' + require('node:crypto').randomUUID();",
  "fs.writeFileSync(temp, fs.readFileSync('/bootstrap/connection.json'), { flag: 'wx', mode: 0o600, flush: true });",
  "fs.renameSync(temp, root + '/state/connection.json');",
  "for (const dir of [root + '/state', root]) { const fd = fs.openSync(dir, 'r'); try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); } }",
].join('\n');

const security = {
  runAsNonRoot: true, runAsUser: 1000, runAsGroup: 1000, readOnlyRootFilesystem: true, allowPrivilegeEscalation: false,
  capabilities: { drop: ['ALL'] }, seccompProfile: { type: 'RuntimeDefault' },
};

function resources(cpu: number, memory: number) {
  const allocation = { cpu: String(cpu) + 'm', memory: String(memory), 'ephemeral-storage': '64Mi' };
  return { requests: allocation, limits: allocation };
}

function containerCommand(options: WorkspaceKubernetesProfile, role: 'workload' | 'supervisor', command: string[]) {
  if (!options.sandbox) return command;
  const { supervisorPolicySha256, workloadPolicySha256, maxProcesses } = options.sandbox;
  return ['/usr/local/libexec/gaia-sandbox', role, supervisorPolicySha256, workloadPolicySha256, String(maxProcesses), ...command];
}

export function workspacePod(options: WorkspaceKubernetesProfile, args: WorkspaceRunnerStartRequest, name: string,
  labels: Record<string, string>, claim: KubeResource, firstWriter: boolean,
  ownerReferences: Array<{ apiVersion: string; kind: string; name: string; uid: string }>) {
  const sandboxError = kubernetesSandboxConfigurationError(options);
  if (sandboxError) throw new Error(sandboxError);

  const supervisorCpu = Math.ceil(options.cpuMillis / 4);
  const supervisorMemory = Math.ceil(options.memoryBytes / 4);
  const reserve = resources(supervisorCpu, supervisorMemory);
  const files = { name: 'data', subPath: 'files', mountPath: '/workspace' };
  const socket = { name: 'action-socket', mountPath: '/run/gaia-action' };
  const callbackCA = { name: 'ca', mountPath: '/run/gaia-ca.pem', subPath: 'ca.pem', readOnly: true };
  const ca = options.callbackCaConfigMap;
  const outputPolicy = options.maxShellOutputBytes === undefined ? []
    : [{ name: 'GAIA_WORKSPACE_MAX_OUTPUT_BYTES', value: String(options.maxShellOutputBytes) }];
  const containers = [{
    name: 'supervisor', image: options.supervisorImage,
    command: containerCommand(options, 'supervisor', ['node', '/app/apps/workspace-executor/dist/isolated/supervisor/main.js']),
    env: [{ name: 'GAIA_ISOLATED_SUPERVISOR', value: 'true' }, ...outputPolicy, ...(ca ? [{ name: 'NODE_EXTRA_CA_CERTS', value: '/run/gaia-ca.pem' }] : [])],
    volumeMounts: [{ ...files, readOnly: true }, { ...socket, readOnly: true }, { name: 'data', subPath: 'state', mountPath: '/workspace-state' },
      ...(ca ? [callbackCA] : [])],
    securityContext: security, resources: reserve,
  }, {
    name: 'workload', image: options.workloadImage,
    command: containerCommand(options, 'workload', ['node', '/app/apps/workspace-executor/dist/isolated/workload/main.js']),
    env: [{ name: 'GAIA_ISOLATED_WORKLOAD', value: 'true' }, { name: 'GAIA_WORKSPACE_ID', value: args.runId },
      { name: 'GAIA_WORKSPACE_GENERATION', value: String(args.lifecycle!.lease.generation) }, { name: 'HOME', value: '/workspace-home' },
      { name: 'TMPDIR', value: '/tmp' }, ...outputPolicy],
    volumeMounts: [files, socket, { name: 'data', subPath: 'home', mountPath: '/workspace-home' }, { name: 'tmp', mountPath: '/tmp' }],
    securityContext: { ...security, seccompProfile: { type: 'Localhost', localhostProfile: options.workloadSeccompProfile } },
    readinessProbe: { exec: { command: ['test', '-S', '/run/gaia-action/action.sock'] }, periodSeconds: 2, timeoutSeconds: 2 },
    resources: resources(options.cpuMillis - supervisorCpu, options.memoryBytes - supervisorMemory),
  }];
  return {
    apiVersion: 'v1', kind: 'Pod',
    metadata: { name, labels, ownerReferences },
    spec: {
      schedulingGates: [{ name: writerGate }], restartPolicy: 'Never', terminationGracePeriodSeconds: 30,
      automountServiceAccountToken: false, serviceAccountName: 'gaia-workspace', enableServiceLinks: false,
      ...(options.runtimeClassName && { runtimeClassName: options.runtimeClassName }),
      ...(options.imagePullSecretName && { imagePullSecrets: [{ name: options.imagePullSecretName }] }),
      nodeSelector: { ...options.nodeSelector, 'kubernetes.io/os': 'linux',
        'kubernetes.io/arch': (options.architecture ?? 'linux/amd64').split('/')[1] },
      securityContext: { runAsNonRoot: true, runAsUser: 1000, runAsGroup: 1000, fsGroup: 1000,
        fsGroupChangePolicy: 'OnRootMismatch', seccompProfile: { type: 'RuntimeDefault' } },
      initContainers: [{
        name: 'prepare', image: options.supervisorImage,
        command: containerCommand(options, 'supervisor', ['node', '--input-type=commonjs', '-e', initWorkspace]),
        env: [{ name: 'GAIA_VOLUME_BINDING', value: claim.metadata.uid }, { name: 'GAIA_FIRST_WRITER', value: String(firstWriter) }],
        securityContext: security, resources: reserve, volumeMounts: [{ name: 'data', mountPath: '/retained' },
          { name: 'bootstrap', mountPath: '/bootstrap', readOnly: true }],
      }], containers,
      volumes: [{ name: 'data', persistentVolumeClaim: { claimName: claim.metadata.name } },
        { name: 'action-socket', emptyDir: { medium: 'Memory', sizeLimit: '1Mi' } }, { name: 'tmp', emptyDir: { sizeLimit: '64Mi' } },
        { name: 'bootstrap', secret: { secretName: name, defaultMode: 0o440 } },
        ...(ca ? [{ name: 'ca', configMap: { name: ca, items: [{ key: 'ca.pem', path: 'ca.pem' }] } }] : [])],
    },
  };
}
