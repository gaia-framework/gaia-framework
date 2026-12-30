import { validGithubDestination } from '@gaia-framework/action-executor-core/checkout';
import { createHash, randomBytes } from 'node:crypto';
import type { SocketWrapper } from '../../../shared/types/SocketWrapper.js';
import { requireCode, type Config, type Grant } from '../../../modules/code/domain/Session.js';
import type { LocalAgentToolService } from '../../../core/infrastructure/ai/tools/implementations/localagent/LocalAgentToolService.js';

type Device = NonNullable<Config['folderDevices']>[number];
type Registration = { socket: SocketWrapper; sessionId: string; policy: string; grants: Grant[]; key: Buffer };
type FolderRow = {
  handle: string; revision: string; name: string; branch: string; pathHash: string; hasCheck: boolean; allowBranches?: boolean; full?: boolean; githubRepository?: string;
};
const registries = new WeakMap<LocalAgentToolService, FolderRegistry>();

export function folderRegistry(service: LocalAgentToolService) {
  return registries.get(service);
}

// An individually approved origin can use only the owner's linked account.
// Never take authorization, credential sources or policy flags from a socket.
function linkedAccount(device: Device, row: FolderRow): Grant['github'] {
  const policy = device.github;
  const repository = row.githubRepository;
  if (repository === undefined) return;
  requireCode(row.hasCheck && typeof repository === 'string' && validGithubDestination(repository) &&
    policy && Array.isArray(policy.owners) && policy.owners.some(owner => typeof owner === 'string' &&
      owner.toLowerCase() === repository.split('/')[0].toLowerCase()),
  'Approve this GitHub owner on the Code server before connecting.', 403);
  return {
    repository, account: true, access: policy.access ?? 'read', paired: policy.paired === true,
    allowChatDraft: policy.allowChatDraft === true, allowChatPush: policy.allowChatPush === true,
    allowChatReady: policy.allowChatReady === true, allowChatMerge: policy.allowChatMerge === true,
    allowMerge: policy.allowMerge === true, automation: policy.automation,
  };
}

function target(device: Device, row: FolderRow): Grant {
  const { owner, deviceId, repositoryGroup, label } = device;
  requireCode(row && typeof row.handle === 'string' && /^[a-zA-Z0-9][\w-]{0,62}$/.test(row.handle) &&
    typeof row.name === 'string' && row.name.trim() && row.name.length <= 160 &&
    !/[\\/\p{Cc}\p{Cf}]/u.test(row.name) && typeof row.branch === 'string' &&
    /^\w[\w./-]{0,200}$/.test(row.branch) && !row.branch.includes('..') &&
    typeof row.revision === 'string' && /^[a-f0-9-]{36}$/.test(row.revision) &&
    typeof row.pathHash === 'string' && /^[a-f0-9]{64}$/.test(row.pathHash) &&
    typeof row.hasCheck === 'boolean');
  const id = createHash('sha256').update(JSON.stringify([owner, deviceId, row.handle])).digest('hex').slice(0, 28);
  return {
    id: 'folder-' + id, name: row.name, users: [owner], branch: row.branch,
    ...(row.githubRepository === undefined ? {} : { github: linkedAccount(device, row) }),
    ...(row.allowBranches === true ? { baseBranches: ['*'] } : {}),
    allowFullAccess: device.allowFullAccess === true && row.full === true || undefined,
    interactive: true, test: row.hasCheck ? 'Local Agent check' : '',
    repositoryGroup, repositoryPathHash: row.pathHash,
    local: { deviceId, handle: row.handle, revision: row.revision, registeredFolder: true, label },
  };
}

/** Socket-scoped targets. Never persist session keys or accept owner, policy,
 * file paths, command lines or credentials from an agent. */
export class FolderRegistry {
  private service?: LocalAgentToolService;
  private readonly entries = new Map<string, Registration>();
  private readonly observed = new WeakSet<SocketWrapper>();

  constructor(private readonly devices: () => Config['folderDevices']) {}

  attach(service: LocalAgentToolService, signal: AbortSignal) {
    this.service = service;
    registries.set(service, this);
    signal.addEventListener('abort', () => {
      if (registries.get(service) === this) registries.delete(service);
      for (const entry of this.entries.values()) entry.key.fill(0);
      this.entries.clear();
    }, { once: true });
  }

  device(owner: string, deviceId?: string) {
    const matches = this.devices()?.filter(item => item.owner === owner && item.deviceId === deviceId);
    if (matches?.length !== 1 || !owner || !deviceId) return;
    const device = matches[0];
    if (device.label?.trim() && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(device.repositoryGroup ?? '')) return device;
  }

  register(socket: SocketWrapper, rows: unknown) {
    const { userId, deviceId, connectionId, sessionId } = socket;
    const device = this.device(userId, deviceId);
    requireCode(device && deviceId && connectionId && sessionId && socket.connectedDeviceConnectionId && !socket.abortSignal?.aborted &&
      Array.isArray(rows) && rows.length <= 128);
    const grants = rows.map(row => target(device, row));
    requireCode(grants.length <= 1 || !grants.some(grant => !!grant.github), 'Connect an individual export grant separately.');
    requireCode(new Set(grants.map(g => g.id)).size === grants.length &&
      new Set(grants.map(g => g.repositoryPathHash)).size === grants.length);
    grants.sort((a, b) => a.id.localeCompare(b.id));
    const id = JSON.stringify([userId, deviceId]);
    const key = randomBytes(32);
    this.entries.get(id)?.key.fill(0);
    this.entries.set(id, { socket, sessionId, grants, policy: JSON.stringify(device), key });
    if (!this.observed.has(socket)) {
      this.observed.add(socket);
      socket.on('close', () => {
        const active = this.entries.get(id);
        if (active?.socket === socket) {
          active.key.fill(0);
          this.entries.delete(id);
        }
      });
    }
    return key.toString('hex');
  }

  private current(device: Device) {
    const record = this.entries.get(JSON.stringify([device.owner, device.deviceId]));
    if (record?.policy === JSON.stringify(device) && !record.socket.abortSignal?.aborted &&
      record.socket.sessionId === record.sessionId && record.socket.userId === device.owner &&
      record.socket.deviceId === device.deviceId && (!this.service || this.service.isCurrentCodeSocket(record.socket))) {
      return record;
    }
  }

  targets(config: Config) {
    const targets = [...config.targets];
    for (const device of config.folderDevices ?? []) {
      for (const grant of this.current(device)?.grants ?? []) {
        if (!targets.some(other => other.id === grant.id || (other.local?.deviceId === device.deviceId &&
            other.local.handle === grant.local!.handle))) targets.push(grant);
      }
    }
    return targets;
  }

  binding(owner: string, local: NonNullable<Grant['local']>) {
    const device = this.device(owner, local.deviceId);
    const current = device && this.current(device);
    requireCode(current, 'Reconnect the approved Code folder.', 403);
    requireCode(current.grants.some(grant =>
      grant.local?.handle === local.handle && grant.local.revision === local.revision),
    'Reconnect the approved Code folder.', 403);
    return { key: current.key, sessionId: current.sessionId };
  }
}
