# Private workload GUI execution

Machine GUI delivery is an optional capability of the existing isolated supervisor and workload.
It uses the normal runner WSS connection, private Unix action socket and command journal; it adds
no public display, VNC/debug listener, machine shell API or third runtime service.

## Explicit configuration and authority

The existing machine protocol remains version 1 with `spec.gui: boolean`. A GUI reservation needs
at least 1000 mCPU and 2 GiB for the whole workspace, split equally between supervisor and workload.
Operating-system and agent capacity is additional. Headless containers keep their existing split,
128-task budget and no requested init; a GUI workload has a bounded 512-task budget and init.

The guest independently requires protected `MachineAgentConfig.guiDelivery`: version 1, architecture,
exact pinned supervisor/workload image pair and explicit destination hostname/public IPv4 lists.
With the default policy, an empty destination list keeps the browser offline. Images must also pass ordinary image
policy/preflight and advertise the supported GUI delivery version. A request or image label cannot
supply the protected policy. Omitting GUI policy preserves legacy and pending-handoff configuration
digests, retained state paths and headless behavior. Enrolled configuration changes use the existing
operator/configuration owner; earlier approvals and policy digests must not be rewritten.

The guest requires a matching backend that supports private GUI delivery on a dedicated machine
with guest-local reservations. The original ensure binds the pinned image pair, GUI flag and
resources. The backend must verify the saved placement, current enrolled assignment and original
ensure before granting desktop access. Startup requires a live lifecycle lease. The running
workspace retains the original lease identity and generation. Human GUI delivery also requires
the socket-owning backend to check the current session before sending input. Keep private GUI
profiles disabled on deployments missing those checks. Native capacity registration remains headless.

For a deployment with multiple API or worker instances, roll out the compatible backend to
every process that can issue GUI operations or own a runner socket before enabling the profile.
Drain older processes and settle pending inputs through their original receipts. An unknown
outcome keeps its hold. The socket owner checks the versioned request, current Run and
controller, and the human session for owner input or observation. The guest receives the
original GUI command and ID. During rollback, disable new admissions and drain GUI work
before returning processes to an earlier version.

## Display, input and receipts

The unprivileged network-none workload owns private Xvfb/Firefox, cookie and retained browser home.
Its GUI-only seccomp/resource profile is checked against Docker readback. Fixed executable paths,
literal arguments and a minimal environment prevent fallback to a host display or ambient browser.
`PrivateX11Actions` validates bounded text, keys, coordinates, scroll, drag and screenshot payloads.
Screenshots retain the existing bounded PNG response shape, without caller-selected host files.

The private startup document requires actual paint, owned window and focus before input readiness.
Its loopback listener closes before ordinary action readiness. The matching HTTP contract and raw
HTTP/readiness tests live beside `BrowserStartupPage` and its shared request codec.

Accepted GUI work retains its original command ID, payload hash and journal receipt. Cancellation
can leave partial effects. Native child close is required before terminal settlement; a missing
close latches unavailable and leaves delivery uncertain. Reconnect/status lookup recovers the same
original receipt rather than retyping. Backend handoff must retain pending-input holds until exact
terminal settlement. On profiles with `guiActivityVersion: 1`, unresolved workspace actions
can prevent takeover, and new Run actions on the workspace are refused while a human holds
control. On other desktop profiles, control governs GUI input. Taking control does not stop
existing shell processes or background work.

### Desktop viewing and takeover

The signed workload exposes encoded VP8 on a private display socket. The isolated supervisor owns the runner connection and the media publisher. A guest advertises its media capabilities during authenticated registration. The backend resolves the provider from the workspace's saved execution profile. Both operator-enrolled and Azure-provisioned machines use this path.

For HTTPS, the supervisor forwards encoded frames through the authenticated runner and the backend streams them to the owner. For LiveKit, the GAIA HTTP view holds an authorization lease. Its heartbeat renews a room-specific publisher lease through the authenticated runner. The supervisor publishes the existing VP8 stream directly into the private room for its expected subscriber. The project signing secret stays on the backend. Each viewing session has a new room and participant identities. Keyboard, pointer and AI screenshot APIs keep the same ownership and receipt rules with either provider. [Operator configuration and network setup](../deployment/azure/personal-computers.md#enable-livekit-on-selected-computers)

A compatible signed supervisor can attach evidence of a completed wheel action to its ordinary response. It signs the exact command identity, payload hash, result and workspace binding after the protected journal sync. The relay first learns the public key through the protected status route and checks the currently registered private runner connection when consuming the proof. A successful check can settle the original wheel and admit the next input under its own authorization. With an older guest, a missing or invalid proof, or a different connection, the relay reads the original journal entry and keeps the hold until the outcome is known.

## Egress and shutdown

Firefox's locked loopback proxy reaches the generation-bound private Unix relay. The trusted
supervisor checks protected hostname/public IPv4 policy, rejects control-peer/private/metadata
addresses and obtains a current per-flow runner permit before one numeric HTTPS connection.
The workload has no direct external IP or DNS path. Firefox validates the site's own TLS certificate.

### Enable public browsing

For ordinary public websites, set `publicHttps` inside the operator-owned guest
`guiDelivery` configuration. Self-hosters using enrolled machines set it in the agent configuration.
Azure image publishers set it in the protected guest template before qualifying the image. For example,
the following members belong alongside the existing image pins and architecture.

```json
{
  "destinations": [],
  "publicHttps": {
    "excludedDomains": ["admin.example.com", "gaia.example.com"],
    "excludedIpv4": []
  }
}
```

Replace the examples with your deployment's hostnames and public administrative addresses.
Excluded domains cover their subdomains. At the network boundary, deny routes to internal and
management services, including any that use publicly routable address space. An Internet-enabled
workspace can send its files to external sites, including from programs that use its proxy. Choose
the offline or pinned policy for workloads that require restricted destinations.

With public browsing enabled, each new CONNECT to port 443 requires a current permit. The broker
resolves the absolute hostname, checks all returned IPv4 addresses, and connects to one checked
numeric address. Private and special-purpose addresses, Azure platform addresses, the control
peer and configured exclusions are refused. Existing pinned host entries still require their
approved addresses. IPv6, UDP/QUIC and arbitrary TCP ports remain outside this transport.
An installation can keep using its existing pinned or offline policy by omitting `publicHttps`.

Policy and image identity are bound to the workspace at creation. Test changes in a fresh workspace.
If Firefox reports “Secure Connection Failed” on every public site, check the workspace's original
egress policy first. A refused CONNECT can close before the browser sees a certificate.

Pre-tunnel FIN, cancellation, expiry and revocation prevent late forwarding. Established stream
half-close retains the response direction. Stop retains accepted sockets, writes and original
pending observations through settlement; it does not invent a terminal receipt or new authority.
