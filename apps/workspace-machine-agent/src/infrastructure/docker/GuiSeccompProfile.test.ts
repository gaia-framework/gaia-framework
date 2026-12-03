import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { GUI_SECCOMP_PROFILE_JSON, GUI_SECCOMP_PROFILE_SHA256, guiWorkloadSecurityOptions } from './GuiSeccompProfile.js';

interface Rule { names: string[]; action: string; args?: { index: number; value: number; valueTwo?: number; op: string }[]; includes?: { arches?: string[]; caps?: string[] } }
interface Profile { defaultAction: string; defaultErrnoRet: number; syscalls: Rule[] }

const expectedArch = process.arch === 'arm64' ? 'arm64' : 'amd64';

function profile(): Profile { return JSON.parse(GUI_SECCOMP_PROFILE_JSON) as Profile; }

test('GUI policy preserves the complete versioned Docker base before its six explicit additions', () => {
  const p = profile(); assert.equal(p.defaultAction, 'SCMP_ACT_ERRNO'); assert.equal(p.defaultErrnoRet, 1);
  const original = { ...p, syscalls: p.syscalls.slice(0, -6) };
  assert.equal(createHash('sha256').update(JSON.stringify(original)).digest('hex'), '9d5da4e695b24a01b4cb48726b4df096096ed8a9bd2bd6d985ac9c23283734bb');
  assert.equal(GUI_SECCOMP_PROFILE_SHA256, createHash('sha256').update(GUI_SECCOMP_PROFILE_JSON).digest('hex'));
});

test('GUI clone additions require NEWUSER and exactly the approved IPC and NET combinations', () => {
  const added = profile().syscalls.slice(-6), clones = added.slice(0, 4);
  assert.deepEqual(clones.map(rule => rule.args?.[0].valueTwo), [0x10000000, 0x18000000, 0x50000000, 0x58000000]);
  for (const rule of clones) { assert.deepEqual(rule.names, ['clone']); assert.equal(rule.action, 'SCMP_ACT_ALLOW');
    assert.deepEqual(rule.includes, { arches: [expectedArch] }); assert(rule.args && rule.args.length === 1);
    assert.equal(rule.args[0].index, 0); assert.equal(rule.args[0].value, 2114060288); assert.equal(rule.args[0].op, 'SCMP_CMP_MASKED_EQ'); }
  const argumentsByRule = clones.map(rule => { assert(rule.args && rule.args.length === 1); return rule.args[0]; });
  const namespaceBits = [0x00020000, 0x02000000, 0x04000000, 0x08000000, 0x10000000, 0x20000000, 0x40000000];
  for (let flags = 0; flags < 128; flags++) {
    const bits = namespaceBits.reduce((value, bit, i) => value | ((flags & (1 << i)) ? bit : 0), 0);
    const matched = argumentsByRule.some(argument => ((bits | 17) & argument.value) === argument.valueTwo);
    assert.equal(matched, [0x10000000, 0x18000000, 0x50000000, 0x58000000].includes(bits));
  }
});

test('GUI unshare is exact NEWPID and chroot still depends on kernel namespace capabilities', () => {
  const added = profile().syscalls.slice(-6);
  assert.deepEqual(added[4], { names: ['unshare'], action: 'SCMP_ACT_ALLOW', includes: { arches: [expectedArch] },
    args: [{ index: 0, value: 0x20000000, op: 'SCMP_CMP_EQ' }] });
  assert.deepEqual(added[5], { names: ['chroot'], action: 'SCMP_ACT_ALLOW', includes: { arches: [expectedArch] } });
  assert(added.every(rule => !rule.names.some(name => ['mount', 'setns', 'clone3', 'bpf'].includes(name))));
});

test('headless and supervisor selection remains unchanged and returned options cannot mutate fixed GUI policy', () => {
  assert.deepEqual(guiWorkloadSecurityOptions(false), ['no-new-privileges']);
  const options = guiWorkloadSecurityOptions(true); assert.deepEqual(options, ['no-new-privileges', `seccomp=${GUI_SECCOMP_PROFILE_JSON}`]);
  options.pop(); assert.equal(guiWorkloadSecurityOptions(true).length, 2);
});
