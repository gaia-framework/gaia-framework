import { readFile, realpath } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { assertMachineReleaseId } from '../../release/installation/MachineReleaseStaging.js';
import { digest } from '../../release/manifest/MachineReleaseInventory.js';
import { assertAuthorizerStatus, processStart, type MaintenanceAuthorizerReference } from '../activation/MachineMaintenanceAuthorizer.js';
import { quarantineArguments, quarantineUnavailable, type MachineQuarantineRequest } from './MachineQuarantineIntent.js';

/** Self-observation of this fixed disposition role, never an authorization for a later startup. */
export class MachineQuarantineAuthorizer {
  async capture(request: MachineQuarantineRequest): Promise<MaintenanceAuthorizerReference> {
    if (process.platform !== 'linux' || process.getuid?.() !== 0 || process.execPath !== '/opt/gaia/node/bin/node'
      || Number(process.versions.node.split('.')[0]) !== 24) quarantineUnavailable();
    const before = processStart(await readFile('/proc/self/stat', 'utf8'), process.pid);
    const [status, groups, command, boot] = await Promise.all([readFile('/proc/self/status', 'utf8'), readFile('/proc/self/cgroup', 'utf8'),
      readFile('/proc/self/cmdline', 'utf8'), readFile('/proc/sys/kernel/random/boot_id', 'utf8')]);
    assertAuthorizerStatus(status);
    await assertQuarantineCommand(command, request);
    const unit = quarantineOperatorUnit(groups), invocationId = process.env.INVOCATION_ID ?? '';
    if (!/^[a-f0-9]{32}$/.test(invocationId) || before !== processStart(await readFile('/proc/self/stat', 'utf8'), process.pid)) quarantineUnavailable();
    const bootId = boot.trim();
    assertMachineReleaseId(bootId);

    return { version: 1, pid: process.pid, startTime: before, bootId, unit, invocationId, commandSha256: digest(command) };
  }

  async assertCurrent(reference: MaintenanceAuthorizerReference, request: MachineQuarantineRequest): Promise<void> {
    const current = await this.capture(request);
    if (JSON.stringify(current) !== JSON.stringify(reference)) quarantineUnavailable();
  }
}

export async function assertQuarantineCommand(command: string, request: MachineQuarantineRequest): Promise<void> {
  const values = command.split('\0'), script = values[1];
  if (values.length !== 8 || values[0] !== '/opt/gaia/node/bin/node' || !isAbsolute(script)
    || !script.endsWith('/quarantine-service.js') || script.startsWith('/opt/gaia/workspace-machine-agent/') || await realpath(script) !== script) quarantineUnavailable();
  if (![...quarantineArguments(request), ''].every((value, index) => values[index + 2] === value)) quarantineUnavailable();
}

export function quarantineOperatorUnit(groups: string): string {
  const unified = groups.trim().split('\n').filter(value => value.startsWith('0::/'));
  if (unified.length !== 1) quarantineUnavailable();
  const unit = unified[0].split('/').at(-1) ?? '', match = /^gaia-machine-quarantine-([a-f0-9-]{36})\.service$/.exec(unit);
  if (!match) { quarantineUnavailable(); }
  assertMachineReleaseId(match[1]);
  return unit;
}
