# Self-host personal Computers on Azure

To supply a Linux VM on a Mac, Windows or Linux host, follow [Run a local VM as a Computer](../local-vm-computers.md).

GAIA's APIs, PostgreSQL, Redis and workers run in your control plane. The Azure guest runs the machine agent and the workspace containers. You can host GAIA on a workstation or a server if the guest can reach it during execution. Each hosted assignment binds one owner, one Computer, one VM and one retained DATA disk. Conversations, approvals and workspace IDs continue to limit what each Run can do.

| Deployment | Provisioning and power | Best fit |
| --- | --- | --- |
| Operator-enrolled machine | You create the VM, bind its disk, enroll its agent for a specific owner and manage Azure power. GAIA controls workspace admission. | You already own the VM or want explicit placement. |
| GAIA-managed Azure profile | The maintenance worker allocates on demand, deallocates after an authorized stop, and wakes the existing assignment. | Each signed-in user can select a personal Computer for each size the operator offers. All sizes share the deployment limits. |

The graphical workspace uses Firefox ESR on the official Node.js 24 Debian 13 (Trixie) container image. The Azure VM uses Ubuntu 24.04 LTS. To refresh the browser or its libraries, rebuild the GUI image, scan its exact digest, and test it with the machine agent’s GUI seccomp profile and 512-task limit. Verify a screenshot, keyboard input and retained browser state after restart. Record the image ID reported by Docker on the guest, pin it in the execution profile, and publish a numbered gallery version before admitting a new assignment. [Debian 13 release information](https://www.debian.org/releases/trixie/) · [Official Node container images](https://github.com/nodejs/docker-node)

## Offer more than one size

A profile ID is a stable key in the operator's `workspace-execution.profiles` map. A profile describes how GAIA can run work, including the pinned guest images, GUI capabilities and per-workspace resource reservation. Each owner's Computer has its own ID, assignment and storage. Several Computers can use the same profile.

The same machine profile mechanism works for an operator-enrolled local VM, a remote VM you manage yourself, and an Azure VM that GAIA provisions. For an installation with only enrolled machines, configure their machine profile and enroll each Computer. Azure allocation settings are optional. For a hosted installation, list only the sizes you intend to offer. Every signed-in user can select an offered size within deployment quotas. “Owner” means the user assigned to that Computer. One profile can serve many owners. Give a profile a new ID when its execution contract needs to coexist with the old one.

The reference Standard VM is `Standard_D2s_v5` (2 vCPUs, 8 GiB). Build is an optional `Standard_D4s_v5` (4 vCPUs, 16 GiB). To offer another SKU, change the primary size's `vmSize` or add a named size with its own profile ID. Use a region and subscription that admit the SKU, an amd64 image compatible with the VM's generation and security configuration, and a supported managed DATA disk. Verify provisioning, disk retention, restart and workspace limits on the chosen SKU. A changed offer applies to future allocations. Keep the old profile available for Computers already bound to it. [Azure Dsv5 specifications](https://learn.microsoft.com/en-us/azure/virtual-machines/sizes/general-purpose/dsv5-series)

For a single size, configure `hostedAzure.profileId` and `vmSize` as usual. To offer Standard and Build, give the primary size a `displayName` and `costEstimate`. Add the second size to `hostedAzure.additionalSizes` with its own profile ID, display name, VM SKU and estimate. Define both machine profiles. The example in `apps/backend/config.yaml` illustrates this configuration. Prices are operator estimates. Include active compute, retained disk charges and any shared networking costs. All sizes share the signed agent release and private subnet. Each offer can specify its own DATA disk. By default they use the same numbered gallery image and the same guest capacity budget baked into that image. A larger SKU alone does not increase that budget. For a different guest capacity, set the additional size's optional `imageVersionId` to an approved numbered gallery version in the same subscription. Build that image with the same signed agent release, the intended `capacity.cpuMillis` and `capacity.memoryBytes`, and the workspace images pinned in its machine profile. Allocations across all sizes count toward the same installation quotas.

Size the workspace reservation and the guest's admission capacity independently. Three chats can use separate workspaces on Standard if their reservations fit together. A fourth can select Build and use its own capacity and disk. Leave CPU and memory headroom for the guest, agent and desktop capture. Qualify 60 fps with the actual image, workspace limits and viewer route before advertising it. VM vCPU count alone does not guarantee a displayed rate.

## Choose storage for Computers and PostgreSQL

| Storage | Where the operator sets it | What GAIA provisions or expects |
| --- | --- | --- |
| Hosted Computer OS | The numbered gallery image supplies the OS disk size. | GAIA requests a locally redundant Standard SSD (`StandardSSD_LRS`) for every hosted size. |
| Hosted Computer DATA | Set `dataDiskGiB` (16–1,024 GiB) and `dataDiskSku` under `workspace-execution.hostedAzure`. Each entry in `additionalSizes` inherits both fields and can override either. | Each Computer gets one private DATA disk at LUN 0 with host caching disabled. The default is `StandardSSD_LRS`. Select `Premium_LRS` for classic Premium SSD on a compatible VM size. |
| Control-plane PostgreSQL | Select storage in the deployment that runs PostgreSQL, such as the database host's persistent volume or your managed database service. | PostgreSQL stores the control records and input receipts. A Computer's DATA disk holds its workspace files. The two can use different storage classes. |

For example, the commented configuration in `apps/backend/config.yaml` gives Standard a 64 GiB Standard SSD and Build a 128 GiB Premium SSD. The Computer picker and Computers page show the selected disk alongside the workspace limits. Set the offer’s cost estimate for the VM and retained disks in your region. Verify that the VM size supports premium storage before offering a Premium SSD. [Azure managed disk types](https://learn.microsoft.com/en-us/azure/virtual-machines/disks-types#premium-ssds)

GAIA reserves each Computer’s configured DATA size against the installation-wide `limits.maxRetainedGiB` at first provisioning. A stopped Computer keeps its reservation and disk. In the example, one Standard and one Build need 192 GiB of retained DATA quota together. Workspaces on the same Computer share that disk.

These quotas apply across the installation. To allow any number of Computers while limiting concurrent VM usage and retained DATA storage, configure the following under `workspace-execution.hostedAzure`:

```yaml
limits:
  maxComputers: unlimited
  maxActiveVms: 8
  maxRetainedGiB: 2048
```

Set all three values to `unlimited` to remove GAIA's allocation caps. Azure subscription quotas, regional capacity and billing still apply. Changing a cap affects future provisioning or wake requests. Existing allocations retain their disks and ownership.

Size and SKU contribute to the immutable placement revision. Existing installations that used Standard SSD keep their original revisions. To introduce a different storage policy, add a new named offer and matching execution profile, and keep the old profile available for its Computers. Wake and recovery verify the recorded disk’s identity, size, SKU and attachment. A configuration edit cannot resize, convert or replace a retained disk. Operator-enrolled local or Azure VMs use the disk provisioned and mounted by their operator.

When upgrading a multi-role installation, stage the new image for every API, worker and hosted maintenance process. Run the GAIA migration command against the shared database, then start those roles with migration validation before offering Premium SSDs. An older binary that restarts after the migration fails schema validation because its migration directory lacks the new file. The down migration permits rollback while every retained DATA disk uses Standard SSD.

For the regional database test, only PostgreSQL moved onto a 32 GiB Premium SSD v2 data disk. The Computer kept its original OS and DATA disks. Azure supports Premium SSD v2 as a data disk with host caching disabled. Check region, zone and VM compatibility before selecting it for a self-managed database. [Azure Premium SSD v2 deployment requirements](https://learn.microsoft.com/en-us/azure/virtual-machines/disks-deploy-premium-v2)

## Prepare the control plane and private route

1. Apply the backend's supported database migrations. Configure PostgreSQL, durable workspace execution, your Run worker, the maintenance worker and Redis routing. Give all roles the same machine authority, callback trust and execution profile revisions. The hosted allocator credential belongs on the maintenance worker. [Multi-instance deployment](../multi-instance.md)
2. Provide hostname-valid TLS for the machine management endpoint (`/workspace-machines/connect`), runner (`/runner`) and API (`/api/v1`). The hosted guest also needs the Azure enrollment endpoint under `/api/v1/workspace-machines/azure`. Check DNS and CA trust from the guest and from the supervisor. Configure the proxy for WebSocket upgrades and long-lived connections. The private execution NIC needs outbound connectivity. Restrict SSH to the operator network.
3. Configure `workspace-machines.enabled`, its authority key and management audience. Set `workspace-executor.enabled`, `workspace-executor.durable.enabled`, the executor signing secret, and the HTTPS and WSS callback URLs. Enable durable Runs with `GAIA_DURABLE_RUNS_ENABLED=true`. Supply the same secret `TOOL_APPROVALS_PROVIDER_CONTINUATION_ENCRYPTION_KEY` to the APIs and Run workers so they can resume the owner’s Computer Run. The key must be 32 random bytes represented as 64 hexadecimal characters. Enable the `workspace` tool capability and, for desktop profiles, `workspace_gui` under `tools.capabilities`. The owner can then enable individual functions in Settings → Tools. Use the remote machine profile in a remote-only deployment. The Docker engine and its socket belong on the guest. The APIs and workers can run without a host Docker socket or ACI credentials.
4. If you offer GitHub access, register the exact externally reachable HTTPS GitHub App callback ending in `/api/v1/integrations/github/app/callback`. Set the backend App callback and frontend origin to the deployment URLs. A workstation tunnel must use the hostname registered with GitHub. Verify the returned authorization URL before asking owners to grant access. [Integration settings](../../core-concepts/integrations.md)

On a cold Azure gallery disk, image metadata can become available well before the guest can read Firefox at normal speed. At boot the guest reads the pinned GUI root filesystem before the agent accepts workspace requests. It uses a temporary, never-started container without network or mounts and discards its exported bytes. Plan for this time in provisioning and wake, especially with Standard SSDs. Rechecks in the same boot reuse a root-owned completion marker. Headless-only guests skip this step.

When using Azure Blob Storage, provision the configured private container before the first task. Verify access from both APIs and the Run worker with an authenticated upload and download. Durable screenshot results and published attachments depend on this storage.

### Place the desktop relay close to the guest

A takeover sends input from the owner's browser to the GAIA API. The API checks the active workspace and control lease, records the operation and routes it to the guest. The changed desktop frame then returns to the viewer. With the relay on a laptop and the guest on Azure, guest delivery and the returning HTTPS video cross that link. Moving only the relay could introduce a new long-distance round trip each time it consults PostgreSQL or Redis.

For an Azure installation, start with the API instances serving browser input and machine connections, the Run worker, PostgreSQL and Redis in the guest region. Keep the guest on its private subnet and the owner on the normal authenticated HTTPS origin. Forward WebSocket upgrades and stream media responses without proxy buffering. Use the installation's common authority and durable state across API instances. A new independent database or cache for each relay would split workspace ownership, routing and recovery. The workspace's OS and DATA disks can stay attached to the guest.

Use the same sign-in provider policy on user-facing API replicas and on private replicas that accept runner WebSockets. The replica that owns the runner connection checks the viewer session again just before it sends input. With Microsoft sign-in, keep `GAIA_AUTH_AZURE_ENABLED` and the `MS_ENTRA_*` policy settings consistent across both sets of replicas. A mismatch can let the owner open the desktop and take control while the runner replica refuses their input. Verify an actual click, text entry and handback through the deployed route after changing identity configuration.

Measure from the owner's actual browser. Compare the same click, double-click, key and scroll fixtures at the same frame rate, and record both median and 95th-percentile time to the first frame showing the change. A loopback viewer isolates one leg of the trip. A regional test should also account for the browser's distance to ingress and, for WebRTC, the chosen media-server route. LiveKit Cloud normally connects a participant to a nearby edge. Project-wide region pinning can increase latency for distant owners and changes failover behavior. [Azure network latency testing](https://learn.microsoft.com/en-us/troubleshoot/azure/virtual-network/virtual-network-test-latency) and [LiveKit Cloud region pinning](https://docs.livekit.io/deploy/admin/regions/region-pinning/).

### Measure database write latency

A nearby database can answer a read in under a millisecond and still take tens of milliseconds to commit an input receipt. Measure both from the API host. During a synthetic review, compare a warm read, the time to commit a small WAL-generating transaction, and input-to-visible p50 and p95. A high `WalSync` wait points to the log flush. `pg_test_fsync` on the same filesystem as `pg_wal` can identify alternatives worth testing with PostgreSQL itself. Keep durable commits, `fsync` and full-page writes enabled for the comparison. The appropriate disk and WAL synchronization method depend on the installation. [PostgreSQL WAL settings](https://www.postgresql.org/docs/18/runtime-config-wal.html#GUC-WAL-SYNC-METHOD) and [pg_test_fsync](https://www.postgresql.org/docs/18/pgtestfsync.html).

## Continuous desktop viewing

The deployment setting `workspace-execution.desktopStreaming.provider` defaults to `https`. Set it to `disabled` to retain the screenshot and input APIs only. This setting applies to local and Azure dedicated GUI Computers. The HTTPS provider uses the existing private guest runner connection and the authenticated GAIA web origin. The workload requires the GUI image containing the VP8 encoder and its matching supervisor. The guest initiates the connection. Keep its execution NIC private.

During takeover, forward WebSocket upgrades for `/session?desktopInput=1` through the same public ingress as chat. Include the exact web origin in GAIA’s configured HTTP origins. The viewer binds its signed-in session to the workspace, view and takeover epoch. Input sent before the socket is ready uses the authenticated HTTPS input endpoint. If a connection drops after input was sent, GAIA checks the original command receipt before accepting more input. The video, frame-rate selector and input behavior are shared by enrolled local and Azure GUI Computers.

An Azure NAT gateway gives the VM an outbound route. Firefox in each workspace also needs an explicit guest network policy. To allow public websites, enable the protected guest policy, publish the signed release, then create a fresh workspace. Existing workspaces keep the policy bound to their generation. [Configure public HTTPS and management exclusions](../../architecture/workspace-private-gui-adapter.md#enable-public-browsing)

Serve the web application over HTTPS. Forward WebSocket upgrades on `/runner`. For `POST /api/v1/workspaces/runs/{workspaceId}/gui/video`, pass response bytes immediately, disable response buffering and caching, and allow long-lived responses. The server sends `X-Accel-Buffering: no` and `Cache-Control: private, no-store, no-transform`. For distributed routing, allow ephemeral Pub/Sub channels matching `gaia:workspace-video:v1:*` on your installation's private Redis. A viewer can use a different API instance from the guest. Account for network egress and Redis bandwidth while a viewer is connected.

Apply the buffering settings at each reverse proxy in front of GAIA. An inner nginx proxy can consume the `X-Accel-Buffering` response header before it reaches the outer proxy. In nginx, give the video location the same explicit `proxy_pass` and authentication settings as your existing API route, and set `proxy_buffering off;`, `postpone_output 0;` and `gzip off;` there. Verify the stream through the public hostname with the ordinary signed-in viewer. Verify that a signed-out request still receives an authentication error.

The browser decodes VP8 at the workspace display size of 1280 × 800. The web panel requests 30 fps and offers 12 fps for lower encoder load. Older guests use 12 fps. Authorized viewers of the same workspace and rate share one encoder. Each distinct rate with active viewers starts its own encoder. Watching at several rates at once increases CPU use within the same workspace limit. Frame delivery starts at a keyframe and stops on loss of viewer demand. Check the panel in the actual deployment for a changing caret, input response, reconnection and prompt termination on close. The owner session, workspace, parent Run and generation are revalidated while viewing. Mouse and keyboard actions still require the ordinary takeover and receipt path. A screenshot requested by the model keeps its existing permissions and receipt. The operator can select `https`, `livekit` or `disabled`.

### Enable LiveKit on selected Computers

Each backend replica shares one Redis subscription client for desktop traffic. It reserves 256 local viewer subscriptions separately from 1,536 runner subscriptions. A runner offering 12, 30 and 60 fps with both cursor modes uses six subscriptions. An idle runner uses no viewer slots.

Use a signed GUI supervisor that advertises `gui_video_livekit_v1`, its matching workload image, and an updated GAIA frontend and backend. Apply the image pins when starting a fresh workspace. The same configuration works for a private Azure VM and an operator-enrolled Linux VM. You can roll out the provider to one GUI profile while the other profiles continue using HTTPS. The example reuses the LiveKit project configured for voice. Voice and desktop receive independent rooms and grants.

When GAIA and LiveKit use a private certificate authority, configure the
machine agent's `caPem` for its management connection and the backend’s
`workspace-machines.callbackCaPem` for the protected runner. Use the public
CA certificate PEM in both settings and install it in the viewer browser’s
trust store. Give the signaling and TURN hosts certificates
matching their DNS names. The agent mounts the public certificate read-only at
`/run/gaia-ca.pem` inside the supervisor. Current signed GUI builds include
this optional certificate in the Go desktop publisher's trust store alongside
Debian's public roots. Pin a rebuilt GUI image and start a new workspace when
upgrading an older image. If the LiveKit room API also uses a private CA,
configure the GAIA backend's TLS trust for that endpoint.

```yaml
workspace-execution:
  # Keep your existing defaultProfile, profiles and hostedAzure configuration.
  desktopStreaming:
    provider: livekit
    connectionSource: voiceMedia
    profileIds: [personal-linux]
```

Set `profileIds` to existing GUI profile IDs. Omit it to use LiveKit for every GUI profile. Select `connectionSource: realtimeMedia` to use the configured media endpoint independently of camera enablement. For a separate project, select `explicit` and set `desktopStreaming.connection` fields `deployment`, `apiUrl`, `websocketUrl`, `apiKey` and `apiSecret` through the operator's existing secret configuration. Desktop connections require HTTPS for the server API and WSS for signaling. Apply the same configuration to GAIA API and guest-facing runner replicas. To switch back, replace the desktopStreaming block with `{ provider: https }`, restart the affected services, and reopen the panel.

The signed supervisor connects outbound to LiveKit. Authorize signaling and the configured ICE media addresses for the guest and viewer. For networks that restrict UDP, configure reachable TURN service and test the relay path from the owner's browser. The backend needs connectivity to the LiveKit room API. Keep guest ingress private. The Firefox workload uses its own network policy. WebRTC desktop viewing does not require enabling LiveKit data publishing, microphone, camera or room recording. [LiveKit network requirements](https://docs.livekit.io/transport/self-hosting/ports-firewall/)

The ordinary authenticated `POST .../gui/video` response stays open for the lifetime of a view. On HTTPS it carries VP8 frames. On LiveKit it carries the viewer's short-lived, subscribe-only room grant followed by authorization heartbeats. The trusted guest receives a different, screen-share-only publisher grant through its authenticated runner connection. Media travels from that guest to LiveKit and from LiveKit to the viewer. The publisher requires a current lease and the expected viewer. Closing or pausing the panel, losing authorization, or retiring the runner stops the demand for capture. Closing a viewing session leaves the workspace running under its ordinary idle policy. Keep tokens, the streaming response body and private runner messages out of access logs.

For a deployment smoke test, open the owner panel, confirm that the authenticated HTTP response uses `application/vnd.gaia.livekit+ndjson`, then inspect the selected ICE candidate pair and inbound video in the browser. Exercise click, drag, wheel, typing and handback. Close the panel and verify the publisher and encoder stop after the last authorized viewer leaves. A VP8-only client receives HTTP 406 on a LiveKit profile; an incompatible guest cannot start the publisher. HTTPS remains available on the profiles assigned to it. The separate relay-fed benchmark in `scripts/workspaces/isolated/livekit-qa-publisher/` measures a different network path.

During routine machine credential renewal, an established WebRTC viewer can keep its room and track while the guest reconnects. GAIA rechecks the owner session, parent Run, workspace generation and original machine allocation during the wait. Only a successful check of the active route and requested frame rate renews capture. The previous capture lease expires within three seconds. Sign-out, revocation or an expired lease closes the room. If playback pauses, compare browser frame times and video request status with the agent's management reconnect times. A new room or track indicates that the viewer had to acquire a new grant.

The deployment operator sets the Azure VM SKU with `workspace-execution.hostedAzure.vmSize`. The separate machine profile reserves CPU and RAM for each workspace. The Docker agent splits that reservation equally between its supervisor and workload. Firefox and the encoder share the workload half. For example, a 4000 milli-CPU, 4 GiB workspace allows each container two vCPUs and 2 GiB. Reserve capacity for the guest OS and other work when sizing the VM. Operators can map additional named sizes to other approved SKUs and workspace reservations as described in [Offer more than one size](#offer-more-than-one-size). The chat viewer controls the stream without changing the VM size or its billing tier.

To offer 60 fps, create a new GUI profile revision with the signed, matching guest release, pinned supervisor and workload images advertising 60 fps, and `machine.desktopMaxFps: 60`. Qualify capture, input response and the displayed rate on that profile's actual CPU allocation and ingress. VM size alone cannot establish eligibility. The viewer starts at 30 fps, also offers 12 fps, and discovers 60 fps from the operator policy and a fresh machine-agent report. Older agent and image pairs keep the existing rates.

Owners can expand **Performance** in the desktop. Displayed fps counts browser refresh opportunities with a freshly drawn frame. Workspace CPU is the measured CPU time of both containers averaged over the agent sampling interval, expressed in vCPUs. Memory includes the containers' charged cache. Readings require an active owner session and matching workspace generation. The panel reports missing data while the counters warm up or after the last guest observation expires. On first open, the 60 fps option can appear after the guest has measured two samples and reported them to GAIA. Viewers do not receive process lists, host counters or cloud credentials.

Choose a capture rate by measuring displayed frames, input latency, workstation CPU use and bandwidth with an active workload through the intended viewer network. Repeat the measurement at each offered frame rate.

### Diagnose a WebRTC viewer with no frames

Check which participants reached the desktop room. If LiveKit reports an active browser subscriber and no guest publisher, start with the guest's outbound signaling path. Use an operator diagnostic with the signed supervisor's network, resolver and system CA store. Time both A and AAAA queries for the configured signaling and TURN hostnames, then time a dual-stack lookup and a hostname-verified TLS connection. An IPv4-only name should return its A record and a prompt AAAA response with `NOERROR` and zero answers. An IPv4-only connection test can succeed even when an unanswered AAAA query delays the Go publisher by several seconds.

Check that the guest resolver returns promptly for both address families and verify TLS from the guest to the configured signaling endpoint. Once the publisher has joined and announced its video track, use the browser's selected ICE pair and inbound decoded-frame count to check the media path.

### Choose profiles and capacity

A profile ID is the operator-defined key under `workspace-execution.profiles`. For example, a profile named `remote-linux` would set `workspace-execution.profiles.remote-linux.machine.desktopMaxFps` to `60` after qualification. Other GUI profiles can keep their default ceiling. The hosted allocator uses `hostedAzure.profileId` and its configured `vmSize` for the personal VM. Additional execution profiles can back other operator-enrolled Computers. Adding another profile alone does not create a second hosted VM tier.

Benchmark with the actual workload CPU limit, other workspaces active and the owner's real viewer connection. Keep 30 fps as the starting point and offer 60 when it delivers a meaningful gain. Check stationary colors, text, scrolling and click response as well as the displayed frame count. Budget for higher bandwidth on colorful, detailed desktops. New GUI images take effect in a matching pinned deployment. An existing workspace retains its admitted image.

Workspace reservations control how many workloads can be admitted concurrently. Live utilization describes how much of that capacity a workload consumed over a sample. Size headless and GUI profiles for their jobs and reserve memory and CPU for the guest. An idle neighbor's reservation is still committed when assessing capacity for a new workspace.

### Check a self-hosted route

1. Open a GUI workspace from its owner's chat and leave the panel open while typing in the chat. Cursor motion and application changes should remain visible after the first minute. In the browser network inspector, the response to `POST /api/v1/workspaces/runs/{workspaceId}/gui/video` should stay open and deliver bytes progressively.
2. Take control and make a visible edit. Check how quickly the guest pixels change from the actual client network. Admission, command delivery and the return video path all contribute to this delay.
3. Interrupt the viewer's connection briefly, restore it and check the panel resumes on the same workspace. A generation change, logout or ownership denial must end access. Returning control allows the Run to use the visible edit.
4. Keep a colored shape moving on a local test page and observe a few stationary patches such as a page margin and button. At each enabled frame rate, compare the displayed reading over several intervals with the longest visible freeze. A fresh full video frame should preserve the stationary colors. Repeat while the workspace is busy.
5. Pause or close every viewer. After the short demand lease expires, the workspace should have zero `gaia-video` processes. Opening it again should start one encoder. The workspace and its files remain available independently of viewing.

## Enroll an existing VM

Use the repository's `infra/azure/computers/README.md` and `dedicated-linux.bicep`. Create the owner's Computer on an operator-managed machine profile, provision a private Ubuntu guest, and record its VM ID, managed disk resource ID and ext4 UUID. Mount DATA, install the verifier and signed systemd release, load the pinned images and complete enrollment for that Computer. Verify the authenticated machine route before opening admission. The template and operator guide include the deployment preview and service drop-in. [Operator-enrolled VM instructions and template](https://github.com/gaia-framework/gaia-framework/blob/HEAD/infra/azure/computers/README.md)

## Enable on-demand allocation

Enable `ai.llm.options.execution.enabled` and configure `toolApprovals.providerContinuationEncryptionKey` for durable Runs. You can keep `ai.llm.options.execution.durableByDefault` disabled for ordinary text chats. Selecting or inheriting a machine-backed Computer requests durable execution for that text Run. GAIA validates the selected model and execution policy before saving the Run.

1. Create a dedicated resource group, private subnet and NSG. Give the allocator its scoped lifecycle role using `infra/azure/computers/hosted-allocator-role.bicep`. Configure a separate tenant-specific Entra audience for guest exchange. Each VM gets its own system-assigned identity. It needs no Azure management role. Give each personal VM one private NIC with IP forwarding disabled. Keep that NIC out of load balancer pools, inbound NAT rules and application gateway pools. The allocator checks these bindings when reconciling placement. A subnet-level outbound NAT gateway can serve multiple guests.
2. Build a clean Ubuntu 24.04 LTS amd64 Gen2 image using the signed agent, independently pinned publisher key, Linux Node executable, supervisor and workload images. Keep the Docker control socket root-only. The image installer verifies the release and policy before enabling first boot. Publish an exact, numbered Compute Gallery version. Capture a fresh builder before enrollment, without workspace data or credentials. Use the image and installation instructions from the same revision as your backend. [Image inputs, installer and first boot](https://github.com/gaia-framework/gaia-framework/blob/HEAD/infra/azure/computers/HOSTED.md#build-and-publish-an-installation-specific-image)
3. In your deployment override, preserve your existing `workspace-execution.defaultProfile`. Add an enabled, separately named `provider: docker` machine profile for `linux/amd64`. Set `supervisorImage` and `workloadImage` to the immutable image IDs reported by Docker **on the guest**. Size the workspace CPU and memory reservation. Set `guiProfile: gui-v1` and `guiActivityVersion: 1` on a desktop-capable profile backed by the matching images. [Machine profile and callback configuration](../local-vm-computers.md#configure-the-backend)
4. Add `workspace-execution.hostedAzure` at the same level as `profiles`. Use the complete commented example in `apps/backend/config.yaml`. Set `profileId` to the new profile, your subscription, group and location, the full subnet and NSG IDs, gallery version ID, guest release SHA-256, approved SKU, operator SSH **public** key, DATA size, tenant, guest audience and allocator identity. Supported allocator credentials include managed identity, workload identity and a mounted certificate. Keep private keys in your deployment secret store.
5. Set `limits.maxComputers`, `limits.maxActiveVms` and `limits.maxRetainedGiB`. Each setting is required and accepts a number or `unlimited`. For example, two Computers with 64 GiB DATA each and limits of 2, 1 and 128 allow both disks to be retained and one VM active at a time. Omit `idleDeallocateMinutes` for explicit power management. A stopped VM still consumes its Computer and storage slots. Leave initial native shared capacity disabled on this dedicated profile.

## Verify delivery with two ordinary accounts

Use one owner to select **My Computer**. Confirm selection incurs no allocation. Submit a workspace task, download the resulting attachment and compare its bytes with the file on that Computer. On a GUI profile, take control, edit visible content, return control and have the same Run use it. Sign in as the second owner and verify their list, workspace access and desktop actions respect the first owner's boundary. Create the second Computer within your limits and compare the two VM and disk IDs. [User walkthrough](../../using-gaia/personal-computer.md)

For API clients, resolve the personal Computer through the owner-authenticated Computers API, submit `computerId` on the Run, then observe the same Run during preparation. The CLI offers `gaia computers personal`, `list`, `get`, `workspaces`, `start`, `drain` and `stop`. Reuse the original operation ID when retrying a power request. [Computer lifecycle and retries](../../architecture/computers-management.md)

## Use an Azure desktop in GAIA Code

Both an enrolled Azure VM and an on-demand Azure Computer can provide a **running private GUI workspace**. GAIA Code lets the paired owner take control of that workspace. For an operator-enrolled VM, the operator manages Azure power. For a GAIA-managed profile, Assistant requests allocation, wake and shutdown.

1. Enable a GUI profile. In the file specified by `GAIA_CODE_CONFIG`, set `interactive: true` on the permitted repository target and add the GAIA Computer ID to that same target's `browser.computers` list. A replacement Computer needs its own approval.
2. In Assistant, start a desktop task on that Computer and leave its parent Run active. Wait for the workspace to be running. Selecting a Computer alone does not start a VM.
3. Pair GAIA Code from the same Assistant account and select the running Computer for desktop access. Open the Code task's browser destinations and choose that desktop.
4. Check a click, keyboard input and scrolling. Close the desktop view and confirm the original Run regains control. After finishing the Run, verify that the desktop disappears from the destination list.

If the Computer is missing during pairing, check the owner, the repository's interactive setting and its Computer list. If pairing succeeded but the desktop is missing, check the active Run, desktop grant and whether another person already controls the view. If you paired without desktop access, pair again and select the Computer. See [paired Computer access](../../architecture/code-task-browser.md#paired-computer).

## Stop, recover and account for retained resources

A deallocated Computer keeps its DATA disk. To protect files against losing that disk or its resource group, include it in your [self-hosted workspace backups](../self-hosted-backup.md#back-up-computer-workspaces).

Drain admissions, return desktop control, and settle active commands, approvals and workspace operations before Stop. Confirm Azure reports **deallocated**. Wake the same assignment, reopen the original conversation and verify a retained file. The private route and control plane must be online for unattended work and for the guest to reconnect.

If storage is missing, a VM identity changes or writer ownership is uncertain, record the Computer, operation, VM ID, DATA resource ID, disk unique ID and filesystem UUID. Preserve the journal and block placement. Confirm the previous writer is deallocated and fenced before attaching retained DATA anywhere else. Treat an unexpectedly empty disk as a recovery event. Formatting it would erase the evidence needed to recover the workspace.

Hosted provisioning verifies the OS disk's deterministic resource ID, VM attachment and originating gallery image. Azure creates that disk during VM creation. GAIA disables public disk access and sets the export policy to `DenyAll`, then reads back the restriction before guest enrollment or wake. For existing or operator-enrolled VMs, inventory OS and DATA disks, verify their VM attachments and disk identities, and check those two export settings. The guest verifier requires a writable ext4 DATA mount with `nosuid,nodev`. An Azure administrator with VM or disk write rights can change the underlying infrastructure. Scope and audit those identities separately from GAIA user accounts.

Inventory VM OS and DATA disks, snapshots, NICs, outbound networking, gallery replicas and artifact storage when budgeting or retiring an installation. Deallocation stops VM compute billing. OS and DATA disks accrue storage charges while retained. A shared NAT gateway has a deployment-hour charge even when every VM is deallocated. Account separately for public IPs, processed data and any running relay. Estimate each Computer as its provisioned disks plus billable VM hours times the regional SKU rate, then add shared installation costs once. [Azure VM billing states](https://learn.microsoft.com/en-us/azure/virtual-machines/states-billing) and [NAT gateway pricing](https://azure.microsoft.com/en-us/pricing/details/azure-nat-gateway/). Resource-group deletion also removes retained resources in that group. Use separately authorized cleanup with an inventory of owned resources and the owner's retention decision.

## Describe CPU and RAM in the Computer picker

For each hosted size, set the optional `hardware.vcpus` and `hardware.memoryGiB` to the specifications of its approved Azure SKU. Each additional size has its own hardware description. When omitted, GAIA can still show the VM SKU and the per-workspace CPU and memory limits. A hardware description changes the displayed information. The VM size and machine profile continue to govern provisioning and isolation. Operator-enrolled GUI machines use the same viewer and can display their per-workspace limits.

Both video providers send human input through GAIA's authenticated ingress. The signed supervisor and workload must both support interactive dragging for live held-button movement. The original drag holds desktop control until its guest receipt is settled. Position updates require the same owner, human session, view, workspace generation and control epoch. The guest releases the pointer after loss of contact.

## Qualify optional native shared capacity

Hosted **My Computer** uses the dedicated guest's workspace reservations. Leave `workspace-machines.initialNativeCapacity.enabled` at its default for that profile. Operators qualifying shared capacity need a separate, empty headless Computer with the manual service-v1 installation. This is an operator-managed systemd installation bound to an enrolled machine key, Computer assignment, exact guest release and retained filesystem. Preserve these bindings throughout qualification.

Before running the one-time preparer, check `uname -r`, `cat /sys/fs/cgroup/cgroup.controllers`, the Docker version and cgroup driver, the DATA filesystem UUID and the permissions on the Docker socket. Verify the native build policy against the packages and signed release actually installed. Compare the host kernel and cgroup controllers with the installed profile before enabling admission. Build the release with the repository's line-ending attributes so its signed systemd slice has the canonical Linux bytes.

Use the maintained preparer while the service is stopped. Preserve its original record if it entered preparation and then failed. Register the closed policy for the original owner and start the verified instance. Inspect capacity through both APIs and wait until both report the same active generation. Start the operator-enrolled Computer, then exercise a real charge, a refused second request, normal release to zero and readmission. [Native agent deployment](https://github.com/gaia-framework/gaia-framework/blob/HEAD/apps/workspace-machine-agent/deploy/README.md#initial-native-capacity-on-a-verified-manual-service) · [Native authority contract](../../architecture/workspace-machine-authority.md#initial-native-capacity-admission)
