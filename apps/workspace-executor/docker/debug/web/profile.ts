// Operator provisioning only. Never fetch policy during a debugging session.
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, stat, writeFile } from 'node:fs/promises';

const upstream =
  'https://raw.githubusercontent.com/moby/profiles/4b8214fc4971e06172938a1f1554ccff6647ee80/seccomp/default.json';
const digest = '6416b47770785a41ac59073cdc77d9fe98517df2799dc83ef207e622de3053f6';

// Run in the operator's private provisioning directory. No path supplied
// by a task or a command-line argument ever reaches the filesystem.
const target = 'gaia-chromium.json';

async function localProfile() {
  const file = 'moby.json';
  const info = await lstat(file);
  if (!info.isFile() || info.size > 2 * 1024 * 1024) throw new Error('Expected a regular Moby profile');
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const opened = await handle.stat();
    if (!opened.isFile() || opened.ino !== info.ino || opened.dev !== info.dev || opened.size !== info.size) {
      throw new Error('Moby profile changed while opening it');
    }
    const data = Buffer.alloc(info.size);
    let offset = 0;
    while (offset < data.length) {
      const { bytesRead } = await handle.read(data, offset, data.length - offset);
      if (!bytesRead) throw new Error('Incomplete Moby profile');
      offset += bytesRead;
    }
    return data;
  } finally {
    await handle.close();
  }
}

const args = process.argv.slice(2);
if (args.length && (args.length !== 1 || args[0] !== '--offline')) {
  throw new Error('Usage: node profile.ts [--offline]');
}
if (process.platform !== 'win32' && ((await stat('.')).mode & 0o022)) {
  throw new Error('Run in a private directory that only the operator can write to');
}
const data = args.length
  ? await localProfile()
  : Buffer.from(await (await fetch(upstream, { signal: AbortSignal.timeout(15000) })).arrayBuffer());
if (createHash('sha256').update(data).digest('hex') !== digest) {
  throw new Error('Unexpected Moby seccomp profile. Check the source and version.');
}

interface Filter {
  index: number;
  value: number;
  valueTwo?: number;
  op: 'SCMP_CMP_EQ' | 'SCMP_CMP_MASKED_EQ';
}

interface SeccompProfile {
  syscalls: { names: string[]; action: string; args?: Filter[] }[];
}

const profile: SeccompProfile = JSON.parse(data.toString('utf8'));

// Chromium creates nested user, PID and network namespaces. Keep Moby's
// default-deny policy and do not grant capabilities or access to setns.
function allow(names: string[], args: Filter[] = []) {
  profile.syscalls.push({ names, action: 'SCMP_ACT_ALLOW', args });
}

allow(['chroot']);
const user = 0x10000000;
const pid = 0x20000000;
const network = 0x40000000;
for (const flags of [user, pid, network, user | pid, pid | network, user | pid | network]) {
  allow(['clone'], [{ index: 0, value: 0x7e020000, valueTwo: flags, op: 'SCMP_CMP_MASKED_EQ' }]);
  allow(['unshare'], [{ index: 0, value: flags, op: 'SCMP_CMP_EQ' }]);
}
const output = JSON.stringify(profile);
await writeFile(target, output, { flag: 'wx', mode: 0o600 });
console.log(createHash('sha256').update(output).digest('hex'));
