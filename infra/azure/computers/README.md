# Operator-enrolled Azure Computer

Use this deployment to prepare one Ubuntu VM for an existing GAIA Computer. The control plane can run on another network. The guest needs outbound access to the configured management WSS endpoint, runner WSS endpoint, and HTTPS API. Arrange this route and TLS trust before allocation. The VM has a private NIC. SSH is restricted to one private operator address. Supply a subnet with approved outbound routing, DNS, and management access. Workload egress is separately controlled by the installed workspace profile.

## Provision the guest

Run the Azure CLI commands in Bash from `infra/azure/computers`. Select the subscription and region containing your execution subnet. List published versions for the marketplace image referenced by the template, then use one of those version numbers as `UBUNTU_IMAGE_VERSION`.

```bash
az vm image list --subscription "$AZURE_SUBSCRIPTION_ID" --location "$AZURE_REGION" \
  --publisher Canonical --offer ubuntu-24_04-lts --sku server --all \
  --query "[?sku=='server'].version" --output tsv
```

1. Configure the enrolled-machine profile in the backend deployment override. The commented example in `apps/backend/config.yaml` uses the guest Docker engine and the SHA-256 image IDs expected by the machine agent. Set the workspace executor's HTTPS and WSS callbacks to routes reachable from the guest containers. Configure all API and worker roles with matching profile revisions. The dedicated single-owner profile uses guest-local reservations.
2. Sign in to GAIA and create a stopped Computer using that profile. Record the resulting Computer ID and owner. Creating the GAIA record does not allocate Azure resources.
3. Use a new scoped resource group, a dedicated execution subnet, and an operator identity scoped to the required compute/network resources. Choose an available VM size and an exact regional Canonical Ubuntu 24.04 LTS Gen2 image version. The operating system and workspace DATA use separate Standard SSD disks. The VM has no public IP or Azure identity. Azure encrypts both managed disks at rest with platform-managed keys. Operators who require host-level cache encryption must enable encryption at host for a supported VM size and region. [Azure managed disk encryption](https://learn.microsoft.com/en-us/azure/virtual-machines/disk-encryption)
4. Validate and preview the deployment. Use the original Computer ID on retry. Review the actual resource IDs and any existing resources before submitting a create or update. Substitute the operator's deployment values in this example.

```bash
parameters=(
  "computerId=$GAIA_COMPUTER_ID" "location=$AZURE_REGION"
  "subnetResourceId=$EXECUTION_SUBNET_ID" "operatorAddress=$PRIVATE_OPERATOR_IP"
  "operatorUsername=$VM_OPERATOR" "operatorPublicKey=$(cat "$SSH_PUBLIC_KEY_FILE")"
  "ubuntuVersion=$UBUNTU_IMAGE_VERSION" "vmSize=$VM_SIZE" "dataDiskGiB=$DATA_DISK_GIB"
)
deployment=(--subscription "$AZURE_SUBSCRIPTION_ID" --resource-group "$COMPUTER_RESOURCE_GROUP"
  --name "computer-$GAIA_COMPUTER_ID" --template-file dedicated-linux.bicep --parameters "${parameters[@]}")
az deployment group validate "${deployment[@]}"
az deployment group what-if "${deployment[@]}"
```

After reviewing the preview, create the resources and record the VM identity separately from its ARM resource ID.

```bash
az deployment group create "${deployment[@]}" --query properties.outputs
vm_resource_id=$(az deployment group show --subscription "$AZURE_SUBSCRIPTION_ID" \
  --resource-group "$COMPUTER_RESOURCE_GROUP" --name "computer-$GAIA_COMPUTER_ID" \
  --query properties.outputs.vmResourceId.value -o tsv)
az vm show --ids "$vm_resource_id" \
  --query '{vmId:vmId,disks:storageProfile.dataDisks[].{lun:lun,id:managedDisk.id}}' -o json
```

For host cache and temporary disk encryption, include `"encryptionAtHost=true"` in `parameters` after verifying the subscription feature and regional VM size support. For customer-managed keys, include `"diskEncryptionSetId=$DISK_ENCRYPTION_SET_ID"` with an existing, authorized Disk Encryption Set in the disk region. The template uses that set for the OS and DATA disks. Its managed identity needs access to the encryption key. The guest authenticates to GAIA with its enrollment credential and requires no Azure managed identity. The GAIA cold recovery profile currently supports platform-managed disk keys only. [Azure managed disk encryption](https://learn.microsoft.com/en-us/azure/virtual-machines/disk-encryption)

## Install and connect

Record the VM resource ID and Azure VM unique ID, NIC ID, DATA resource ID, and LUN 0. On the guest, match the Azure LUN to the actual block device before initializing a **new, confirmed empty** disk. Mount ext4 with `rw,nodev,nosuid` at `/srv/gaia-data`, persist the mount by filesystem UUID, and set that UUID in the machine agent configuration. For an existing disk, verify its recorded identity and contents before mounting it. A missing disk or failed mount must prevent workspace admission.

For this single-disk SCSI profile, install [verify-data.py](verify-data.py) as root at `/usr/local/lib/gaia/verify-data.py` (mode 0555). Provision `/etc/gaia/azure-computer.json` as a root-owned mode 0400 file under a root-owned directory. Populate it from the recorded allocation. `vmId` is the unique UUID from ARM's VM properties, `dataDiskId` is the full managed disk ARM ID, and `filesystemUuid` is the retained ext4 UUID. Keep a separate copy of the binding in the control plane. A replacement requires independent writer fencing and operator verification before changing the binding.

```json
{
  "vmId": "<Azure VM UUID>",
  "dataDiskId": "/subscriptions/<subscription>/resourceGroups/<group>/providers/Microsoft.Compute/disks/<name>",
  "filesystemUuid": "<DATA ext4 UUID>"
}
```

Install the following systemd drop-in at `/etc/systemd/system/gaia-workspace-machine-agent-verified.service.d/azure-data.conf`, reload systemd, and run the verifier before enrollment. Each service start checks Azure instance metadata, LUN 0, the exact mount, its block device and its ext4 UUID. Keep metadata reachable by the trusted guest service only. The verifier performs read-only checks.

```ini
[Service]
ExecStartPre=/usr/local/lib/gaia/verify-data.py
```

Check both executor image IDs with `docker image inspect` on the execution VM before creating its GAIA profile. Docker Engine's containerd image store and classic image store can report different immutable IDs for the same archive. Use the guest's reported IDs consistently in the agent and GAIA profile. Select the image store during fresh guest provisioning.

Follow the [signed systemd agent installation](../../../apps/workspace-machine-agent/deploy/README.md) and [private desktop profile](../../../docs/docs/architecture/workspace-private-gui-adapter.md). Install the supervisor/workload images and publisher-verified release before enrollment. Configure the guest for the selected public CA, exact image IDs, resource limits and GUI policy. Use operator-authorized enrollment for this specific GAIA owner and Computer. The guest creates its own machine key. Transfer the short-lived enrollment secret through the protected installation path. A deployment parameter, VM tag, or cloud-init log is unsuitable for that secret.

Start the Computer after GAIA reports a fresh machine route and verified storage. In chat select the Computer, publish a fresh file, download it and compare it with the file on the recorded DATA filesystem. For a GUI-enabled workspace, open its desktop in the same chat, take control, make an edit, and return control to that Run. A second owner must be denied access to the workspace and desktop.

## Stop and retain

For this operator-enrolled profile, GAIA drain/stop controls workspace admission. The operator owns Azure power operations. Before deallocating, drain new work, account for active commands, GUI control, approvals and executor writers, and verify quiescence. Wake the same VM and verify disk identity and the authenticated agent before new work. Preserve uncertain journal outcomes.

Azure VM deletion detaches DATA under this template. Resource group deletion also deletes resources in that group, including detached disks. Inventory retained disks, snapshots, NICs, network services and their costs before cleanup.
