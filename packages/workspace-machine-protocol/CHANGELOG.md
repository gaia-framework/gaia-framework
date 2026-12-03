# @gaia-framework/workspace-machine-protocol

## 0.2.0

### Minor Changes

- Support hosted Azure Computers and owner-authorized live desktop sessions. Operators can configure HTTPS or LiveKit for streaming, and clients can select a Computer and take or return control.

  Allow owners to cancel a capacity-blocked hosted start while the Computer is unused and no Azure allocation exists.

  Advertise enabled execution profile IDs in the Computers inventory so clients can offer a picker when adding a Computer.
- Add owner-scoped Computers and retained workspaces. The SDKs and CLI can select a Computer, inspect workspaces and hand a desktop between a Run and its owner. Enrolled VMs require durable execution for both explicit and default placement. The machine protocol carries authenticated execution and lifecycle messages.

  Computer inventory and inspection optionally explain blocked execution with `executionUnavailableReason`. Existing clients continue to receive the original availability flag.

  Deploy updated gateways and agents together. Ordinary management and native-capacity agents now negotiate their roles explicitly and use connection-bound session frames. Earlier unnegotiated agents must be updated to reconnect.

### Patch Changes

- Publish the standalone package for installation from the public npm registry.
