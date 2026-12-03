# Kubernetes workspace pools

A pool gives each admitted headless workspace its own pod and persistent volume claim. GAIA stores the owner, Computer, conversation, profile revision and workspace generation in its application database. A replacement pod can reopen the same files. In-memory processes end with the old pod. Keep a GUI VM profile for browser viewing and human takeover. VM-backed Computers also work when GAIA's API and workers run on Kubernetes. [Computer placement profiles](../architecture/computers-management.md)

## Configure a pool

Build the `pooled-headless` target for the execution node's Linux architecture. The supervisor and workload can use that same image digest with separate entry points. Verify its release signature against the publisher identity trusted by the installation before adding the repository and digest to the admission policy. For a Cosign key-based release, `cosign verify --key "$PUBLISHER_PUBLIC_KEY" "$IMAGE_AT_DIGEST"` performs that verification. The cluster policy then compares requested images with the approved digest pairs at pod admission. Record both the signature verification and the admitted digest. [Sigstore verification](https://docs.sigstore.dev/cosign/verifying/verify/)

The companion infrastructure repository includes Kustomize examples for K3s local storage, fixed-size local volumes and AKS Azure Disk CSI. Its Terraform configuration can add a bounded AKS worker pool and optionally provision Azure Linux nodes for pod sandboxing. Start with a dedicated execution namespace. Pin the chart and approve a signed supervisor/workload digest pair before admitting owners. [GitOps and infrastructure examples](https://github.com/gaia-framework/gaia-infrastructure/tree/HEAD/gitops/examples/computers)

Prepare a dedicated execution namespace, an approved pair of immutable Linux runner images for the selected architecture, a storage class, and nodes with the matching workload seccomp policy. The supervisor and workload use Unix-domain IPC. The trusted preparation container installs the callback credential in the supervisor's private state. The workload has no access to that credential. The pod runs as UID 1000, with all capabilities dropped, a read-only root filesystem and service-account token mounting disabled. Enforce default-deny ingress and egress in the execution namespace, allowing the supervisor's required DNS and TLS destinations. For mutually untrusted tenants, separately qualify the runtime isolation on the actual node pool.

For an in-cluster controller, set `workspacePoolController.enabled: true` and a named GAIA service account in the backend Helm values. Bind the API/worker and, if enabled, dedicated maintenance identities to the execution namespace Role. The chart mounts a rotating token and CA in those processes. For an external execution cluster, mount that cluster's own CA and a rotating, namespaced service credential at the corresponding paths instead. Restrict the execution namespace to GAIA and trusted operators.

Add the following entry alongside the installation's existing profiles. Replace the image digests, node policy filename and storage class with the approved values from your deployment. Configure `workspace-executor.enabled`, `workspace-executor.durable.enabled`, the signing secret and reachable HTTPS and WSS callback URLs as for other durable executors.

Supply the same stable, 64-character hexadecimal `TOOL_APPROVALS_PROVIDER_CONTINUATION_ENCRYPTION_KEY` to the API and Run workers through your deployment secret. They use it to resume durable Runs across restarts and replicas.

```yaml
tools:
  capabilities:
    workspace:
      enabled: true

workspace-execution:
  # Keep the existing defaultProfile and other profiles here.
  profiles:
    batch:
      provider: kubernetes
      kubernetes:
        apiServer: https://kubernetes.default.svc
        namespace: gaia-workspaces
        caFile: /var/run/gaia-kubernetes/ca.crt
        tokenFile: /var/run/gaia-kubernetes/token
        architecture: linux/amd64
        nodeSelector:
          gaia.example.org.node-restriction.kubernetes.io/workload-profile: <digest-prefix>
        supervisorImage: registry.example/gaia/supervisor@sha256:<supervisor-digest>
        workloadImage: registry.example/gaia/workload@sha256:<workload-digest>
        workloadSeccompProfile: gaia/workload-amd64-<policy-digest>.json
        storageClassName: gaia-workspace-ext4
        storageSizeGiB: 8
        accessMode: ReadWriteOnce
        cpuMillis: 1000
        memoryBytes: 1073741824
        maxShellOutputBytes: 1048576
        admission:
          maxActive: 8
          maxActivePerOwner: 2
          maxQueued: 32
          maxQueuedPerOwner: 8
```

`tools.capabilities.workspace.enabled` makes the workspace tools available to chats on this installation. After sign-in, enable the required file, shell or artifact functions in the owner's tool settings. A ready Computer can appear in the picker even when its workspace tools are disabled. On a headless profile, test the setup with a simple file write and read through chat.

With Kubernetes Node authorization and NodeRestriction enabled, have an administrator apply the protected label in `nodeSelector` only after the node passes the workspace policy checks. Use your own domain and a digest prefix for the qualified policy. Qualify replacement nodes before labeling them. Use `runtimeClassName` to select an installed runtime. `imagePullSecretName` names an optional pull secret in the execution namespace. If the GAIA ingress uses a private CA, `callbackCaConfigMap` names a ConfigMap there containing the public trust bundle under `ca.pem`. The Kubernetes API CA and the GAIA ingress CA can differ.

On AKS, the optional Linux amd64 `kata-vm-isolation` profile uses the `pooled-kata` target. The preparation process and both application containers verify the policy pair bundled into the signed image and install their role's syscall filter inside the pod's private kernel. Configure the same image digest for both roles and set `kubernetes.sandbox.supervisorPolicySha256`, `workloadPolicySha256` and `maxProcesses` in the profile. The process limit applies to the workspace UID across the private guest and accepts 64 through 512. Use a dedicated execution namespace and match the signed image, policy hashes and process limit in its admission policy. Test the effective limits again after upgrading the AKS node image.

The CPU and RAM figures cover the whole workspace pod. The namespace quota also accounts for other pods and retained claims. Configure a kubelet PID limit on every eligible node and a storage provisioner that enforces the promised disk capacity. A PVC request alone does not enforce a byte limit on a directory allocated by a local-path provisioner. Apply a filesystem quota or provision a bounded filesystem before offering a hard disk budget.

All profiles using the same cluster endpoint and namespace share one admission queue. Give them the same limits. Changes to admission limits apply to future grants. A null `maxActive` uses the named namespace ResourceQuota `gaia-workspaces` and its enforced `pods` ceiling. A null `maxActivePerOwner` allows one owner to use any available slots. The waiting limits remain finite. In **Computers**, add a Computer with the pool's profile ID, start it and select **Use in chat**. The summary shows when an owner's workspace started waiting for capacity. The owner can also read it through `computers workspaces <id>`.

GAIA admits the oldest eligible workspace. A queued workspace on a draining Computer lets other eligible Computers proceed. An owner can cancel a waiting Run. GAIA checks the Run's cancellation state when granting the reservation and again before issuing the new runner's credentials.

A Run that already holds a workspace in the pool can start another when capacity and queue order allow an immediate grant. If the additional start would have to wait, GAIA returns a capacity result to the Run. It can keep using its current workspace or finish it to free the slot. Another Run from the same owner can still queue for its first workspace.

## Reading pooled workspaces through the API

The **Computers** page, `computers workspaces <id>`, and the current workspace GUI client support pooled workspaces. Applications using the workspace lifecycle API can list and inspect all of the signed-in owner's supported workspace providers with this header:

```http
GET /api/v1/workspaces/runs HTTP/1.1
Accept: application/vnd.gaia.workspace.v2+json, application/json;q=0.9
```

Use the same header on `GET /api/v1/workspaces/runs/{runId}` and on each request that follows a list's `nextCursor`. Read `runnerProvider` as a string so that additional providers can be displayed by name. Older GAIA releases can return ordinary JSON through the fallback in the header.

The default `application/json` representation omits Kubernetes pool workspaces and returns 404 for a pooled workspace ID. Both representations require the owner's authenticated session and return 404 for another owner's workspace.

## Retention, failure and rollback

A retained claim keeps files across pod replacement. Include the underlying storage and its workspace mapping in your [self-hosted workspace backups](./self-hosted-backup.md#back-up-computer-workspaces) so you can recover files if the volume itself is lost.

The owner-facing API reports `writer_unconfirmed` when GAIA cannot establish whether the original writer has stopped, and `storage_unavailable` when it cannot verify the original claim. An operator can look up the saved profile, namespace, PVC UID, writer pod UID, generation and node for that workspace. Check the original kubelet and storage observations before restarting compute. Preserve the journal during investigation. The owner sees a short recovery status on **Computers → Details and workspaces**.

GAIA creates a per-workspace record, PVC and generation-specific pod. A scheduling gate holds the pod until GAIA records its exact Kubernetes UID. The retained filesystem carries a second binding checked before the supervisor starts. Stopping compute revokes the old generation, confirms termination and preserves the claim. A lost connection or missing pod leaves an uncertain writer fenced. Confirm what happened to the original node and volume before taking any recovery action. Preserve the original command receipt when its result is uncertain. [Pod scheduling readiness](https://kubernetes.io/docs/concepts/scheduling-eviction/pod-scheduling-readiness/)

Apply the execution namespace's controller Role before upgrading GAIA. The controller needs `patch` on PVCs to detach a new claim from its temporary Kubernetes owner before the first writer is admitted. If an early cancellation retires the workspace record and a delayed claim creation arrives afterward, Kubernetes can collect the unused claim. Existing qualified claims keep their original UIDs and retained files.

On persistent K3s, mount retained ext4 storage at the provisioner's configured path and verify PV node affinity. A second node cannot serve files from the missing node's local disk. On AKS, choose an Azure Disk CSI storage class with the required disk SKU, topology, access mode and reclaim policy. Check the node's attachment limit. A replacement must have access to the correct disk and evidence that the old writer stopped. A `Retain` reclaim policy leaves the backing storage for operator reclamation after a claim is deleted. [Kubernetes persistent volumes](https://kubernetes.io/docs/concepts/storage/persistent-volumes/) · [Azure Disk CSI](https://learn.microsoft.com/en-us/azure/aks/create-volume-azure-disk)

If the node returns, GAIA can observe the original pod's container exits, retire
that generation and start a new pod on the same claim. With a permanently lost
node, automatic replacement remains blocked. Preserve the original pod finalizer,
workspace record and PVC. This adapter has no operator endpoint that accepts
external infrastructure evidence of permanent shutdown. Force-deleting the pod
or detaching its volume while a writer may still be running risks data loss.
The AKS qualification recovered the original Azure disk on a second eligible node
after the original kubelet returned and confirmed termination. Permanent loss of
the writer's node still requires operator recovery. [Kubernetes non-graceful shutdown](https://kubernetes.io/docs/concepts/cluster-administration/node-shutdown/#non-graceful-node-shutdown)

### Upgrades and incidents

Keep the API, Run worker, maintenance process, database and scoped controller credentials available while owners have work on the pool. A stopped control plane cannot reconcile a writer or deliver a new command. When service returns, use the original workspace and operation ID to check the result of an interrupted request.

For a planned change, publish a second profile ID with the new digests, storage class or node policy. Start a Computer on the new profile and verify an owner can write, read and retrieve a file. Existing workspaces keep their saved placement. To move selected files, have the owner export them, import them into the new workspace and verify the bytes before retiring the original. An open process, command journal or active Run cannot migrate through file export.

Use **Drain** on each old Computer to close admission while active work finishes. Keep the old profile, node policy and bound volumes available for any owner who still needs to reopen a retained workspace. Before a schema downgrade, check original operations, back up the application database and retained volumes, and coordinate retirement with the owners. Retire pooled workspaces and delete their Computers through GAIA, including pool-backed Computers that never started a workspace. Stop admission and other database writers before downgrading. The migration checks for remaining reservations, pooled workspaces and pool-backed Computers. [Computer lifecycle and operation IDs](../architecture/computers-management.md)

If a controller credential is compromised, revoke its execution-namespace RoleBinding and remove the compromised identity's access at the issuer. This stops future controller API requests once revocation takes effect. Existing workload processes and callback grants have their own lifetimes. Isolate the affected node or namespace, revoke the affected sessions and preserve the writer record, volume and command journal. Restore admission only after the original writer and each uncertain operation have been reconciled. Use a separately trusted operator for a whole-installation restore.
