import { readFile, realpath } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { digest } from '../../release/manifest/MachineReleaseInventory.js';
import { assertMachineReleaseId } from '../../release/installation/MachineReleaseStaging.js';
import { LinuxMachineServiceCommands, parseSystemdProperties, type MachineServiceCommands } from '../systemd/LinuxMachineService.js';
import { assertAuthorizerStatus, processStart, type MaintenanceAuthorizerReference } from '../activation/MachineMaintenanceAuthorizer.js';
import { handoffArguments, preparationArguments, successorUnavailable, validateSuccessorHandoffRequest,
  validateSuccessorPreparationRequest, type SuccessorHandoffRequest, type SuccessorPreparationRequest } from './MachineSuccessorIntent.js';
import { validateSuccessorIssuer } from './MachineSuccessorRecords.js';

type Request = SuccessorPreparationRequest | SuccessorHandoffRequest;

/** Fixed successor roles only. The abandoned issuer/ticket cannot issue a new handoff. */
export class MachineSuccessorAuthorizer {
  constructor(private readonly commands: MachineServiceCommands = new LinuxMachineServiceCommands()) {}

  async capture(request: Request): Promise<MaintenanceAuthorizerReference> {
    if (process.execPath !== '/opt/gaia/node/bin/node' || Number(process.versions.node.split('.')[0]) !== 24) successorUnavailable();
    return this.observe(process.pid, request);
  }

  async assertLive(reference: MaintenanceAuthorizerReference, request: Request): Promise<void> {
    validateSuccessorIssuer(reference, role(request));
    if (JSON.stringify(await this.observe(reference.pid, request)) !== JSON.stringify(reference)) successorUnavailable();
  }

  private async observe(pid: number, request: Request): Promise<MaintenanceAuthorizerReference> {
    if (process.platform !== 'linux' || process.getuid?.() !== 0 || !Number.isSafeInteger(pid) || pid < 1) successorUnavailable();
    const root = '/proc/' + pid, before = processStart(await readFile(root + '/stat', 'utf8'), pid);
    const [status, groups, command, boot] = await Promise.all([readFile(root + '/status', 'utf8'), readFile(root + '/cgroup', 'utf8'),
      readFile(root + '/cmdline', 'utf8'), readFile('/proc/sys/kernel/random/boot_id', 'utf8')]);
    assertAuthorizerStatus(status);
    await assertSuccessorIssuerCommand(command, request);
    const unit = successorIssuerUnit(groups, role(request));
    const manager = parseSystemdProperties(await this.commands.systemctl(['--no-pager', 'show', unit, '--property=Id,MainPID,ActiveState,InvocationID']));
    if (manager.Id !== unit || manager.MainPID !== String(pid) || manager.ActiveState !== 'active') successorUnavailable();
    const reference = { version: 1 as const, pid, startTime: before, bootId: boot.trim(), unit,
      invocationId: manager.InvocationID, commandSha256: digest(command) };
    validateSuccessorIssuer(reference, role(request));
    if (before !== processStart(await readFile(root + '/stat', 'utf8'), pid)) successorUnavailable();

    return reference;
  }
}

export async function assertSuccessorIssuerCommand(command: string, request: Request): Promise<void> {
  const values = command.split('\0'), script = values[1], expected = requestArguments(request);
  const suffix = role(request) === 'successor-preparation' ? '/prepare-successor-service.js' : '/handoff-successor-service.js';
  if (values.length !== expected.length + 3 || values[0] !== '/opt/gaia/node/bin/node' || !isAbsolute(script)
    || !script.endsWith(suffix) || script.startsWith('/opt/gaia/workspace-machine-agent/') || await realpath(script) !== script) successorUnavailable();
  if (![...expected, ''].every((value, index) => values[index + 2] === value)) successorUnavailable();
}

export function successorIssuerUnit(groups: string, kind: 'successor-preparation' | 'successor-handoff'): string {
  const entries = groups.trim().split('\n').filter(line => line.startsWith('0::/'));
  if (entries.length !== 1) successorUnavailable();
  const unit = entries[0].split('/').at(-1) ?? '';
  const prefix = 'gaia-machine-' + kind + '-';
  if (!unit.startsWith(prefix) || !unit.endsWith('.service')) successorUnavailable();
  assertMachineReleaseId(unit.slice(prefix.length, -'.service'.length));

  return unit;
}

function role(request: Request): 'successor-preparation' | 'successor-handoff' {
  return 'predecessorId' in request ? 'successor-preparation' : 'successor-handoff';
}

function requestArguments(request: Request): string[] {
  if ('predecessorId' in request) {
    validateSuccessorPreparationRequest(request);
    return preparationArguments(request);
  }
  validateSuccessorHandoffRequest(request);
  return handoffArguments(request);
}
