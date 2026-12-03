import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { assertAuthorizerCommand, assertAuthorizerStatus, MachineMaintenanceAuthorizer, processStart } from './MachineMaintenanceAuthorizer.js';
import { createMaintenanceIntent } from './MachineMaintenanceIntent.js';

test('authorizer process policy requires root, no-new-privileges and zero effective, bounding and ambient capabilities', () => {
  const status = 'Uid:\t0\t0\t0\t0\nNoNewPrivs:\t1\nCapEff:\t0000000000000000\nCapBnd:\t0000000000000000\nCapAmb:\t0000000000000000\n';
  assertAuthorizerStatus(status);
  for (const field of ['CapEff', 'CapBnd', 'CapAmb']) {
    assert.throws(() => assertAuthorizerStatus(status.replace(field + ':\t0000000000000000', field + ':\t000000000000000b')));
  }
  assert.throws(() => assertAuthorizerStatus(status.replace('NoNewPrivs:\t1', 'NoNewPrivs:\t0')));
  assert.throws(() => assertAuthorizerStatus(status.replace('Uid:\t0\t0\t0\t0', 'Uid:\t1000\t1000\t1000\t1000')));
});

test('live authorizer command binds the exact external maintenance entrypoint and five request references', () => {
  const intent = createMaintenanceIntent({ action: 'activate', installationId: randomUUID(), expectedSelectionSha256: '1'.repeat(64),
    target: { version: 1, releaseId: randomUUID(), manifestSha256: '2'.repeat(64) } });
  const command = ['/opt/gaia/node/bin/node', '/opt/gaia/trusted-tools/maintenance/maintain-service.js', intent.action,
    intent.installationId, intent.target.releaseId, intent.target.manifestSha256, intent.expectedSelectionSha256, ''].join('\0');
  assertAuthorizerCommand(command, intent);
  for (const changed of [command.replace('/opt/gaia/node/bin/node', '/usr/bin/node'), command.replace('trusted-tools', 'workspace-machine-agent'),
    command.replace('activate', 'rollback'), command.replace(intent.installationId, randomUUID()), command.replace('maintain-service.js', 'index.js'),
    command.slice(0, -1), command + 'extra\0']) assert.throws(() => assertAuthorizerCommand(changed, intent));
});

test('process start identity rejects dead or stopped processes and does not split a parenthesized command name', () => {
  const stat = (state: string) => '123 (name with ) inside) ' + [state, ...Array(18).fill('0'), '456', '0'].join(' ');
  assert.equal(processStart(stat('S'), 123), '456'); assert.equal(processStart(stat('R'), 123), '456');
  for (const state of ['Z', 'T', 't', 'X', 'D']) assert.throws(() => processStart(stat(state), 123));
  assert.throws(() => processStart(stat('S'), 124));
  assert.throws(() => processStart('123 invalid', 123));
});

test('missing, legacy or malformed authorizer references refuse without probing arbitrary process IDs', async () => {
  const authorizer = new MachineMaintenanceAuthorizer();
  const intent = createMaintenanceIntent({ action: 'activate', installationId: randomUUID(), expectedSelectionSha256: '1'.repeat(64),
    target: { version: 1, releaseId: randomUUID(), manifestSha256: '2'.repeat(64) } });
  for (const reference of [undefined, null, {}, { version: 1, pid: '../other' }, { version: 0, pid: 1 }]) {
    await assert.rejects(authorizer.assertLive(reference, intent));
  }
});
