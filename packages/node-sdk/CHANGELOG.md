# @gaia-framework/node-sdk

## 2.8.3

### Patch Changes

- Updated dependencies [92604af]
- Updated dependencies [e437e5e]
  - @gaia-framework/core-sdk@2.13.0

## 2.8.3-rc.0

### Patch Changes

- Updated dependencies [92604af]
- Updated dependencies [e437e5e]
  - @gaia-framework/core-sdk@2.13.0-rc.0

## 2.8.2

### Patch Changes

- Updated dependencies [c821109]
- Updated dependencies [56af3e9]
  - @gaia-framework/core-sdk@2.12.0

## 2.8.2-rc.0

### Patch Changes

- Updated dependencies [c821109]
- Updated dependencies [56af3e9]
  - @gaia-framework/core-sdk@2.12.0-rc.0

## 2.8.1

### Patch Changes

- Updated dependencies [b878d82]
- Updated dependencies [b878d82]
- Updated dependencies [6c07394]
- Updated dependencies [f2bda57]
- Updated dependencies [b878d82]
  - @gaia-framework/core-sdk@2.11.0

## 2.8.1-rc.0

### Patch Changes

- Updated dependencies [b878d82]
- Updated dependencies [b878d82]
- Updated dependencies [6c07394]
- Updated dependencies [f2bda57]
- Updated dependencies [b878d82]
  - @gaia-framework/core-sdk@2.11.0-rc.0

## 2.8.0

### Minor Changes

- Add owner-scoped Computers and retained workspaces. The SDKs and CLI can select a Computer, inspect workspaces and hand a desktop between a Run and its owner. Enrolled VMs require durable execution for both explicit and default placement. The machine protocol carries authenticated execution and lifecycle messages.

  Computer inventory and inspection optionally explain blocked execution with `executionUnavailableReason`. Existing clients continue to receive the original availability flag.

  Deploy updated gateways and agents together. Ordinary management and native-capacity agents now negotiate their roles explicitly and use connection-bound session frames. Earlier unnegotiated agents must be updated to reconnect.

### Patch Changes

- Publish the standalone package for installation from the public npm registry.
- Updated dependencies
- Updated dependencies
- Updated dependencies
- Updated dependencies
- Updated dependencies
- Updated dependencies
- Updated dependencies
- Updated dependencies
- Updated dependencies
- Updated dependencies
- Updated dependencies
  - @gaia-framework/core-sdk@2.10.0
