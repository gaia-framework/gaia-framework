import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const workspace = fileURLToPath(new URL('../', import.meta.url));

// Only add files whose fixtures own their resources and tolerate another file running alongside them.
const parallelFiles = [
  'test/integration/http/RequestParsing.integration.test.ts',
  'test/integration/kubernetes/AcceptanceApiTransport.test.ts',
  'test/integration/mcp/McpHttpClient.integration.test.ts',
  'test/integration/openapi/DeviceHistoryContracts.test.ts',
  'test/integration/openapi/Documentation.test.ts',
  'test/integration/persistence/KnowledgeImports.integration.test.ts',
  'test/integration/persistence/TaskScheduleHydration.integration.test.ts',
  'test/integration/realtime/RealtimeBootstrapAuth.test.ts',
  'test/integration/runs/RunRecoveryPagination.test.ts',
  'test/integration/runs/RunToolResultDiscovery.test.ts',
  'test/integration/storage/NativeImageFixture.integration.test.ts',
  'test/integration/subagents/execution/SubagentBudgets.integration.test.ts',
  'test/integration/subagents/execution/SubagentLifecycleRetention.integration.test.ts',
  'test/integration/subagents/execution/SubagentParallel.integration.test.ts',
  'test/integration/subagents/execution/SubagentUsageMigration.integration.test.ts',
  'test/integration/subagents/http/SubagentHttp.integration.test.ts',
  'test/integration/subagents/http/SubagentVoiceAdmission.integration.test.ts',
  'test/integration/subagents/http/SubagentVoiceApproval.integration.test.ts',
  'test/integration/subagents/progress/SubagentProgressPublicationPostgres.integration.test.ts',
  'test/integration/subagents/recovery/SubagentDuplicateDelivery.integration.test.ts',
  'test/integration/subagents/recovery/SubagentExternalJoin.integration.test.ts',
  'test/integration/subagents/recovery/SubagentJoinRecovery.integration.test.ts',
  'test/integration/subagents/recovery/SubagentLeaseFencing.integration.test.ts',
  'test/integration/subagents/recovery/SubagentRecoveryPostgres.integration.test.ts',
  'test/integration/subagents/scheduling/SubagentSchedulingClaims.integration.test.ts',
];

export const integrationRuns = {
  serial: ['test/**/*.test.ts', ...parallelFiles.flatMap(file => ['--exclude', file])],
  parallel: ['--parallel', '--jobs', '2', ...parallelFiles],
};

// The backend config loader reserves the two-argument --config <file> form.
export const mochaOptions = ['--config=.mocharc.integration.json', '--require', 'dotenv/config'];

function runIntegrationTests(args: string[]): number {
  const [first, ...rest] = args;
  const selectedGroup = first === 'serial' || first === 'parallel';
  const groups: (keyof typeof integrationRuns)[] = selectedGroup ? [first] : ['serial', 'parallel'];
  const forwarded = selectedGroup ? rest : args;

  for (const group of groups) {
    const result = spawnSync(process.execPath, [
      '--import', 'tsx', require.resolve('mocha/bin/mocha.js'),
      ...mochaOptions, ...integrationRuns[group], ...forwarded,
    ], { cwd: workspace, stdio: 'inherit' });
    if (result.error) throw result.error;
    if (result.status !== 0) return result.status ?? 1;
  }

  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = runIntegrationTests(process.argv.slice(2));
}
