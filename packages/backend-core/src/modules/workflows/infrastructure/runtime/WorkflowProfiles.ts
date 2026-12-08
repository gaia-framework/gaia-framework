import type { ConfigService } from '@gaia-framework/config';
import { createHash } from 'node:crypto';
import { checkWorkflowConnection, type WorkflowProfileUsage } from '../../../../config/WorkflowConnectionSettings.js';

export interface TemporalProfile {
  id: string;
  address: string;
  namespace: string;
  taskQueue: string;
  deploymentId?: string;
  tls: boolean;
  apiKey?: string;
  certificateFile?: string;
  privateKeyFile?: string;
}

export interface WorkflowProfiles {
  defaultProfile: string;
  profiles: Record<string, 'native' | 'temporal'>;
  deploymentIds: Record<string, string>;
  temporal: TemporalProfile[];
  draining?: string[];
}

function temporalProfile(config: ConfigService, id: string, usage: WorkflowProfileUsage): TemporalProfile {
  const prefix = 'workflows.' + id;
  const credentials =
    usage === 'connection'
      ? {
          apiKey: config.getOptionalString(prefix + '.apiKey') || undefined,
          certificateFile: config.getOptionalString(prefix + '.certificateFile') || undefined,
          privateKeyFile: config.getOptionalString(prefix + '.privateKeyFile') || undefined,
        }
      : {};
  const baseQueue = config.getOptionalString(prefix + '.taskQueue') || 'gaia-workflows-v1';
  const admissionBuild = config.getOptionalString(prefix + '.admissionBuild');
  const build =
    usage === 'connection' ? (config.getOptionalString(prefix + '.workerBuild') ?? admissionBuild) : admissionBuild;
  const taskQueue = build && build !== 'legacy' ? baseQueue + '--' + build : baseQueue;
  if (build && Buffer.byteLength(taskQueue) > 255) throw new Error('Versioned Temporal task queue exceeds 255 bytes');
  return {
    id,
    address: config.getString(prefix + '.address'),
    namespace: config.getString(prefix + '.namespace'),
    taskQueue,
    ...credentials,
    tls: config.getOptionalBoolean(prefix + '.tls') ?? id === 'temporal-cloud',
  };
}

export function readWorkflowProfiles(
  config: ConfigService,
  usage: WorkflowProfileUsage = 'admission',
): WorkflowProfiles {
  const profiles: WorkflowProfiles = {
    profiles: { native: 'native' },
    deploymentIds: {},
    defaultProfile: config.getOptionalString('workflows.defaultProfile') ?? 'native',
    temporal: [],
    draining: [],
  };
  for (const id of ['temporal-self-hosted', 'temporal-cloud']) {
    if (!config.getOptionalBoolean('workflows.' + id + '.enabled')) continue;
    const profile = temporalProfile(config, id, usage);
    checkWorkflowConnection(id, profile, usage, (field, message) => {
      throw new Error(id + '.' + field + ': ' + message);
    });
    profiles.profiles[id] = 'temporal';
    const admission = temporalProfile(config, id, 'admission');
    const identity = (p: TemporalProfile) =>
      createHash('sha256')
        .update(JSON.stringify([p.address, p.namespace, p.taskQueue]))
        .digest('hex');
    profiles.deploymentIds[id] = identity(admission);
    profile.deploymentId = identity(profile);
    if (config.getOptionalBoolean('workflows.' + id + '.draining')) profiles.draining!.push(id);
    profiles.temporal.push(profile);
  }
  if (!profiles.profiles[profiles.defaultProfile]) throw new Error('The default workflow profile must be enabled');
  return profiles;
}
