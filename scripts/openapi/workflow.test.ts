import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix, resolve } from 'node:path';
import { after, before as beforeAll, test } from 'node:test';
import { load } from 'js-yaml';
import { oasdiffVersion } from './compare.js';

interface WorkflowStep {
  id?: string;
  name: string;
  env?: Record<string, string>;
  run?: string;
  shell?: string;
}

interface Workflow {
  on: {
    pull_request: null;
    push: { branches: string[]; paths: string[] };
    workflow_dispatch: { inputs: Record<string, unknown> };
  };
  permissions: Record<string, string>;
  defaults: { run: { shell: string } };
  jobs: { validate: { env: Record<string, string>; steps: WorkflowStep[] } };
}

const workflow = load(
  readFileSync(new URL('../../.github/workflows/openapi.yml', import.meta.url), 'utf8'),
) as Workflow;
const selection = workflow.jobs.validate.steps.find((step) => step.id === 'comparison-base');
const comparison = workflow.jobs.validate.steps.find((step) => step.env?.BASE_SHA);
let selectionScript: string;
let comparisonScript: string;
beforeAll(() => {
  assert(selection?.run);
  assert(comparison?.run);
  selectionScript = selection.run;
  comparisonScript = comparison.run;
});
const temporary = mkdtempSync(join(tmpdir(), 'gaia-openapi-workflow-'));
after(() => rmSync(temporary, { recursive: true, force: true }));

// Git for Windows includes Bash; Linux CI uses the same Bash flags as Actions.
const bash = process.platform === 'win32'
  ? resolve(execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim(), '../../../bin/bash.exe')
  : 'bash';
const before = '1'.repeat(40);
const target = '2'.repeat(40);
const fallback = '3'.repeat(40);
const mocks = `
git() {
  printf 'git:%s\\n' "$*" >> "$MOCK_CALLS"
  [[ "$*" == 'rev-parse origin/develop' ]] || return 1
  if [[ "$MOCK_GIT_FAILURE" == true ]]; then return 1; fi
  printf '%s' "$MOCK_FALLBACK"
}
`;

interface Scenario {
  name: string;
  event?: string;
  branch?: string;
  created?: boolean;
  previous?: string;
  gitFailure?: boolean;
  explicit?: string;
  expected?: string;
  fails?: boolean;
  error?: RegExp;
}

const scenarios: Scenario[] = [
  {
    name: 'pull requests use the exact target',
    event: 'pull_request',
    expected: target,
  },
  {
    name: 'manual runs use the supplied target',
    event: 'workflow_dispatch',
    expected: target,
  },
  {
    name: 'main pushes use the previous commit',
    branch: 'main',
    expected: before,
  },
  {
    name: 'develop pushes use the previous commit',
    branch: 'develop',
    expected: before,
  },
  {
    name: 'new main branches retain the fetched-develop fallback',
    branch: 'main',
    created: true,
    previous: '0'.repeat(40),
    expected: fallback,
  },
  {
    name: 'missing fetched develop fails a new-branch comparison',
    created: true,
    gitFailure: true,
    fails: true,
  },
  {
    name: 'unsupported events fail',
    event: 'schedule',
    error: /Unsupported comparison event/,
  },
  {
    name: 'malformed manual SHAs cannot inject workflow outputs',
    event: 'workflow_dispatch',
    explicit: `${target}\nextra=value`,
    error: /exact 40-character commit SHA/,
  },
  {
    name: 'missing push baselines fail instead of skipping comparison',
    previous: '',
    error: /exact 40-character commit SHA/,
  },
];

for (const [index, scenario] of scenarios.entries()) {
  test(`workflow baseline: ${scenario.name}`, () => {
    const output = join(temporary, `${index}.output`);
    const calls = join(temporary, `${index}.calls`);
    const result = spawnSync(bash, ['--noprofile', '--norc', '-e', '-o', 'pipefail'], {
      input: mocks + selectionScript,
      encoding: 'utf8',
      timeout: 10_000,
      env: {
        ...process.env,
        EVENT_NAME: scenario.event ?? 'push',
        PR_BASE_SHA: scenario.explicit ?? target,
        MANUAL_BASE_SHA: scenario.explicit ?? target,
        PUSH_BEFORE_SHA: scenario.previous ?? before,
        PUSH_CREATED: String(scenario.created ?? false),
        GITHUB_REF_NAME: scenario.branch ?? 'develop',
        GITHUB_OUTPUT: output.replaceAll('\\', '/'),
        MOCK_CALLS: calls.replaceAll('\\', '/'),
        MOCK_FALLBACK: fallback,
        MOCK_GIT_FAILURE: String(scenario.gitFailure ?? false),
      },
    });
    assert.ifError(result.error);

    if (scenario.fails || scenario.error) {
      assert.notEqual(result.status, 0);
      // Command failures can produce no stderr; the failed exit is the important assertion.
      if (scenario.error) assert.match(result.stderr, scenario.error);
      assert.equal(existsSync(output), false);
      return;
    }

    assert.equal(result.status, 0, result.stderr);
    assert.equal(readFileSync(output, 'utf8'), `sha=${scenario.expected}\n`);

    if (!scenario.created) {
      const recorded = existsSync(calls) ? readFileSync(calls, 'utf8') : '';
      assert.equal(recorded, '', 'Existing-branch, PR and manual baselines need no Git lookup');
    }
  });
}

test('feature branches use PR verification without a duplicate push run', () => {
  assert.equal(workflow.on.pull_request, null, 'PR verification must remain unfiltered');
  assert.deepEqual(workflow.on.push.branches, ['main', 'develop']);
  assert(workflow.on.push.paths.includes('packages/backend-core/**'));
  assert(workflow.on.push.paths.includes('packages/workspace-machine-protocol/**'));
  assert(workflow.on.push.paths.includes('apps/workspace-executor/src/isolated/workload/browser/**'));
  assert(workflow.on.workflow_dispatch.inputs.base_sha);
  assert.deepEqual(workflow.permissions, { contents: 'read' });
});

test('Dependabot routing keeps contract and release checks on their inputs', () => {
  const source = readFileSync(new URL('../../.github/workflows/dependency-pr-scope.yml', import.meta.url), 'utf8');
  const selector = load(source) as { jobs: { paths: { steps: { with: { filters: string } }[] } } };
  const filters = load(selector.jobs.paths.steps[0].with.filters) as Record<'packages' | 'openapi', string[]>;
  const matches = (paths: string[], patterns: string[]) =>
    paths.some(path => patterns.some(pattern => posix.matchesGlob(path, pattern)));
  for (const input of workflow.on.push.paths) {
    const example = input.replace('**', 'file.ts');
    assert(matches([example], filters.openapi), `Missing OpenAPI input: ${input}`);
  }
  const cases = [
    { paths: ['runtimes/jupyter/locks/full.txt'], packages: false, openapi: false },
    { paths: ['docs/package.json', 'docs/yarn.lock'], packages: false, openapi: false },
    { paths: ['apps/frontend/package.json', 'yarn.lock'], packages: false, openapi: true },
    { paths: ['packages/local-agent/package.json'], packages: true, openapi: true },
    { paths: ['runtimes/python/requirements.txt', 'packages/backend-core/package.json'], packages: true, openapi: true },
    { paths: ['firmware/gaia-embedded-device-kit/src/Device.cpp'], packages: true, openapi: false },
    { paths: ['apps/mcp-gateway/server.openapi.ts'], packages: false, openapi: true },
  ];
  for (const example of cases) {
    for (const check of ['packages', 'openapi'] as const) {
      assert.equal(matches(example.paths, filters[check]), example[check], `${check} for ${example.paths.join(', ')}`);
    }
  }
});

test('workflow passes the selected SHA unchanged to the independent comparison command', () => {
  assert.equal(comparison.env?.BASE_SHA, '${{ steps.comparison-base.outputs.sha }}');
  mkdirSync(join(temporary, 'artifacts/openapi'), { recursive: true });
  const argumentsFile = join(temporary, 'comparison.arguments');
  const result = spawnSync(bash, ['--noprofile', '--norc', '-e', '-o', 'pipefail'], {
    input: 'node() { printf "%s\\n" "$@" > "$MOCK_ARGUMENTS"; }\n' + comparisonScript,
    cwd: temporary,
    encoding: 'utf8',
    timeout: 10_000,
    env: { ...process.env, BASE_SHA: target, MOCK_ARGUMENTS: argumentsFile.replaceAll('\\', '/') },
  });

  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(readFileSync(argumentsFile, 'utf8').trim().split('\n'), [
    '--import', 'tsx', 'scripts/openapi/compare.ts', '--base', target, '--output', 'artifacts/openapi',
  ]);
});

test('the workflow version pin matches the checker used locally and in compatibility tests', () => {
  assert.equal(workflow.jobs.validate.env.OASDIFF_VERSION, oasdiffVersion);
});

for (const step of workflow.jobs.validate.steps.filter((step) => step.run?.includes('| tee '))) {
  test(`logged workflow failures propagate: ${step.name}`, () => {
    assert.equal(step.shell ?? workflow.defaults?.run?.shell, 'bash');
    const log = step.run?.match(/\| tee (artifacts\/openapi\/[\w.-]+)/)?.[1];
    assert(log, 'The logged step must retain its diagnostic artifact');
    mkdirSync(join(temporary, 'artifacts/openapi'), { recursive: true });
    const result = spawnSync(bash, ['--noprofile', '--norc', '-e', '-o', 'pipefail'], {
      input: 'node() { echo "intentional command failure"; return 23; }\n'
        + 'yarn() { echo "intentional command failure"; return 23; }\n' + step.run,
      cwd: temporary,
      encoding: 'utf8',
      timeout: 10_000,
      env: { ...process.env, BASE_SHA: target },
    });

    assert.ifError(result.error);
    assert.equal(result.status, 23, result.stderr);
    assert.match(readFileSync(join(temporary, log), 'utf8'), /intentional command failure/);
  });
}
