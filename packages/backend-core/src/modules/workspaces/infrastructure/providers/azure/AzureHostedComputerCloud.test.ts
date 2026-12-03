import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { ConfigService } from '@gaia-framework/config';
import sinon from 'sinon';
import { createWorkspaceExecutionProfiles } from '../WorkspaceExecutionProfileConfig.js';
import { AzureHostedComputersSchema, hostedSizePolicies } from '../../../../../config/AzureHostedComputersConfig.js';
import { firstExceededLimit, type HostedComputerAllocation } from '../../../domain/models/HostedComputerAllocation.js';
import { HostedComputerOwnershipError, HostedComputerPlacementRejected } from '../../../domain/ports/providers/computers/HostedComputerCloud.js';
import { AzureHostedComputerCloud } from './AzureHostedComputerCloud.js';
import { AzurePersonalComputerResources } from './AzurePersonalComputerResources.js';

const subscriptionId = '00000000-0000-4000-8000-000000000001', scope = '/subscriptions/' + subscriptionId + '/resourceGroups/qa/providers/';
const policy = AzureHostedComputersSchema.parse({
  profileId: 'personal', subscriptionId, resourceGroup: 'qa', location: 'eastus2', vmSize: 'Standard_D2s_v5',
  subnetId: scope + 'Microsoft.Network/virtualNetworks/execution/subnets/private', securityGroupId: scope + 'Microsoft.Network/networkSecurityGroups/exec',
  imageVersionId: scope + 'Microsoft.Compute/galleries/g/images/personal/versions/1.0.0', guestReleaseSha256: 'a'.repeat(64),
  operatorPublicKey: 'ssh-ed25519 AAAA', dataDiskGiB: 64, tenantId: subscriptionId, allocatorClientId: subscriptionId,
  allocatorCredential: { kind: 'managed-identity' }, guestAudience: 'api://' + subscriptionId, limits: { maxComputers: 2, maxActiveVms: 2, maxRetainedGiB: 128 }
});

function original(): HostedComputerAllocation {
  return {
    assignmentId: randomUUID(), computerId: randomUUID(), userId: 'owner', profileRevision: 'a'.repeat(64), diskGiB: 64, diskSku: 'StandardSSD_LRS',
    state: 'preparing', revision: 0, filesystemUuid: randomUUID()
  };
}

describe('Azure hosted Computer ownership reconciliation', () => {
  it('releases unused ARM response bodies before retrying allocation', async () => {
    const missing = new Response('resource not found', { status: 404 });
    const unavailable = new Response('service unavailable', { status: 503 });
    const throttled = new Response('retry later', { status: 429 });
    const request = sinon.stub();
    request.onFirstCall().resolves(missing);
    request.onSecondCall().resolves(unavailable);
    request.onThirdCall().resolves(throttled);
    const cloud = new AzureHostedComputerCloud(policy, { request });
    const allocation = original();

    await assert.rejects(cloud.reconcile(allocation), /creation refused: 503/);
    assert.equal(missing.bodyUsed, true);
    assert.equal(unavailable.bodyUsed, true);

    await assert.rejects(cloud.reconcile(allocation), /observation failed: 429/);
    assert.equal(throttled.bodyUsed, true);
  });

  it('pins each named size to its approved Azure SKU and signed gallery', () => {
    const build = { profileId: 'build', displayName: 'Build', costEstimate: 'Test estimate', vmSize: 'Standard_D4s_v5' };
    const config = AzureHostedComputersSchema.parse({ ...policy, displayName: 'Standard', costEstimate: 'Test estimate', additionalSizes: [build] });
    const [standardVm, buildVm] = hostedSizePolicies(config).map(size => new AzurePersonalComputerResources(size, original()).vm());
    assert.equal(standardVm.properties.hardwareProfile.vmSize, policy.vmSize);
    assert.equal(buildVm.properties.hardwareProfile.vmSize, build.vmSize);
    assert.deepEqual(buildVm.properties.storageProfile.imageReference, standardVm.properties.storageProfile.imageReference);
    const imageVersionId = policy.imageVersionId.replace('/versions/1.0.0', '/versions/2.0.0');
    const separateImage = AzureHostedComputersSchema.parse({ ...config, additionalSizes: [{ ...build, imageVersionId }] });
    assert.equal(hostedSizePolicies(separateImage)[1].imageVersionId, imageVersionId);
    assert(!AzureHostedComputersSchema.safeParse({ ...config, additionalSizes: [{ ...build, imageVersionId: imageVersionId.replace(subscriptionId, randomUUID()) }] }).success);
    assert(!AzureHostedComputersSchema.safeParse({ ...config, additionalSizes: [{ ...build, profileId: policy.profileId }] }).success);
  });
  it('resolves storage per named offer and preserves existing Standard SSD placement revisions', () => {
    const config = sinon.createStubInstance(ConfigService);
    const machine = {
      architecture: 'linux/amd64', supervisorImage: 'sha256:' + 'a'.repeat(64), workloadImage: 'sha256:' + 'b'.repeat(64),
      cpuMillis: 1000, memoryBytes: 536870912
    };
    config.getOptionalString.withArgs('workspace-execution.defaultProfile').returns('current');
    config.getOptional.withArgs('workspace-execution.profiles').returns({
      current: { provider: 'docker' },
      personal: { provider: 'docker', machine }, build: { provider: 'docker', machine }
    });
    const build = { profileId: 'build', displayName: 'Build', vmSize: 'Standard_D4s_v5', costEstimate: 'Build estimate' };
    const select = (main: object, override: object = {}, id = 'personal') => {
      config.getOptional.withArgs('workspace-execution.hostedAzure').returns({
        ...policy, dataDiskSku: undefined,
        costEstimate: 'Standard estimate', ...main, additionalSizes: [{ ...build, ...override }]
      });
      return createWorkspaceExecutionProfiles(config).resolveAdmission(id);
    };
    const originalRevision = '017f3fde9463090270bc5de43ce4329e3698747ed45fc03ba6ba55c11609e4b7';
    assert.equal(select({}).revision, originalRevision);
    assert.equal(select({ dataDiskSku: 'StandardSSD_LRS' }).revision, originalRevision);
    assert.notEqual(select({ dataDiskSku: 'Premium_LRS' }).revision, originalRevision);
    assert.notEqual(select({ dataDiskGiB: 32 }).revision, originalRevision);
    assert.deepEqual(select({ dataDiskSku: 'Premium_LRS' }, { dataDiskGiB: 128 }, 'build').personalOffer?.resources?.dataDisk,
      { sizeGiB: 128, sku: 'Premium_LRS' });
    assert.deepEqual(select({ dataDiskSku: 'Premium_LRS' }, { dataDiskSku: 'StandardSSD_LRS' }, 'build').personalOffer?.resources?.dataDisk,
      { sizeGiB: 64, sku: 'StandardSSD_LRS' });
    for (const invalid of [{ dataDiskSku: 'PremiumV2_LRS' }, { dataDiskGiB: 15 }, { dataDiskGiB: 129 }]) {
      assert.throws(() => select(invalid));
      assert.throws(() => select({}, invalid));
    }
  });
  it('uses the recorded disk SKU for creation and verifies size and SKU before adoption or wake', async () => {
    const a: HostedComputerAllocation = { ...original(), diskGiB: 128, diskSku: 'Premium_LRS' };
    const r = new AzurePersonalComputerResources(policy, a), expected = r.disk();
    assert.equal(expected.sku.name, 'Premium_LRS');
    assert.equal(expected.properties.diskSizeGB, 128);
    assert.equal(r.vm().properties.storageProfile.osDisk.managedDisk.storageAccountType, 'StandardSSD_LRS');
    const diskIdentity = randomUUID();
    for (const [size, sku] of [[128, 'StandardSSD_LRS'], [64, 'Premium_LRS'], [128, undefined], [128, 'Premium_LRS']] as const) {
      const cloud = new AzureHostedComputerCloud(policy, {
        request: async (method, id) => {
          assert.equal(method, 'GET');
          assert.equal(id, r.diskId);
          return Response.json({
            ...expected, id, sku: { name: sku }, properties: {
              ...expected.properties,
              provisioningState: 'Succeeded', diskState: 'Unattached', uniqueId: diskIdentity, diskSizeGB: size
            }
          });
        }
      });
      if (size === 128 && sku === 'Premium_LRS') assert.deepEqual(await cloud.reconcile(a), { phase: 'disk', diskIdentity });
      else {
        await assert.rejects(cloud.reconcile(a), HostedComputerOwnershipError);
        await assert.rejects(cloud.reconcile({ ...a, diskIdentity }), HostedComputerOwnershipError);
      }
    }
  });
  it('recovers a lost create response by inspecting the deterministic disk without issuing a second write', async () => {
    const allocation = original(), resources = new AzurePersonalComputerResources(policy, allocation), diskIdentity = randomUUID();
    const observed = { ...resources.disk(), id: resources.diskId, properties: { ...resources.disk().properties, diskState: 'Unattached', uniqueId: diskIdentity, provisioningState: 'Succeeded' } };
    let exists = false, mutations = 0;
    const provider = new AzureHostedComputerCloud(policy, {
      request: async (method, id) => {
        assert.equal(id, resources.diskId);
        if (method === 'GET') return exists ? Response.json(observed) : new Response(null, { status: 404 });
        assert.equal(method, 'PUT');
        ++mutations;
        exists = true;
        throw new Error('response lost');
      }
    });
    await assert.rejects(provider.reconcile(allocation), /response lost/);
    assert.deepEqual(await provider.reconcile(allocation), { phase: 'disk', diskIdentity });
    assert.equal(mutations, 1);
    await assert.rejects(provider.reconcile({ ...allocation, diskIdentity: randomUUID() }), HostedComputerOwnershipError);
  });

  it('distinguishes rejected SKU and disk placement from retryable ARM failures', async () => {
    const reject = (status: number, code: string, target?: string) => {
      const requests: string[] = [];
      const cloud = new AzureHostedComputerCloud(policy, {
        request: async method => {
          requests.push(method);
          if (method === 'GET') return new Response(null, { status: 404 });
          assert.deepEqual(requests, ['GET', 'PUT']);
          return Response.json({ error: { code, target } }, { status });
        }
      });
      return cloud.reconcile(original());
    };
    await assert.rejects(reject(409, 'SkuNotAvailable'), HostedComputerPlacementRejected);
    await assert.rejects(reject(400, 'InvalidParameter', 'storageProfile.dataDisks[0].managedDisk.storageAccountType'), HostedComputerPlacementRejected);
    await assert.rejects(reject(400, 'InvalidParameter', 'hardwareProfile.vmSize'), HostedComputerPlacementRejected);
    assert.deepEqual(await reject(409, 'AnotherOperationInProgress'), { phase: 'waiting' });
    assert.deepEqual(await reject(412, 'PreconditionFailed'), { phase: 'waiting' });
    for (const [status, code] of [[400, 'UnknownError'], [403, 'AuthorizationFailed'], [429, 'TooManyRequests'], [503, 'SkuNotAvailable']] as const) {
      await assert.rejects(reject(status, code), err => err instanceof Error && !(err instanceof HostedComputerPlacementRejected));
    }
  });

  it('never creates a missing retained disk or deallocates a VM with a foreign disk writer', async () => {
    const a = { ...original(), diskIdentity: randomUUID(), state: 'deallocating' as const }, r = new AzurePersonalComputerResources(policy, a);
    const base = r.disk();
    const foreign = { ...base, id: r.diskId, managedBy: r.vmId + '-other', properties: { ...base.properties, diskState: 'Attached', uniqueId: a.diskIdentity, provisioningState: 'Succeeded' } };
    for (const reply of [new Response(null, { status: 404 }), Response.json(foreign)]) {
      const cloud = new AzureHostedComputerCloud(policy, {
        request: async (method, id) => {
          assert.equal(method, 'GET');
          assert.equal(id, r.diskId);
          return reply;
        }
      });
      await assert.rejects(cloud.reconcile(a), HostedComputerOwnershipError);
    }
  });
  it('refuses a DATA disk with changed export policy before touching the VM', async () => {
    const a = original(), r = new AzurePersonalComputerResources(policy, a), expected = r.disk();
    for (const change of [{ networkAccessPolicy: 'AllowAll' }, { publicNetworkAccess: 'Enabled' },
    { diskAccessId: '/subscriptions/foreign/diskAccess' }, { maxShares: 2 }]) {
      const observed = {
        ...expected, id: r.diskId, properties: {
          ...expected.properties, diskState: 'Unattached', uniqueId: randomUUID(),
          provisioningState: 'Succeeded', ...change
        }
      };
      const cloud = new AzureHostedComputerCloud(policy, {
        request: async (method, target) => {
          assert.equal(method, 'GET');
          assert.equal(target, r.diskId);
          return Response.json(observed);
        }
      });
      await assert.rejects(cloud.reconcile(a), HostedComputerOwnershipError);
    }
  });

  it('blocks unknown or active DATA transfers and inconsistent writer state before acting on the VM', async () => {
    const a = original(), r = new AzurePersonalComputerResources(policy, a), volume = r.disk();
    const inspect = (diskState?: string, managedBy?: string) => new AzureHostedComputerCloud(policy, {
      request: async (method, target) => {
        assert.equal(method, 'GET');
        assert.equal(target, r.diskId);
        return Response.json({
          ...volume, id: target, managedBy, properties: {
            ...volume.properties,
            provisioningState: 'Succeeded', uniqueId: a.assignmentId, diskState
          }
        });
      },
    }).reconcile(a);
    for (const state of [undefined, 'ActiveSAS', 'ActiveSASFrozen', 'Frozen', 'ReadyToUpload', 'ActiveUpload', 'unknown']) {
      await assert.rejects(inspect(state), HostedComputerOwnershipError);
    }
    await assert.rejects(inspect('Reserved'), HostedComputerOwnershipError);
    await assert.rejects(inspect('Unattached', r.vmId), HostedComputerOwnershipError);
    assert.equal((await inspect('Reserved', r.vmId)).phase, 'disk');
  });

  it('requires a dedicated private NIC without external traffic mappings', async () => {
    const a = { ...original(), diskIdentity: randomUUID() }, r = new AzurePersonalComputerResources(policy, a);
    const disk = r.disk(), nic = r.nic(), ip = nic.properties.ipConfigurations[0]!;
    const observe = async (change: Record<string, unknown>) => {
      const cloud = new AzureHostedComputerCloud(policy, {
        request: async (method, target) => {
          assert.equal(method, 'GET');
          if (target === r.diskId) return Response.json({
            ...disk, id: target, properties: {
              ...disk.properties, diskState: 'Unattached', uniqueId: a.diskIdentity, provisioningState: 'Succeeded'
            }
          });
          assert.equal(target, r.nicId);
          return Response.json({
            ...nic, id: target, properties: {
              ...nic.properties, resourceGuid: a.assignmentId,
              provisioningState: 'Succeeded', ipConfigurations: [{ ...ip, properties: { ...ip.properties, ...change } }]
            }
          });
        }
      });
      return cloud.reconcile(a);
    };
    for (const key of ['loadBalancerInboundNatRules', 'loadBalancerBackendAddressPools', 'applicationGatewayBackendAddressPools']) {
      await assert.rejects(observe({ [key]: [{ id: '/unapproved' }] }), HostedComputerOwnershipError);
      assert.equal((await observe({ [key]: [] })).phase, 'nic');
    }
    await assert.rejects(observe({ publicIPAddress: { id: '/unapproved' } }), HostedComputerOwnershipError);
  });

  it('verifies the attached gallery boot disk and observes export restrictions before admitting the guest', async () => {
    const a = { ...original(), diskIdentity: randomUUID(), nicIdentity: randomUUID(), vmIdentity: randomUUID(), principalId: randomUUID() };
    const r = new AzurePersonalComputerResources(policy, a), machine = r.vm(), storage = machine.properties.storageProfile;
    const fromImage = { createOption: 'FromImage', galleryImageReference: { id: policy.imageVersionId } };
    function reconcile(change: { writer?: string; source?: string; attachedDisk?: string; publicAccess?: string; diskState?: string }) {
      const requests: string[] = [];
      const cloud = new AzureHostedComputerCloud(policy, {
        request: async (method, target, _version, body) => {
          requests.push(method + ' ' + target);
          const observed = (base: ReturnType<typeof r.disk> | ReturnType<typeof r.nic> | ReturnType<typeof r.vm>, properties: object, other = {}) =>
            Response.json({ ...base, id: target, properties: { ...base.properties, ...properties, provisioningState: 'Succeeded' }, ...other });
          if (target === r.diskId) return observed(r.disk(), { diskState: 'Attached', uniqueId: a.diskIdentity }, { managedBy: r.vmId });
          if (target === r.nicId) return observed(r.nic(), { resourceGuid: a.nicIdentity });
          if (target === r.vmId) return observed(machine, {
            vmId: a.vmIdentity, storageProfile: {
              ...storage,
              osDisk: { ...storage.osDisk, osType: 'Linux', managedDisk: { id: change.attachedDisk ?? r.osDiskId } }
            }
          },
            { identity: { type: 'SystemAssigned', principalId: a.principalId, tenantId: policy.tenantId } });
          if (target === r.osDiskId && method === 'GET') return Response.json({
            id: target, location: policy.location,
            managedBy: change.writer ?? r.vmId, properties: {
              provisioningState: 'Succeeded', diskState: change.diskState ?? 'Attached', osType: 'Linux',
              creationData: change.source ? { ...fromImage, imageReference: { id: change.source } } : fromImage,
              networkAccessPolicy: 'DenyAll', publicNetworkAccess: change.publicAccess ?? 'Disabled'
            }
          });
          if (method === 'PATCH') {
            assert.equal(target, r.osDiskId);
            assert.deepEqual(body, { properties: { networkAccessPolicy: 'DenyAll', publicNetworkAccess: 'Disabled' } });
            return new Response(null, { status: 202 });
          }
          assert.equal(target, r.vmId + '/instanceView');
          return Response.json({ statuses: [{ code: 'PowerState/running' }] });
        }
      });
      return { requests, result: cloud.reconcile(a) };
    }
    const pending = reconcile({ publicAccess: 'Enabled' });
    assert.equal((await pending.result).phase, 'waiting');
    assert.equal(pending.requests.at(-1), 'PATCH ' + r.osDiskId);
    assert.equal((await reconcile({}).result).phase, 'guest');
    for (const change of [{ writer: '/other-vm' }, { source: '/other-image' }, { attachedDisk: '/other-disk' }, { diskState: 'ActiveSAS' }]) {
      const invalid = reconcile(change);
      await assert.rejects(invalid.result, HostedComputerOwnershipError);
      assert(invalid.requests.every(request => request.startsWith('GET ') && !request.endsWith('/instanceView')));
    }
  });

  it('enforces each finite quota independently when other limits are unlimited', () => {
    const unlimited = { maxComputers: 'unlimited', maxActiveVms: 'unlimited', maxRetainedGiB: 'unlimited' } as const;
    const usage = { provisioned: 20000, active: 10000, retainedGiB: 10240001 };
    const parse = (limits: Partial<typeof policy.limits>) => AzureHostedComputersSchema.parse({ ...policy, limits }).limits;

    assert.equal(firstExceededLimit(usage, parse(unlimited), 32), undefined);
    assert.equal(firstExceededLimit(usage, parse({ ...unlimited, maxComputers: 2 }), 32), 'provisioned_computers');
    assert.equal(firstExceededLimit(usage, parse({ ...unlimited, maxActiveVms: 1 })), 'active_vms');
    assert.equal(firstExceededLimit(usage, parse({ ...unlimited, maxRetainedGiB: 128 }), 32), 'retained_storage');
    assert.equal(firstExceededLimit(usage, parse({ ...unlimited, maxComputers: 2, maxRetainedGiB: 128 })), undefined);

    for (const maxComputers of [undefined, null, 0, -1, 'unlimted']) {
      assert.equal(AzureHostedComputersSchema.safeParse({ ...policy, limits: { ...unlimited, maxComputers } }).success, false);
    }
  });

  it('rejects public endpoints, unversioned images and cross-subscription placements in operator config', () => {
    for (const change of [{ subnetId: 'https://example.com' }, { imageVersionId: policy.imageVersionId.replace('1.0.0', 'latest') },
    { securityGroupId: policy.securityGroupId.replace(subscriptionId, randomUUID()) }, { limits: { ...policy.limits, maxRetainedGiB: 16 } }]) {
      assert.equal(AzureHostedComputersSchema.safeParse({ ...policy, ...change }).success, false);
    }
  });
});
