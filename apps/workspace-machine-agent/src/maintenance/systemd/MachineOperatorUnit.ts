import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { OperatorConfigurationFiles } from '../../config/OperatorConfigurationFiles.js';
import { parseMachineAgentConfig } from '../../config/MachineAgentConfig.js';
import { digest } from '../../release/manifest/MachineReleaseInventory.js';
import { LinuxMachineServiceCommands, parseSystemdProperties } from './LinuxMachineService.js';
import { machineServiceInstance, verifyMachineServiceInstance } from './MachineServiceInstance.js';
import { parseMachineServiceInstallation } from '../MachineServiceInstallation.js';

const execute = promisify(execFile);
const OPERATORS = { maintenance: '../maintain-service.js', inspection: '../inspect-service.js', quarantine: '../quarantine-service.js',
  'successor-preparation': '../prepare-successor-service.js', 'successor-handoff': '../handoff-successor-service.js' } as const;
type Operator = keyof typeof OPERATORS;

/** Fixed binaries, role-derived entrypoint and private binds. The caller supplies validated references only. */
export async function runMachineOperatorUnit(role: Operator, installationId: string, args: readonly string[]): Promise<void> {
  assertOperatorEnvironment(role);
  await verifyMachineServiceInstance(installationId);
  const paths = machineServiceInstance(installationId), files = new OperatorConfigurationFiles(paths.input);
  const installation = parseMachineServiceInstallation(await files.serviceInstallation()), config = await files.configuration();
  if (installation.installationId !== installationId || digest(config) !== installation.configurationSha256) unavailable();
  const mountpoint = parseMachineAgentConfig(config).disk.mountpoint;
  if (!/^\/srv\/gaia-data(?:-[a-z0-9-]+)?$/.test(mountpoint)) unavailable();
  const operator = await realpath(fileURLToPath(new URL(OPERATORS[role], import.meta.url)));
  if (operator.startsWith('/opt/gaia/workspace-machine-agent/')) unavailable();
  const unit = 'gaia-machine-' + role + '-' + randomUUID() + '.service';
  // Inspection has no writable retained-data grant, even though it reads the same daemon-visible paths.
  const writable = operatorWritablePaths(role, mountpoint);
  await execute('/usr/bin/systemd-run', ['--no-ask-password', '--no-block', '--unit=' + unit,
    '--property=Type=exec', '--property=RemainAfterExit=yes', '--property=User=root', '--property=Group=root',
    '--property=UMask=0077', '--property=CapabilityBoundingSet=', '--property=AmbientCapabilities=',
    '--property=NoNewPrivileges=yes', '--property=ProtectSystem=strict', '--property=ProtectHome=yes',
    '--property=PrivateTmp=yes', '--property=ProtectKernelTunables=yes', '--property=ProtectKernelModules=yes',
    '--property=ProtectKernelLogs=yes', '--property=ProtectControlGroups=yes', '--property=RestrictNamespaces=yes',
    '--property=RestrictSUIDSGID=yes', '--property=RestrictAddressFamilies=AF_UNIX',
    '--property=RuntimeDirectory=gaia-workspace-machine-agent', '--property=RuntimeDirectoryMode=0700',
    '--property=RuntimeDirectoryPreserve=yes', '--property=ReadWritePaths=' + writable,
    '--property=ReadOnlyPaths=' + (role !== 'maintenance' ? mountpoint : ''),
    '--property=UnsetEnvironment=DOCKER_HOST DOCKER_TLS_VERIFY DOCKER_CERT_PATH DOCKER_CONTEXT DOCKER_PATH_PREFIX DOCKER_CLIENT_TIMEOUT',
    '--property=BindPaths=' + paths.input + ':/etc/gaia/workspace-machine-agent',
    '--property=BindReadOnlyPaths=' + paths.releases + ':/opt/gaia/workspace-machine-agent',
    '/opt/gaia/node/bin/node', operator, ...args], { timeout: 5_000, maxBuffer: 65_536,
    env: { PATH: '/usr/bin:/bin', LANG: 'C', SYSTEMD_COLORS: '0', SYSTEMD_PAGER: '' } });
  console.log(JSON.stringify({ kind: 'machine-' + role + '-operator-started', unit }));
  await observeOperator(role, unit);
}

function operatorWritablePaths(role: Operator, mountpoint: string): string {
  const data = role === 'maintenance' ? mountpoint + ' ' : '';
  // Creating the one derived mask requires its parent writable in this private namespace.
  // The fixed quarantine implementation accepts no path or unit arguments.
  const maskParent = role === 'quarantine' || role === 'successor-preparation' ? ' /etc/systemd/system' : '';
  const successorCatalog = role === 'successor-preparation' ? ' /var/lib/gaia-machine-installations' : '';
  return data + '/etc/gaia/workspace-machine-agent /run/gaia-workspace-machine-agent' + maskParent + successorCatalog;
}

function assertOperatorEnvironment(role: Operator): void {
  if (!Object.hasOwn(OPERATORS, role) || process.platform !== 'linux' || process.getuid?.() !== 0
    || Number(process.versions.node.split('.')[0]) !== 24) unavailable();
}

async function observeOperator(role: Operator, unit: string): Promise<void> {
  const commands = new LinuxMachineServiceCommands(), deadline = performance.now() + 300_000;
  do {
    const state = parseSystemdProperties(await commands.systemctl(['--no-pager', 'show', unit,
      '--property=ActiveState,SubState,MainPID,ExecMainStatus']));
    if (state.SubState === 'exited' && state.ExecMainStatus === '0' && state.MainPID === '0') {
      console.log(JSON.stringify({ kind: 'machine-' + role + '-operator-completed', unit }));
      return;
    }
    if (state.ActiveState === 'failed') {
      console.error(JSON.stringify({ kind: 'machine-' + role + '-operator-failed', unit }));
      process.exitCode = 78;
      return;
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  } while (performance.now() < deadline);
  // A timeout never kills/retries the owned operator or implies its terminal outcome.
  console.error(JSON.stringify({ kind: 'machine-' + role + '-operator-uncertain', unit }));
  process.exitCode = 78;
}

function unavailable(): never { throw new Error('Machine operator is unavailable'); }
