# Hosted personal Computers on Azure

Each signed-in owner can have one dedicated Linux Computer per configured Azure offer. **My Computer** selects the primary offer. An additional offer such as **Build** has its own Computer and resource limits. The first authorized workspace tool request starts preparation. Reading the list or selecting the Computer makes no Azure management request. The selected Run retains its Computer ID. The workspace agent on the guest serves headless tools, artifacts and GUI workspaces through GAIA.

## Control plane

Use PostgreSQL and the maintenance worker. For distributed hosting, deploy the usual API, Run worker, Redis routing and durable workspace configuration. A private TLS route must allow the guest to reach the configured GAIA machine management WSS, runner WSS and artifact HTTPS endpoints. Both API instances need the same public trust and machine-management settings. The maintenance worker alone needs the Azure allocator credential. Local workstation hosting requires a continuously available workstation and private route during execution.

Prepare one dedicated resource group, a private execution subnet with explicit outbound connectivity, and an NSG limiting inbound traffic to the operator's approved management route. Guest workloads run inside isolated containers. Keep the workload network disabled and approve browser destinations using the existing GUI egress policy. Keep remote Docker and raw desktop listeners private. Run the guest agent with its verified systemd service.

## Build and publish an installation-specific image

Start with a fresh Ubuntu 24.04 LTS amd64 Gen2 builder. Install Docker. Load the approved supervisor and workload archives and record their exact image IDs from this engine. Classic Docker storage and the containerd image store can report different identities for the same archive.

On the dedicated builder, restrict the Docker Unix socket to root before generalizing. For socket-activated Docker, set `SocketMode=0600` and `SocketGroup=root` in a `docker.socket` drop-in, reload systemd, and restart Docker and its socket while the builder has no containers. Verify the actual socket with `stat -c '%a %U %G' /run/docker.sock`. The expected result is `600 root root`. Keep the Docker TCP listener disabled.

Stage these inputs and the separate build policy under root-owned directories on the builder. Every directory in both paths must be a real directory writable only by root. Use direct paths such as `/root/image-inputs` and `/root/image-policy.json`.

| Input | Contents |
|---|---|
| `release-distribution.json`, `release-distribution.sig`, `release-manifest.json`, `native-payload.tar` | The signed GAIA machine release |
| `publisher.pem`, `node` | Publisher public key and pinned Linux Node executable |
| `gaia-workspace-machine-agent-verified.service` | Verified systemd unit from the approved revision |
| `agent-template.json` | Approved machine configuration including WSS endpoint, CA trust, GUI and image policy. Set the DATA mount to `/srv/gaia-data`. First boot binds its filesystem UUID. |
| `ca.crt` | Optional private CA for the HTTPS enrollment route |

Use the maintained [machine release installation procedure](../../../apps/workspace-machine-agent/deploy/README.md) to obtain independently trusted build inputs. Place the image installer, guest preparation script, DATA verifier and hosted systemd unit from this directory together in a root-owned directory. Build with a separate root-owned policy document containing the SHA-256 values `publisherKeySha256` (DER SPKI), `nodeSha256`, `guestReleaseSha256` (release manifest), `agentTemplateSha256`, `unitSha256`, and optionally `caSha256`. Include the signed `sourceRevision` and `version`, the install `releaseId` UUID, your tenant's v1 application ID URI as `audience`, and the authenticated private `endpoint` ending in `/api/v1/workspace-machines/azure`.

```sh
sudo python3 /opt/image-tools/install-image.py /root/image-inputs /root/image-policy.json
```

The installer verifies the signed descriptor, source, manifest, executable and pinned images. It enables the verified service for future guests. Start from a builder that has never joined GAIA, has no workspace DATA disk, contains no allocator or model credentials, and has never received an enrollment token. Generalize **only this disposable builder**, then publish a private, numbered Azure Compute Gallery image version. [Microsoft's generalization procedure](https://learn.microsoft.com/en-us/azure/virtual-machines/generalize)

At boot, the hosted guest prepares the pinned GUI workload disk pages before enrollment or reconnection. The private desktop image must have a mount-free root filesystem for this check. The guest discards the export from a never-started container, removes the container and records completion in `/run` for that boot. The preparation service retries on failure. Keep the private gallery image, systemd unit and guest setup script together when publishing a version.

From the operator shell, check that Azure finished publishing the version in the region where GAIA will create VMs. Set the variables below to the subscription, gallery and numeric version you just published.

```bash
az sig image-version show --subscription "$AZURE_SUBSCRIPTION_ID" \
  --resource-group "$GALLERY_RESOURCE_GROUP" --gallery-name "$GALLERY_NAME" \
  --gallery-image-definition "$IMAGE_DEFINITION" --gallery-image-version "$IMAGE_VERSION" \
  --expand ReplicationStatus \
  --query '{id:id,provisioning:provisioningState,replicas:replicationStatus.summary[].{region:region,state:state}}' -o json
```

Check for `Succeeded` provisioning and `Completed` replication in the target region. Copy the full version resource ID into `workspace-execution.hostedAzure.imageVersionId`. Record the guest release digest and Docker image IDs alongside it so another developer can reproduce the offer.

## Enable and use the profile

Create an Entra application with a tenant-only audience `api://<application-id>` for guest identity exchange. Each VM gets its own system-assigned identity. Guest identities require no Azure management roles. Create a separate allocator managed identity, federated workload identity or certificate-backed application. Use `hosted-allocator-role.bicep` to assign its object ID the resource-group-scoped lifecycle role. When using a network or gallery in a separate resource group, grant only the required read or join action on the specific resource.

Add the commented `workspace-execution.hostedAzure` example from [config.yaml](../../../apps/backend/config.yaml) to the deployment override. Keep a separate existing default and add an enabled amd64 machine profile for personal Computers. The profile's execution image IDs must match those in the guest's Docker store. Set the scoped identity, exact gallery version, signed release digest, private subnet and NSG, region, SKU and finite caps. The default install has no hosted allocator. PostgreSQL, TLS callbacks and durable machine execution are required. With certificate authentication, mount the private PEM bundle in the maintenance worker and set `allocatorCredential: {kind: certificate, certificatePath: /run/secrets/allocator.pem}`. For federated identity use `kind: workload-identity` and `tokenFile`.

Sign in, select **My Computer** in chat and submit a request that uses a workspace tool. The Computers page shows your location, preparation state and storage or VM quota pressure. Several workspaces can use the same dedicated Computer. From a live GUI workspace, open its desktop, expand the preview, explicitly take control and return control to the Run. The CLI command `computers personal` resolves the same record. `computers list`, `get`, `workspaces`, `drain`, `stop` and `start` operate on that owner's existing Computer.

To reopen retained files, open the Computer's workspace list and choose **Continue in chat**. The link opens the original conversation with the workspace selected. Submitting a task requests a wake if the Computer is stopped. The owner can remove the workspace selection before sending.

Maintenance processes pending power operations and idle Computers for the configured profile revision. A changed revision leaves existing assignments and disks intact. Operators can inspect the Computer's stored execution profile and revision in **Computers → Details and workspaces**. Restore that exact profile configuration to resume its pending operations. Give a changed offer a new profile ID to keep both revisions available during a migration.

## GitHub access for coding

Register the installation's HTTPS callback at /api/v1/integrations/github/app/callback in the GitHub App settings. For a workstation QA installation, use its actual browser origin and port. Each owner connects GitHub in **Settings → Integrations**. For a GitHub App, choose **Only select repositories** during installation, authorize the human GitHub account, and select its private installation link as the primary GitHub integration. For a first test, select one disposable private repository. Managed clone, fetch and push obtain scoped credentials through the workspace supervisor. The workload and retained DATA disk do not need a GitHub CLI login, personal access token or private SSH key. The App user access token is bound to the human who started the Run. GAIA checks the intersection of the human’s repository access and the selected installation’s grants. Managed commits use the App bot identity and record the human as co-author. [Git credential boundary](../../../docs/docs/core-concepts/workflow-runs.md#git-credential-boundary) · [GitHub integration and commit attribution](../../../docs/docs/core-concepts/integrations.md)

## Storage and recovery

GAIA reserves one provisioned slot, an active VM slot and the retained disk capacity in PostgreSQL before issuing cloud operations. All workers use the same assignment and deterministic resource names. The allocator re-reads Azure state after an interrupted operation. Unexpected VM, NIC, disk or owner identities require recovery. Initial DATA formatting requires a separate single-use grant, signed VM identity and a blank disk. If the initialization grant is lost, inspect the original assignment and disk before any repair. Never format a disk to recover a stopped Computer.

Drain the Computer and finish active work before stopping. A confirmed Azure deallocation releases the active slot. The disk remains charged and counted. Waking uses the recorded disk and VM. The operator owns any physical retirement or recovery work. Inventory the VM UUID, NIC, disk resource ID and unique ID, guest UUID, attachment and all retained workspaces. Confirm the old writer is deallocated and fenced before any move. Use separate operator authority for cleanup. Review disks, NAT, static addresses, gallery replicas and retained artifacts when accounting for costs.

Set `idleDeallocateMinutes` only when unattended power-down is desired. With this setting omitted, deallocate explicitly. Automatic deallocation checks elapsed inactivity, active Runs and approvals, workspace lifecycle leases, runners, unsettled machine operations, desktop control and pending input. It rechecks eligibility while closing admission under the Computer lock. Browser connection state does not enter this decision.

## Guest identity verification

The backend validates the guest token's signature, issuer, tenant, audience, lifetime and application identity. It matches the signed principal ID against the system-assigned identity read from the assigned VM through ARM. A VM resource ID claim, when supplied, must also match. Keep the VM's system-assigned identity enabled for its lifetime. The dedicated machine route checks the consumed enrollment, owner, assignment generation and profile revision before accepting the returning guest. [Microsoft managed identity lifecycle](https://learn.microsoft.com/en-us/entra/identity/managed-identities-azure-resources/overview)
