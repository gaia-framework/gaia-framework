import type { SupervisorConfiguration } from '../supervisor/SupervisorConfiguration.js';

/** Local callbacks can be on the Docker host. Machine connection files retain their HTTPS-only rules. */
export type LocalSupervisorConfiguration = Omit<SupervisorConfiguration, 'guiDelivery' | 'refreshToken'> & {
  localDocker: true;
  artifactTotalBytes: number;
  refreshToken?: string;
  guiDelivery?: never;
};

export function localSupervisorConfiguration(env: NodeJS.ProcessEnv): LocalSupervisorConfiguration {
  const { RUN_ID: workspaceId, RUN_TOKEN: token, RUN_REFRESH_TOKEN: refreshToken, RUN_TOKEN_EXPIRES_AT: expiresAt } = env;
  const generation = Number(env.RUN_GENERATION ?? 1);
  const artifactLimit = env.GAIA_LOCAL_ARTIFACT_TOTAL_BYTES ?? '262144000';
  const artifactTotalBytes = Number(artifactLimit);
  if (env.GAIA_LOCAL_DOCKER !== 'true' || env.GAIA_ISOLATED_WORKLOAD !== undefined
    || !workspaceId || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(workspaceId)
    || !token || !expiresAt || !Number.isFinite(Date.parse(expiresAt)) || Date.parse(expiresAt) <= Date.now()
    || !Number.isSafeInteger(generation) || generation < 1
    || !/^\d+$/.test(artifactLimit) || !Number.isSafeInteger(artifactTotalBytes)
    || (env.RUN_GENERATION === undefined ? refreshToken !== undefined : !refreshToken)
    || (env.WORKSPACE_DIR !== undefined && env.WORKSPACE_DIR !== '/workspace')
    || (env.WORKSPACE_STATE_DIR !== undefined && env.WORKSPACE_STATE_DIR !== '/workspace-state')) {
    throw new Error('Local Docker supervisor configuration is invalid');
  }
  return { localDocker: true, artifactTotalBytes, workspaceId, generation, token, expiresAt, refreshToken,
    httpUrl: callback(env.BACKEND_HTTP_URL, ['http:', 'https:']),
    websocketUrl: callback(env.BACKEND_WS_URL, ['ws:', 'wss:']) };
}

function callback(value: string | undefined, allowed: readonly string[]): string {
  if (!value) throw new Error('Missing local Docker callback');
  const url = new URL(value);
  if (!allowed.includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('Invalid local Docker callback');
  }
  return value;
}
