import type { ActionBinding } from '../protocol/ActionFrames.js';

/** An explicit, non-secret binding is all the workload needs from its launcher. */
export function workloadConfiguration(environment: NodeJS.ProcessEnv): { binding: ActionBinding; gui: boolean; browser: boolean } {
  if (environment.GAIA_ISOLATED_WORKLOAD !== 'true') throw new Error('Isolated workload requires explicit configuration');
  const workspaceId = environment.GAIA_WORKSPACE_ID, generation = Number(environment.GAIA_WORKSPACE_GENERATION);
  if (!workspaceId || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(workspaceId)
    || !Number.isSafeInteger(generation) || generation < 1) throw new Error('Invalid workload binding');
  for (const name of Object.keys(environment)) if (managementEnvironmentName(name)) throw new Error('Management authority must not enter the workload');
  const gui = featureEnabled(environment.GAIA_WORKLOAD_GUI, 'GUI');
  const browser = featureEnabled(environment.GAIA_WORKLOAD_BROWSER, 'browser');
  if (browser && !gui) throw new Error('Private browser requires an explicit GUI workload');

  return { binding: { workspaceId, generation }, gui, browser };
}

function featureEnabled(value: string | undefined, name: string): boolean {
  if (value !== undefined && !['true', 'false'].includes(value)) throw new Error(`Invalid workload ${name} declaration`);
  return value === 'true';
}

function managementEnvironmentName(name: string): boolean {
  return /(?:^|_)(?:TOKEN|SECRET|PASSWORD|CREDENTIALS?|PRIVATE_KEY|API_KEY)(?:$|_)/i.test(name)
    || /^(?:AZURE|AWS|GCP|GOOGLE|MACHINE|BACKEND)_/i.test(name);
}
