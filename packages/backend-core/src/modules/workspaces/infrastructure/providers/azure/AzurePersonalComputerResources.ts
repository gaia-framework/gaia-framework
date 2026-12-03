import type { AzureHostedComputersConfig } from '../../../../../config/AzureHostedComputersConfig.js';
import type { HostedComputerAllocation } from '../../../domain/models/HostedComputerAllocation.js';

export class AzurePersonalComputerResources {
  readonly name: string;
  readonly diskId: string;
  readonly osDiskId: string;
  readonly nicId: string;
  readonly vmId: string;

  constructor(private readonly policy: AzureHostedComputersConfig, private readonly allocation: HostedComputerAllocation) {
    this.name = 'gaia-' + allocation.assignmentId.replaceAll('-', '');
    const scope = '/subscriptions/' + policy.subscriptionId + '/resourceGroups/' + policy.resourceGroup + '/providers/';
    this.diskId = scope + 'Microsoft.Compute/disks/' + this.name + '-data';
    this.osDiskId = scope + 'Microsoft.Compute/disks/' + this.name + '-os';
    this.nicId = scope + 'Microsoft.Network/networkInterfaces/' + this.name + '-nic';
    this.vmId = scope + 'Microsoft.Compute/virtualMachines/' + this.name;
  }

  private get base() {
    return {
      location: this.policy.location,
      tags: { gaiaComputerId: this.allocation.computerId, gaiaAssignmentId: this.allocation.assignmentId },
    };
  }

  disk() {
    return {
      ...this.base,
      sku: { name: this.allocation.diskSku },
      properties: {
        creationData: { createOption: 'Empty' },
        diskSizeGB: this.allocation.diskGiB,
        networkAccessPolicy: 'DenyAll',
        publicNetworkAccess: 'Disabled',
        maxShares: 1,
      },
    };
  }

  nic() {
    return {
      ...this.base,
      properties: {
        networkSecurityGroup: { id: this.policy.securityGroupId },
        enableIPForwarding: false,
        ipConfigurations: [{
          name: 'private',
          properties: { primary: true, privateIPAllocationMethod: 'Dynamic', subnet: { id: this.policy.subnetId } },
        }],
      },
    };
  }

  vm() {
    // The generalized image contains the signed guest and its trusted GAIA endpoint. Custom data is public placement only.
    const placement = {
      assignmentId: this.allocation.assignmentId,
      computerId: this.allocation.computerId,
      dataDiskId: this.diskId,
      diskIdentity: this.allocation.diskIdentity,
      filesystemUuid: this.allocation.filesystemUuid,
      guestReleaseSha256: this.policy.guestReleaseSha256,
      guestAudience: this.policy.guestAudience,
    };

    return {
      ...this.base,
      identity: { type: 'SystemAssigned' },
      properties: {
        hardwareProfile: { vmSize: this.policy.vmSize },
        securityProfile: {
          securityType: 'TrustedLaunch',
          uefiSettings: { secureBootEnabled: true, vTpmEnabled: true },
        },
        osProfile: {
          computerName: this.name,
          adminUsername: 'gaiaoperator',
          customData: Buffer.from(JSON.stringify(placement)).toString('base64'),
          linuxConfiguration: {
            disablePasswordAuthentication: true,
            ssh: { publicKeys: [{ path: '/home/gaiaoperator/.ssh/authorized_keys', keyData: this.policy.operatorPublicKey }] },
          },
        },
        storageProfile: {
          imageReference: { id: this.policy.imageVersionId },
          osDisk: {
            name: this.name + '-os',
            createOption: 'FromImage',
            deleteOption: 'Delete',
            managedDisk: { storageAccountType: 'StandardSSD_LRS' },
          },
          dataDisks: [{
            name: this.name + '-data',
            lun: 0,
            createOption: 'Attach',
            caching: 'None',
            deleteOption: 'Detach',
            managedDisk: { id: this.diskId },
          }],
        },
        networkProfile: { networkInterfaces: [{ id: this.nicId, properties: { primary: true, deleteOption: 'Delete' } }] },
      },
    };
  }
}
