// Operator provisioning only. Never fetch policy during a debugging session.
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, realpath, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, parse, sep } from 'node:path';

const upstream =
  'https://raw.githubusercontent.com/moby/profiles/4b8214fc4971e06172938a1f1554ccff6647ee80/seccomp/default.json';
const digest = '6416b47770785a41ac59073cdc77d9fe98517df2799dc83ef207e622de3053f6';

// Operators choose the directory. Require an existing, canonical parent
// and a single filename. Never follow an output link or overwrite a policy.
async function policyPath(input: string, output: boolean) {
  const name = basename(input);
  const path = input.slice(parse(input).root.length);
  if (
    !name ||
    name === '.' ||
    path.includes(':') ||
    path.split(/[\\/]/).includes('..') ||
    /[\\/]$/.test(input) ||
    Array.from(input).some((ch) => ch.charCodeAt(0) < 32)
  ) {
    throw new Error('Expected a profile file path without traversal');
  }
  const parent = await realpath(dirname(input));
  if (output && process.platform !== 'win32' && ((await stat(parent)).mode & 0o002)) {
    throw new Error('Use a private directory to store the profile');
  }
  return join(parent, name);
}

async function localProfile(input: string, destination: string) {
  const file = await policyPath(input, false);
  const roots = [dirname(destination), await realpath(process.cwd()), await realpath(homedir())];
  if (!roots.some((root) => dirname(root) !== root && file.startsWith(root + sep))) {
    throw new Error('Read the offline profile from the output directory, your home or the working directory.');
  }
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

const [, , destination, local] = process.argv;
if (!destination) throw new Error('Usage: node --import tsx profile.ts OUTPUT [PATH_TO_MOBY_DEFAULT_JSON]');
const target = await policyPath(destination, true);
const data = local
  ? await localProfile(local, target)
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
