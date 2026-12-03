import assert from 'node:assert/strict';
import test from 'node:test';
import { createLocalMachineDockerClient } from './createLocalMachineDockerClient.js';

test('refuses inherited Docker endpoints and credentials instead of selecting another machine', { skip: process.platform !== 'linux' }, () => {
  const variables = ['DOCKER_HOST', 'DOCKER_TLS_VERIFY', 'DOCKER_CERT_PATH', 'DOCKER_CONTEXT', 'DOCKER_PATH_PREFIX', 'DOCKER_CLIENT_TIMEOUT'];
  const saved = new Map(variables.map(name => [name, process.env[name]]));
  try {
    for (const name of variables) delete process.env[name];
    assert(createLocalMachineDockerClient());
    for (const name of variables) {
      process.env[name] = 'PRIVATE_CONFIGURATION_SENTINEL';
      assert.throws(createLocalMachineDockerClient, error => error instanceof Error && error.message === 'Agent service must unset ambient Docker configuration');
      delete process.env[name];
    }
  } finally {
    for (const [name, value] of saved) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
  }
});
