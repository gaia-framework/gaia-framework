targetScope = 'resourceGroup'

@description('UUID of the stopped GAIA Computer created by its owner.')
@minLength(36)
@maxLength(36)
param computerId string

@description('Private execution subnet with an approved route to GAIA and explicit outbound connectivity.')
param subnetResourceId string

@description('Single IPv4 address of the operator on the private management network.')
param operatorAddress string

@description('Public SSH key of the operator responsible for installing the signed agent.')
param operatorPublicKey string

@description('Linux administrative account for operator SSH access.')
param operatorUsername string

@description('Exact Canonical Ubuntu 24.04 LTS Gen2 marketplace image version for this region.')
param ubuntuVersion string

param location string = resourceGroup().location
param vmSize string = 'Standard_D2s_v5'
@minValue(16)
@maxValue(1024)
param dataDiskGiB int = 64

@description('Enable Azure host cache and temporary disk encryption on supported VM sizes and subscriptions.')
param encryptionAtHost bool = false

@description('Optional resource ID of an existing Disk Encryption Set for both the OS and DATA disks. Omit to use platform-managed keys.')
@minLength(1)
param diskEncryptionSetId string?

var prefix = 'gaia-${uniqueString(resourceGroup().id, computerId)}'
var tags = { gaiaComputerId: computerId }

resource firewall 'Microsoft.Network/networkSecurityGroups@2024-05-01' = {
  name: '${prefix}-nsg'
  location: location
  tags: tags
  properties: {
    securityRules: [
      {
        name: 'OperatorSSH'
        properties: {
          priority: 100
          direction: 'Inbound'
          access: 'Allow'
          protocol: 'Tcp'
          sourceAddressPrefix: '${operatorAddress}/32'
          sourcePortRange: '*'
          destinationAddressPrefix: '*'
          destinationPortRange: '22'
        }
      }
      {
        name: 'DenyOtherInbound'
        properties: {
          priority: 200
          direction: 'Inbound'
          access: 'Deny'
          protocol: '*'
          sourceAddressPrefix: '*'
          sourcePortRange: '*'
          destinationAddressPrefix: '*'
          destinationPortRange: '*'
        }
      }
    ]
  }
}

resource nic 'Microsoft.Network/networkInterfaces@2024-05-01' = {
  name: '${prefix}-nic'
  location: location
  tags: tags
  properties: {
    networkSecurityGroup: { id: firewall.id }
    ipConfigurations: [
      {
        name: 'private'
        properties: {
          privateIPAllocationMethod: 'Dynamic'
          subnet: { id: subnetResourceId }
        }
      }
    ]
  }
}

resource data 'Microsoft.Compute/disks@2024-03-02' = {
  name: '${prefix}-data'
  location: location
  tags: tags
  sku: { name: 'StandardSSD_LRS' }
  properties: {
    creationData: { createOption: 'Empty' }
    diskSizeGB: dataDiskGiB
    encryption: diskEncryptionSetId == null ? {
      type: 'EncryptionAtRestWithPlatformKey'
    } : {
      type: 'EncryptionAtRestWithCustomerKey'
      diskEncryptionSetId: diskEncryptionSetId
    }
    publicNetworkAccess: 'Disabled'
    networkAccessPolicy: 'DenyAll'
  }
}

resource vm 'Microsoft.Compute/virtualMachines@2024-07-01' = {
  name: prefix
  location: location
  tags: tags
  properties: {
    hardwareProfile: { vmSize: vmSize }
    securityProfile: {
      encryptionAtHost: encryptionAtHost
      securityType: 'TrustedLaunch'
      uefiSettings: { secureBootEnabled: true, vTpmEnabled: true }
    }
    osProfile: {
      computerName: prefix
      adminUsername: operatorUsername
      linuxConfiguration: {
        disablePasswordAuthentication: true
        ssh: {
          publicKeys: [
            { path: '/home/${operatorUsername}/.ssh/authorized_keys', keyData: operatorPublicKey }
          ]
        }
      }
    }
    storageProfile: {
      imageReference: {
        publisher: 'Canonical'
        offer: 'ubuntu-24_04-lts'
        sku: 'server'
        version: ubuntuVersion
      }
      osDisk: {
        name: '${prefix}-os'
        createOption: 'FromImage'
        managedDisk: {
          storageAccountType: 'StandardSSD_LRS'
          ...(diskEncryptionSetId == null ? {} : { diskEncryptionSet: { id: diskEncryptionSetId } })
        }
        deleteOption: 'Delete'
      }
      dataDisks: [
        {
          name: data.name
          lun: 0
          createOption: 'Attach'
          managedDisk: { id: data.id }
          caching: 'None'
          deleteOption: 'Detach'
        }
      ]
    }
    networkProfile: {
      networkInterfaces: [
        { id: nic.id, properties: { primary: true, deleteOption: 'Delete' } }
      ]
    }
  }
}

output vmResourceId string = vm.id
output dataDiskResourceId string = data.id
output networkInterfaceId string = nic.id
