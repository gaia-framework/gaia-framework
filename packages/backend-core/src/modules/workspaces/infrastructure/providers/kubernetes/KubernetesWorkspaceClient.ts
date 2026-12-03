import { readFile } from 'node:fs/promises';
import { request } from 'node:https';
import type { WorkspaceKubernetesProfile } from '../../../../../shared/domain/models/workspaces/WorkspaceExecutionPlacement.js';

export type Collection = 'pods' | 'persistentvolumeclaims' | 'configmaps' | 'secrets' | 'serviceaccounts' | 'resourcequotas';
type WritableCollection = Exclude<Collection, 'serviceaccounts' | 'resourcequotas'>;
type OwnerReference = { apiVersion: string; kind: string; name: string; uid: string; controller?: boolean; blockOwnerDeletion?: boolean };
export type CreateResource = { metadata: { name: string; labels: Record<string, string>; finalizers?: string[];
  ownerReferences?: OwnerReference[] }; [key: string]: unknown };

export interface ObjectMeta {
  name: string;
  namespace: string;
  uid: string;
  resourceVersion: string;
  annotations?: Record<string, string>;
  labels?: Record<string, string>;
  ownerReferences?: OwnerReference[];
  finalizers?: string[];
  deletionTimestamp?: string;
}

export interface PodContainerStatus {
  name: string;
  ready?: boolean;
  restartCount?: number;
  containerID?: string;
  lastState?: object;
  state?: { waiting?: { reason?: string }; terminated?: { containerID?: string; finishedAt?: string; reason?: string; exitCode?: number } };
}

export interface KubeResource {
  metadata: ObjectMeta;
  automountServiceAccountToken?: boolean;
  data?: Record<string, string>;
  type?: string;
  immutable?: boolean;
  spec?: { nodeName?: string; restartPolicy?: string; schedulingGates?: Array<{ name: string }>; accessModes?: string[];
    storageClassName?: string; volumeName?: string; volumeMode?: string; scopes?: string[];
    scopeSelector?: unknown; hard?: Record<string, string> };
  status?: { phase?: string; reason?: string; containerStatuses?: PodContainerStatus[]; initContainerStatuses?: PodContainerStatus[];
    conditions?: Array<{ type: string; status: string; reason?: string }>;
    hard?: Record<string, string> };
}

/** Operations are scoped to the execution namespace. The workload service account is read-only. */
export class KubernetesWorkspaceClient {
  private readonly api: URL;

  constructor(private readonly config: Pick<WorkspaceKubernetesProfile, 'apiServer' | 'namespace' | 'caFile' | 'tokenFile'>) {
    this.api = new URL(config.apiServer);
    if (this.api.protocol !== 'https:' || this.api.username || this.api.password || this.api.search || this.api.hash || this.api.pathname !== '/') {
      throw new Error('Kubernetes API must be a trusted HTTPS origin');
    }
    if (!/^[a-z0-9](?:[-a-z0-9]{0,61}[a-z0-9])?$/.test(config.namespace)) {
      throw new Error('Invalid workspace namespace');
    }
  }

  async get(collection: Collection, name: string, signal?: AbortSignal): Promise<KubeResource | undefined> {
    try {
      return await this.send('GET', collection, name, undefined, signal);
    } catch (error) {
      if (error instanceof KubernetesResponseError && error.status === 404) return undefined;
      throw error;
    }
  }

  async create(collection: WritableCollection, object: CreateResource, signal?: AbortSignal): Promise<KubeResource> {
    try {
      return await this.send('POST', collection, '', object, signal);
    } catch (error) {
      if (!(error instanceof KubernetesResponseError) || error.status !== 409) throw error;

      // A caller must verify the existing object's binding and immutable identity before using it.
      const existing = await this.get(collection, object.metadata.name, signal);
      if (!existing) throw error;
      return existing;
    }
  }

  patch(collection: WritableCollection, meta: ObjectMeta, patch: object, signal?: AbortSignal): Promise<KubeResource> {
    return this.send('PATCH', collection, meta.name, {
      ...patch,
      metadata: {
        ...('metadata' in patch ? patch.metadata as object : {}),
        uid: meta.uid,
        resourceVersion: meta.resourceVersion,
      },
    }, signal);
  }

  async remove(collection: WritableCollection, meta: ObjectMeta, signal?: AbortSignal, requireMatch = false): Promise<void> {
    try {
      await this.send('DELETE', collection, meta.name, {
        apiVersion: 'v1', kind: 'DeleteOptions', preconditions: { uid: meta.uid, resourceVersion: meta.resourceVersion },
      }, signal);
    } catch (error) {
      if (requireMatch || !(error instanceof KubernetesResponseError && error.status === 404)) throw error;
    }
  }

  private async send(method: string, collection: Collection, name: string, body?: object, signal?: AbortSignal): Promise<KubeResource> {
    const [ca, token] = await Promise.all([readFile(this.config.caFile), readFile(this.config.tokenFile, 'utf8')]);
    const path = '/api/v1/namespaces/' + this.config.namespace + '/' + collection + (name ? '/' + encodeURIComponent(name) : '');
    const bytes = body && Buffer.from(JSON.stringify(body));
    const timeout = AbortSignal.timeout(10_000);

    return new Promise<KubeResource>((resolve, reject) => {
      const req = request(this.api, {
        path, method, ca, rejectUnauthorized: true, signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        headers: { Authorization: 'Bearer ' + token.trim(), Accept: 'application/json', ...(bytes && {
          'Content-Type': method === 'PATCH' ? 'application/merge-patch+json' : 'application/json', 'Content-Length': bytes.length,
        }) },
      }, response => {
        const chunks: Buffer[] = [];
        let length = 0;
        response.once('error', reject);
        response.on('data', (chunk: Buffer) => {
          length += chunk.length;
          if (length > 1_048_576) req.destroy(new Error('Oversized Kubernetes response'));
          else chunks.push(chunk);
        });
        response.on('end', () => {
          if (!response.statusCode || response.statusCode < 200 || response.statusCode >= 300) {
            reject(new KubernetesResponseError(response.statusCode ?? 0));
            return;
          }

          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')) as KubeResource);
          } catch {
            reject(new Error('Invalid Kubernetes response'));
          }
        });
      });
      req.once('error', reject);
      req.end(bytes);
    });
  }
}

class KubernetesResponseError extends Error {
  constructor(readonly status: number) { super('Kubernetes workspace API returned HTTP ' + status); }
}
