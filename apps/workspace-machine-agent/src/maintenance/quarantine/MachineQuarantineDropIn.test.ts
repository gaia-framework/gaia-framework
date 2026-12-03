import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chmod, link, mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { assertQuarantineMaskedState, LinuxMachineUnitQuarantine } from './LinuxMachineUnitQuarantine.js';
import { readQuarantineDropIn, type QuarantineDropIn } from './MachineQuarantineDropIn.js';
import { maintenanceServiceUnit } from '../activation/MachineMaintenanceIntent.js';

const path = '/etc/systemd/system/' + maintenanceServiceUnit(randomUUID());
const captured: QuarantineDropIn = { path: path + '.d/10-retained-disk.conf', device: '1', inode: '2', mode: 0o644,
  bytes: 10, sha256: 'a'.repeat(64), modifiedNanoseconds: '3', changedNanoseconds: '4' };
function state() { return { LoadState: 'masked', FragmentPath: path, SourcePath: '', Transient: 'no', DropInPaths: '', NeedDaemonReload: 'no' }; }

test('a mask without retained drop-ins still requires no pending reload', () => {
  assertQuarantineMaskedState(state(), path, null);
  for (const value of ['yes', '', 'unknown']) assert.throws(() => assertQuarantineMaskedState({ ...state(), NeedDaemonReload: value }, path, null));
});
test('systemd255 masked reload flag is accepted only with the exact independently captured disk drop-in', () => {
  for (const value of ['no', 'yes']) assertQuarantineMaskedState({ ...state(), DropInPaths: captured.path, NeedDaemonReload: value }, path, captured);
  assert.throws(() => assertQuarantineMaskedState({ ...state(), DropInPaths: captured.path, NeedDaemonReload: 'unknown' }, path, captured));
});
test('missing, foreign, multiple and differently named masked-unit drop-ins refuse', () => {
  for (const value of ['', '/foreign', captured.path + ' /foreign']) {
    assert.throws(() => assertQuarantineMaskedState({ ...state(), DropInPaths: value, NeedDaemonReload: 'yes' }, path, captured));
  }
  const foreign = { ...captured, path: path + '.d/20-other.conf' };
  assert.throws(() => assertQuarantineMaskedState({ ...state(), DropInPaths: foreign.path, NeedDaemonReload: 'yes' }, path, foreign));
});
test('a captured drop-in never authorizes a different fragment, source, transient or unmasked unit', () => {
  for (const changed of [{ FragmentPath: '/foreign' }, { SourcePath: '/generated' }, { Transient: 'yes' }, { LoadState: 'loaded' }]) {
    assert.throws(() => assertQuarantineMaskedState({ ...state(), DropInPaths: captured.path, NeedDaemonReload: 'yes', ...changed }, path, captured));
  }
});

const native = { skip: process.platform !== 'linux' || process.getuid?.() !== 0 || process.env.GAIA_RUN_MACHINE_RELEASE_ACCEPTANCE !== 'true' };
async function fixture(): Promise<string> {
  if (!(await readFile('/proc/self/mountinfo', 'utf8')).includes(' /etc/gaia/workspace-machine-agent ')) throw new Error('Drop-in tests require isolated configuration mount');
  const root = '/etc/gaia/workspace-machine-agent/quarantine-dropin-test-' + randomUUID();
  await mkdir(root, { mode: 0o700 }); console.log(JSON.stringify({ kind: 'quarantine-dropin-fixture-retained', root })); return root;
}

async function diskDropIn(root: string, unit: string): Promise<string> {
  const directory = join(root, unit + '.d'); await mkdir(directory, { mode: 0o700 });
  const file = join(directory, '10-retained-disk.conf'); await writeFile(file, '[Service]\nReadWritePaths=/srv/gaia-data\n', { mode: 0o600 }); return file;
}
test('mask verification binds actual protected drop-in inode and bytes across reload and refuses later changes', native, async () => {
  const root = await fixture(), id = randomUUID(), unit = maintenanceServiceUnit(id), file = await diskDropIn(root, unit);
  let masked = false;
  const commands = { async journal() { throw new Error('Unexpected journal access'); }, async systemctl(args: readonly string[]) {
    if (args.includes('list-jobs')) return '';
    if (args.includes('daemon-reload')) { masked = true; return ''; }
    return ['Id=' + unit, 'Names=' + unit, 'ActiveState=inactive', 'MainPID=0', 'ControlGroup=', 'Slice=' + (masked ? '' : 'system-gaia\\x2dworkspace\\x2dmachine\\x2dagent\\x2dverified.slice'),
      'LoadState=' + (masked ? 'masked' : 'loaded'), 'FragmentPath=' + join(root, unit), 'DropInPaths=' + file,
      'SourcePath=', 'Transient=no', 'NeedDaemonReload=' + (masked ? 'yes' : 'no')].join('\n');
  } };
  const adapter = new LinuxMachineUnitQuarantine(id, commands, root), mask = await adapter.create();
  assert.deepEqual(mask.dropIn, await readQuarantineDropIn(root, unit)); await adapter.reloadAndVerify(mask);
  await writeFile(file, '[Service]\nReadWritePaths=/srv/gaia-data-changed\n'); await assert.rejects(adapter.verify(mask));
});
test('unknown drop-in members, directory aliases, hardlinked and writable files fail closed', native, async () => {
  const root = await fixture();
  const unknown = maintenanceServiceUnit(randomUUID()), unknownFile = await diskDropIn(root, unknown);
  await writeFile(join(root, unknown + '.d', '20-unknown.conf'), 'unexpected'); await assert.rejects(readQuarantineDropIn(root, unknown));
  const alias = maintenanceServiceUnit(randomUUID()); await symlink(join(root, unknown + '.d'), join(root, alias + '.d'));
  await assert.rejects(readQuarantineDropIn(root, alias));
  const linked = maintenanceServiceUnit(randomUUID()), linkedFile = await diskDropIn(root, linked);
  await link(linkedFile, join(root, 'extra-link')); await assert.rejects(readQuarantineDropIn(root, linked));
  const writable = maintenanceServiceUnit(randomUUID()), writableFile = await diskDropIn(root, writable);
  await chmod(writableFile, 0o620); await assert.rejects(readQuarantineDropIn(root, writable));
  assert.equal(await readFile(unknownFile, 'utf8'), '[Service]\nReadWritePaths=/srv/gaia-data\n');
});
