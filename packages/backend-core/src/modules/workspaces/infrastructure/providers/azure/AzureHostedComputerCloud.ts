import { z } from 'zod';
import type { AzureHostedComputersConfig } from '../../../../../config/AzureHostedComputersConfig.js';
import type { HostedComputerAllocation } from '../../../domain/models/HostedComputerAllocation.js';
import { HostedComputerOwnershipError, HostedComputerPlacementRejected, type HostedCloudObservation, type HostedComputerCloud } from '../../../domain/ports/providers/computers/HostedComputerCloud.js';
import { AzurePersonalComputerResources } from './AzurePersonalComputerResources.js';
import type { HostedArmRequest } from './HostedAzureResourceManager.js';

const diskVersion = '2024-03-02', nicVersion = '2024-05-01', vmVersion = '2024-07-01';
const id = z.object({ id: z.string() });
const resource = id.extend({ location: z.string(), tags: z.record(z.string(), z.string()), properties: z.object({ provisioningState: z.string() }).loose() }).loose();
const disk = z.object({
  diskState: z.enum(['Unattached', 'Attached', 'Reserved']),
  uniqueId: z.string().check(z.uuid()), diskSizeGB: z.number(), maxShares: z.literal(1).optional(),
  creationData: z.object({ createOption: z.literal('Empty') }),
  networkAccessPolicy: z.literal('DenyAll'), publicNetworkAccess: z.literal('Disabled'), diskAccessId: z.null().optional(),
});
const nic = z.object({ resourceGuid: z.string().check(z.uuid()), networkSecurityGroup: id, enableIPForwarding: z.boolean(),
  ipConfigurations: z.array(z.object({ properties: z.object({ subnet: id, publicIPAddress: z.null().optional(),
    loadBalancerInboundNatRules: z.array(id).length(0).optional(), loadBalancerBackendAddressPools: z.array(id).length(0).optional(),
    applicationGatewayBackendAddressPools: z.array(id).length(0).optional() }) })).length(1) });
const vm = z.object({ vmId: z.string().check(z.uuid()), hardwareProfile: z.object({ vmSize: z.string() }), networkProfile: z.object({ networkInterfaces: z.array(id).length(1) }),
  securityProfile: z.object({ securityType: z.string(), uefiSettings: z.object({ secureBootEnabled: z.boolean(), vTpmEnabled: z.boolean() }) }),
  osProfile: z.object({ linuxConfiguration: z.object({ disablePasswordAuthentication: z.literal(true) }) }),
  storageProfile: z.object({ imageReference: id, osDisk: z.object({ managedDisk: id, osType: z.literal('Linux'),
    createOption: z.literal('FromImage'), deleteOption: z.literal('Delete') }), dataDisks: z.array(z.object({ lun: z.number(), managedDisk: id, deleteOption: z.string() })).length(1) }) });
const bootDisk = z.object({ id: z.string(), location: z.string(), managedBy: z.string(), properties: z.object({
  provisioningState: z.string(), diskState: z.enum(['Attached', 'Reserved']), osType: z.literal('Linux'),
  creationData: z.object({ createOption: z.literal('FromImage'), galleryImageReference: id.optional(), imageReference: id.optional() }),
  networkAccessPolicy: z.enum(['AllowAll', 'DenyAll', 'AllowPrivate']), publicNetworkAccess: z.enum(['Enabled', 'Disabled']),
  diskAccessId: z.null().optional(), maxShares: z.literal(1).optional(),
}) });
const identity = z.object({ type: z.literal('SystemAssigned'), principalId: z.string().check(z.uuid()), tenantId: z.string().check(z.uuid()) });
const same = (left: string, right: string) => left.toLowerCase() === right.toLowerCase();
function requireOwned(condition: boolean) {
  if (!condition) throw new HostedComputerOwnershipError('Azure resource differs from the recorded personal Computer');
}

const armError = z.object({ error: z.object({ code: z.string(), target: z.string().optional() }) });

async function readObservation(response: Response, name: string): Promise<unknown> {
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error('Azure ' + name + ' observation failed: ' + response.status);
  }

  return response.json();
}

/** A rejected placement needs operator recovery. Conflicts with concurrent creates are reconciled by GET. */
async function verifyPlacementResponse(response: Response): Promise<void> {
  if (response.status !== 400 && response.status !== 409 && response.status !== 422) return;
  const parsed = armError.safeParse(await response.json().catch(() => undefined));
  if (!parsed.success) return;
  const { code, target } = parsed.data.error;
  if (code === 'SkuNotAvailable' || (code === 'InvalidParameter' && target
    && /(?:^|[./])(?:vmSize|storageAccountType|diskSizeGB|sku(?:\.name)?)$/i.test(target))) {
    throw new HostedComputerPlacementRejected('Azure rejected the configured VM or disk placement');
  }
}

function powerAction(state: HostedComputerAllocation['state'], power: string | undefined) {
  if (state === 'deallocating') {
    if (power === 'PowerState/running' || power === 'PowerState/stopped') return 'deallocate';
  } else if (power === 'PowerState/deallocated' || power === 'PowerState/stopped') return 'start';
  return undefined;
}

export class AzureHostedComputerCloud implements HostedComputerCloud {
  constructor(private readonly policy: AzureHostedComputersConfig, private readonly arm: HostedArmRequest) {}

  async reconcile(a: HostedComputerAllocation): Promise<HostedCloudObservation> {
    try {
      return await this.observeAssignment(a);
    } catch (error) {
      if (error instanceof z.ZodError) throw new HostedComputerOwnershipError('Azure placement fields could not be verified');
      throw error;
    }
  }

  private async observeAssignment(a: HostedComputerAllocation): Promise<HostedCloudObservation> {
    if (a.state !== 'preparing' && a.state !== 'deallocating') throw new Error('Hosted Computer has no pending power transition');
    const r = new AzurePersonalComputerResources(this.policy, a);
    const d = await this.observe(a, r.diskId, diskVersion, !a.diskIdentity, () => r.disk());
    if (!d) return { phase: 'waiting' };
    const volume = disk.parse(d.properties);
    requireOwned(volume.diskSizeGB === a.diskGiB && z.object({ name: z.string() }).parse(d.sku).name === a.diskSku);
    requireOwned(volume.diskState === 'Unattached' ? d.managedBy == null : typeof d.managedBy === 'string' && same(d.managedBy, r.vmId));
    if (!a.diskIdentity) return { phase: 'disk', diskIdentity: volume.uniqueId };
    requireOwned(same(a.diskIdentity, volume.uniqueId));
    const n = await this.observe(a, r.nicId, nicVersion, !a.nicIdentity, () => r.nic());
    if (!n) return { phase: 'waiting' };
    const network = nic.parse(n.properties), ip = network.ipConfigurations[0]!.properties;
    requireOwned(same(network.networkSecurityGroup.id, this.policy.securityGroupId) && same(ip.subnet.id, this.policy.subnetId) && !network.enableIPForwarding);
    if (!a.nicIdentity) return { phase: 'nic', nicIdentity: network.resourceGuid };
    requireOwned(same(a.nicIdentity, network.resourceGuid));
    const v = await this.observe(a, r.vmId, vmVersion, !a.vmIdentity, () => r.vm());
    if (!v) return { phase: 'waiting' };
    const guest = vm.parse(v.properties), mi = identity.parse(v.identity);
    this.verifyVmAssignment(a, r, guest, mi, d.managedBy);
    if (!await this.verifyBootDisk(r.osDiskId, r.vmId)) return { phase: 'waiting' };

    return this.power(a, r.vmId, guest.vmId, mi.principalId);
  }

  private verifyVmAssignment(a: HostedComputerAllocation, r: AzurePersonalComputerResources, guest: z.infer<typeof vm>,
    mi: z.infer<typeof identity>, dataDiskManagedBy: unknown): void {
    const data = guest.storageProfile.dataDisks[0]!;
    requireOwned(same(mi.tenantId, this.policy.tenantId) && same(guest.storageProfile.imageReference.id, this.policy.imageVersionId)
      && same(guest.hardwareProfile.vmSize, this.policy.vmSize) && same(guest.networkProfile.networkInterfaces[0]!.id, r.nicId)
      && data.lun === 0 && same(data.managedDisk.id, r.diskId) && data.deleteOption === 'Detach'
      && guest.securityProfile.securityType === 'TrustedLaunch' && guest.securityProfile.uefiSettings.secureBootEnabled && guest.securityProfile.uefiSettings.vTpmEnabled);
    requireOwned(typeof dataDiskManagedBy === 'string' && same(dataDiskManagedBy, r.vmId));
    if (a.vmIdentity) requireOwned(same(a.vmIdentity, guest.vmId) && !!a.principalId && same(a.principalId, mi.principalId));
    requireOwned(same(guest.storageProfile.osDisk.managedDisk.id, r.osDiskId));
  }

  private async verifyBootDisk(diskId: string, vmId: string): Promise<boolean> {
    const response = await this.arm.request('GET', diskId, diskVersion);
    const observed = bootDisk.parse(await readObservation(response, 'boot disk'));
    requireOwned(same(observed.id, diskId) && same(observed.location, this.policy.location) && same(observed.managedBy, vmId));
    const p = observed.properties, sources = [p.creationData.galleryImageReference, p.creationData.imageReference].filter(source => source !== undefined);
    requireOwned(sources.length > 0 && sources.every(source => same(source.id, this.policy.imageVersionId)));
    requireOwned(!['Failed', 'Canceled', 'Deleting'].includes(p.provisioningState));
    if (p.provisioningState !== 'Succeeded') return false;
    if (p.networkAccessPolicy === 'DenyAll' && p.publicNetworkAccess === 'Disabled') return true;
    // Compute creates the boot disk. Tighten only its export policy, then re-read before proceeding.
    const updated = await this.arm.request('PATCH', diskId, diskVersion, { properties: { networkAccessPolicy: 'DenyAll', publicNetworkAccess: 'Disabled' } });
    await updated.body?.cancel();
    if (!updated.ok && updated.status !== 409 && updated.status !== 412) throw new Error('Azure boot disk export policy update refused: ' + updated.status);

    return false;
  }

  private async observe(a: HostedComputerAllocation, expected: string, version: string, allowCreate: boolean, body: () => object) {
    const response = await this.arm.request('GET', expected, version);
    if (response.status === 404) {
      await response.body?.cancel();
      requireOwned(allowCreate && a.state === 'preparing');
      const created = await this.arm.request('PUT', expected, version, body());
      await verifyPlacementResponse(created);
      if (!created.bodyUsed) await created.body?.cancel();
      if (!created.ok && created.status !== 409 && created.status !== 412) throw new Error('Azure resource creation refused: ' + created.status);
      return undefined;
    }

    const observed = resource.parse(await readObservation(response, 'resource'));
    requireOwned(same(observed.id, expected) && same(observed.location, this.policy.location)
      && observed.tags.gaiaAssignmentId === a.assignmentId && observed.tags.gaiaComputerId === a.computerId);
    if (['Failed', 'Canceled', 'Deleting'].includes(observed.properties.provisioningState)) throw new HostedComputerOwnershipError('Azure resource needs operator reconciliation');
    return observed.properties.provisioningState === 'Succeeded' ? observed : undefined;
  }

  private async power(a: HostedComputerAllocation, expected: string, vmIdentity: string, principalId: string): Promise<HostedCloudObservation> {
    const response = await this.arm.request('GET', expected + '/instanceView', vmVersion);
    const view = z.object({ statuses: z.array(z.object({ code: z.string() })) }).parse(await readObservation(response, 'power'));
    const power = view.statuses.find(item => item.code.startsWith('PowerState/'))?.code;
    if (a.state === 'deallocating' && power === 'PowerState/deallocated') return { phase: 'deallocated' };
    if (a.state === 'preparing' && power === 'PowerState/running') return { phase: 'guest', vmIdentity, principalId };
    const action = powerAction(a.state, power);
    if (action) {
      const result = await this.arm.request('POST', expected + '/' + action, vmVersion);
      if (action === 'start') await verifyPlacementResponse(result);
      if (!result.bodyUsed) await result.body?.cancel();
      if (!result.ok && result.status !== 409) throw new Error('Azure power operation failed: ' + result.status);
    }

    return { phase: 'waiting' };
  }
}
