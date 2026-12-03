import { expect } from 'chai';
import { randomBytes, randomUUID } from 'node:crypto';
import { operationDigest, type MachineOperation, type WorkspaceConnectionAuthority } from '@gaia-framework/workspace-machine-protocol';
import { AesWorkspaceMachineAuthorityProtector } from '../../../../src/modules/workspaces/infrastructure/security/machines/AesWorkspaceMachineAuthorityProtector.js';

function operation(): Extract<MachineOperation, { kind: 'workspace.ensure' }> {
  const request = {
    version: 1 as const, id: randomUUID(), kind: 'workspace.ensure' as const,
    binding: {
      machineId: randomUUID(), computerId: randomUUID(), userId: 'owner', assignmentGeneration: 1,
      workspaceId: randomUUID(), workspaceGeneration: 2
    },
    spec: {
      supervisorImage: `sha256:${'a'.repeat(64)}`, workloadImage: `sha256:${'b'.repeat(64)}`,
      gui: false, cpuMillis: 1000, memoryBytes: 536_870_912
    }
  };
  return { ...request, requestDigest: operationDigest(request) };
}

function authority(one: MachineOperation): WorkspaceConnectionAuthority {
  return {
    workspaceId: one.binding.workspaceId, generation: one.binding.workspaceGeneration, token: 'PRIVATE_ACCESS_AUTHORITY'.repeat(2),
    refreshToken: 'PRIVATE_REFRESH_AUTHORITY'.repeat(2), expiresAt: new Date(Date.now() + 60_000).toISOString(),
    httpUrl: 'https://callback.example', websocketUrl: 'wss://callback.example/runner'
  };
}

function redigest(one: MachineOperation): MachineOperation {
  const { version, id, kind, binding } = one;
  const request = { version, id, kind, binding, ...('spec' in one ? { spec: one.spec } : {}) };
  return { ...one, requestDigest: operationDigest(request) };
}

describe('AAD-bound private machine workspace authority', () => {
  it('round-trips actual authenticated encryption without exposing keys or plaintext and uses a fresh nonce', () => {
    const key = randomBytes(32), protector = new AesWorkspaceMachineAuthorityProtector(key), one = operation(), input = authority(one);
    const encrypted = protector.seal(input, one), second = protector.seal(input, one);
    expect(protector.open(encrypted, one)).to.deep.equal(input);
    expect(second).not.to.equal(encrypted);
    expect(encrypted).not.to.contain(input.token);
    expect(encrypted).not.to.contain(input.refreshToken);
    expect(JSON.stringify(protector)).to.equal('{}');
    key.fill(0);
    expect(protector.open(encrypted, one)).to.deep.equal(input);
  });

  it('refuses ciphertext swapping across every owner/Computer/machine/workspace/generation/operation/spec binding', () => {
    const protector = new AesWorkspaceMachineAuthorityProtector(randomBytes(32)), one = operation();
    const encrypted = protector.seal(authority(one), one);
    for (const changed of [
      { ...one, id: randomUUID() }, { ...one, spec: { ...one.spec, cpuMillis: 2000 } },
      ...Object.entries({
        userId: 'foreign-owner', machineId: randomUUID(), computerId: randomUUID(),
        workspaceId: randomUUID(), assignmentGeneration: 2, workspaceGeneration: 3
      }).map(([key, value]) => ({ ...one, binding: { ...one.binding, [key]: value } })),
    ]) expect(() => protector.open(encrypted, redigest(changed))).to.throw('unavailable');
    expect(() => protector.seal({ ...authority(one), generation: 3 }, one)).to.throw('could not be protected');
    expect(() => protector.open(encrypted, { ...one, requestDigest: 'c'.repeat(64) })).to.throw('unavailable');
  });

  it('rejects modified envelopes, wrong keys, noncanonical encoding and malformed payloads with secret-free errors', () => {
    const protector = new AesWorkspaceMachineAuthorityProtector(randomBytes(32)), one = operation(), encrypted = protector.seal(authority(one), one);
    const parts = encrypted.split('.');
    for (const invalid of ['PRIVATE_REFRESH_AUTHORITY', 'gcm2.' + parts.slice(1).join('.'), encrypted + '=',
      ['gcm1', parts[1], 'a'.repeat(22), parts[3]].join('.'), encrypted.slice(0, -8) + 'aaaaaaaa']) {
      expect(() => protector.open(invalid, one)).to.throw('Protected machine workspace authority is unavailable');
    }
    expect(() => new AesWorkspaceMachineAuthorityProtector(randomBytes(32)).open(encrypted, one)).to.throw('unavailable');
    expect(() => new AesWorkspaceMachineAuthorityProtector(randomBytes(16))).to.throw('256-bit');
  });
});
