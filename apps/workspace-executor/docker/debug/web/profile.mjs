// Operator provisioning only. Never fetch policy during a debugging session.
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const upstream =
  'https://raw.githubusercontent.com/moby/profiles/4b8214fc4971e06172938a1f1554ccff6647ee80/seccomp/default.json';
const digest = '6416b47770785a41ac59073cdc77d9fe98517df2799dc83ef207e622de3053f6';

const [, , destination, local] = process.argv;
if (!destination) throw new Error('Usage: node profile.mjs OUTPUT [PATH_TO_MOBY_DEFAULT_JSON]');
const data = local
  ? await readFile(local)
  : Buffer.from(await (await fetch(upstream, { signal: AbortSignal.timeout(15000) })).arrayBuffer());
if (createHash('sha256').update(data).digest('hex') !== digest) {
  throw new Error('Unexpected Moby seccomp profile. Check the source and version.');
}

const profile = JSON.parse(data);
// Chromium creates nested user, PID and network namespaces. Keep Moby's
// default-deny policy and do not grant capabilities or access to setns.
const allow = (names, args = []) => profile.syscalls.push({ names, action: 'SCMP_ACT_ALLOW', args });
allow(['chroot']);
const user = 0x10000000;
const pid = 0x20000000;
const network = 0x40000000;
for (const flags of [user, pid, network, user | pid, pid | network, user | pid | network]) {
  allow(['clone'], [{ index: 0, value: 0x7e020000, valueTwo: flags, op: 'SCMP_CMP_MASKED_EQ' }]);
  allow(['unshare'], [{ index: 0, value: flags, op: 'SCMP_CMP_EQ' }]);
}
const output = JSON.stringify(profile);
await writeFile(resolve(destination), output, { flag: 'wx', mode: 0o600 });
console.log(createHash('sha256').update(output).digest('hex'));
