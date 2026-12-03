import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const execute = promisify(execFile);
if (process.argv.length !== 2)
  throw new Error('Qualification output is generated; path arguments are not accepted');
const directory = await mkdtemp(join(tmpdir(), 'gaia-local-vm-seed-')); // No caller-selected path or existing keys.
if (process.platform === 'win32') {
  const account = await execute('whoami.exe', ['/user', '/fo', 'csv', '/nh'], { windowsHide: true });
  const sid = account.stdout.match(/S-1-\d+(?:-\d+)+/)?.[0];
  if (!sid) throw new Error('Cannot establish private qualification directory ownership');
  await execute(
    'icacls.exe',
    [
      directory,
      '/inheritance:r',
      '/grant:r',
      `*${sid}:(OI)(CI)F`,
      '/grant:r',
      '*S-1-5-18:(OI)(CI)F',
      '/grant:r',
      '*S-1-5-32-544:(OI)(CI)F',
    ],
    { windowsHide: true },
  );
}
const attempt = randomUUID(),
  dataUuid = randomUUID();
const hostname = `gaia-computer-${attempt.slice(0, 8)}`;
for (const name of ['client-ed25519', 'ssh-host-ed25519']) {
  await execute(
    'ssh-keygen',
    ['-q', '-t', 'ed25519', '-N', '', '-C', `gaia-qualification-${attempt}`, '-f', join(directory, name)],
    { windowsHide: true },
  );
}
const clientKey = (await readFile(join(directory, 'client-ed25519.pub'), 'utf8')).trim();
const hostKey = (await readFile(join(directory, 'ssh-host-ed25519.pub'), 'utf8')).trim();
const privateHostKey = (await readFile(join(directory, 'ssh-host-ed25519'), 'utf8')).trim();
const diskBytes = 48 * 1024 ** 3;
const setup = `#!/bin/bash
set -euo pipefail
udevadm settle
# This qualification VM has exactly OS SCSI slot 0 and a newly created blank data disk in slot 1.
lsblk --bytes --json --nodeps --output NAME,SIZE,TYPE,FSTYPE,MOUNTPOINTS /dev/sdb > /var/lib/gaia-qualification/data-before.json
python3 - <<'PY'
import json
disk=json.load(open('/var/lib/gaia-qualification/data-before.json'))['blockdevices']
assert len(disk)==1
disk=disk[0]
assert disk['name']=='sdb' and int(disk['size'])==${diskBytes} and disk['type']=='disk'
assert not disk.get('fstype') and not any(disk.get('mountpoints') or [])
PY
test "$(lsblk --noheadings --output NAME /dev/sdb | wc -l)" -eq 1
wipefs --no-act --json /dev/sdb > /var/lib/gaia-qualification/data-signatures-before.json
python3 - <<'PY'
import json
assert not json.load(open('/var/lib/gaia-qualification/data-signatures-before.json'))['signatures']
PY
mkfs.ext4 -q -U ${dataUuid} /dev/sdb
install -d -m 0700 /srv/gaia-data
mount -t ext4 -o nodev,nosuid UUID=${dataUuid} /srv/gaia-data
printf '%s\\n' 'UUID=${dataUuid} /srv/gaia-data ext4 defaults,nodev,nosuid,nofail 0 2' >> /etc/fstab
# Root owns the mount so a non-root host process cannot rename protected workspace parents.
chown root:root /srv/gaia-data
chmod 0711 /srv/gaia-data
install -d -o ubuntu -g ubuntu -m 0700 /srv/gaia-data/workspaces /srv/gaia-data/supervisor-state /srv/gaia-data/agent-state
findmnt --json --mountpoint /srv/gaia-data --output TARGET,FSTYPE,UUID,FSROOT,OPTIONS,ID,MAJ:MIN > /var/lib/gaia-qualification/data-after.json
lsblk --json --output NAME,SIZE,TYPE,FSTYPE,UUID,MOUNTPOINTS,SERIAL > /var/lib/gaia-qualification/blocks-after.json
usermod -aG docker ubuntu
systemctl enable --now docker
printf '%s\\n' '${attempt}' > /var/lib/gaia-qualification/ready
`;
const indent = (value: string, spaces: number) =>
  value
    .split('\n')
    .map((line) => `${' '.repeat(spaces)}${line}`)
    .join('\n');
const userdata = `#cloud-config
hostname: ${hostname}
manage_etc_hosts: true
disable_root: true
ssh_pwauth: false
ssh_deletekeys: true
ssh_keys:
  ed25519_private: |
${indent(privateHostKey, 4)}
  ed25519_public: ${JSON.stringify(hostKey)}
ssh_authorized_keys:
  - ${JSON.stringify(clientKey)}
package_update: true
packages:
  - docker.io
  - ca-certificates
  - libstdc++6
write_files:
  - path: /usr/local/sbin/gaia-qualification-storage
    owner: root:root
    permissions: '0700'
    content: |
${indent(setup.trimEnd(), 6)}
runcmd:
  - [mkdir, -p, /var/lib/gaia-qualification]
  - [/usr/local/sbin/gaia-qualification-storage]
`;
await writeFile(join(directory, 'user-data'), userdata, { mode: 0o600, flag: 'wx' });
await writeFile(join(directory, 'meta-data'), `instance-id: ${attempt}\nlocal-hostname: ${hostname}\n`, {
  mode: 0o600,
  flag: 'wx',
});
await writeFile(
  join(directory, 'seed-manifest.json'),
  JSON.stringify(
    {
      attempt,
      hostname,
      dataUuid,
      diskBytes,
      hostPublicKey: hostKey,
      privateClientKey: join(directory, 'client-ed25519'),
      directory,
      status: 'PREPARED_NOT_BOOTED',
    },
    null,
    2,
  ),
  { mode: 0o600, flag: 'wx' },
);
console.log(JSON.stringify({ attempt, directory, status: 'PREPARED_NOT_BOOTED' }));
