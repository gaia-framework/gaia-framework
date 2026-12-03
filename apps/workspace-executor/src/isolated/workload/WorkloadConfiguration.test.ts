import assert from 'node:assert/strict';
import test from 'node:test';
import { workloadConfiguration } from './WorkloadConfiguration.js';

test('admits only explicit workspace binding and fails closed for management or cloud environment authority', () => {
  const environment = { GAIA_ISOLATED_WORKLOAD: 'true', GAIA_WORKSPACE_ID: '327c5b44-beeb-4264-a102-a462a09f8b81',
    GAIA_WORKSPACE_GENERATION: '2', GAIA_DISPLAY_BACKEND: 'headless', PATH: '/usr/bin' };
  assert.deepEqual(workloadConfiguration(environment), { binding: { workspaceId: environment.GAIA_WORKSPACE_ID, generation: 2 }, gui: false, browser: false });
  for (const name of ['RUN_TOKEN', 'RUN_REFRESH_TOKEN', 'MACHINE_CREDENTIAL', 'NODE_AUTH_TOKEN', 'AZURE_ACCESS_TOKEN',
    'AWS_ACCESS_KEY_ID', 'OPENAI_API_KEY', 'PRIVATE_KEY', 'BACKEND_HTTP_URL']) {
    assert.throws(() => workloadConfiguration({ ...environment, [name]: 'PRIVATE_SENTINEL' }), error => error instanceof Error && !error.message.includes('PRIVATE_SENTINEL'));
  }
  assert.throws(() => workloadConfiguration({ ...environment, GAIA_WORKSPACE_GENERATION: '0' }));
  assert.throws(() => workloadConfiguration({ ...environment, GAIA_WORKSPACE_ID: '-'.repeat(36) }));
});

test('browser launch is separately opt-in and cannot bypass GUI admission', () => {
  const environment = { GAIA_ISOLATED_WORKLOAD: 'true', GAIA_WORKSPACE_ID: '327c5b44-beeb-4264-a102-a462a09f8b81', GAIA_WORKSPACE_GENERATION: '1' };
  assert.equal(workloadConfiguration({ ...environment, GAIA_WORKLOAD_GUI: 'true' }).browser, false);
  assert.throws(() => workloadConfiguration({ ...environment, GAIA_WORKLOAD_BROWSER: 'true' }), /requires an explicit GUI/);
  assert.throws(() => workloadConfiguration({ ...environment, GAIA_WORKLOAD_GUI: 'true', GAIA_WORKLOAD_BROWSER: 'yes' }), /Invalid workload browser/);
  assert.equal(workloadConfiguration({ ...environment, GAIA_WORKLOAD_GUI: 'true', GAIA_WORKLOAD_BROWSER: 'true' }).browser, true);
});

test('requires an explicit boolean GUI declaration without changing the headless default', () => {
  const environment = { GAIA_ISOLATED_WORKLOAD: 'true', GAIA_WORKSPACE_ID: '327c5b44-beeb-4264-a102-a462a09f8b81', GAIA_WORKSPACE_GENERATION: '1' };
  assert.equal(workloadConfiguration({ ...environment, GAIA_WORKLOAD_GUI: 'true' }).gui, true);
  assert.equal(workloadConfiguration({ ...environment, GAIA_WORKLOAD_GUI: 'false' }).gui, false);
  for (const value of ['', 'TRUE', 'yes']) assert.throws(() => workloadConfiguration({ ...environment, GAIA_WORKLOAD_GUI: value }), /Invalid workload GUI/);
});
