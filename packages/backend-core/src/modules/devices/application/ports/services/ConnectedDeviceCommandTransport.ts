import type { ConnectedDeviceActionInvokeRequest } from "../../../../../shared/application/services/devices/ConnectedDeviceActionsService.js";
import type { ConnectedDeviceTransport } from "../../../domain/entities/ConnectedDevice.js";

export interface ConnectedDeviceCommandTransport {
  readonly transport: ConnectedDeviceTransport;
  invoke<T = unknown>(userId: string, request: ConnectedDeviceActionInvokeRequest): Promise<T>;
  cancel?(input: { userId: string; deviceId: string; commandId: string }): Promise<void>;
}

export class ConnectedDeviceTransportRegistry {
  private readonly commandTransports = new Map<ConnectedDeviceTransport, ConnectedDeviceCommandTransport>();

  registerCommandTransport(transport: ConnectedDeviceCommandTransport): void {
    if (this.commandTransports.has(transport.transport)) {
      throw new Error(`Connected-device transport is already registered: ${transport.transport}`);
    }
    this.commandTransports.set(transport.transport, transport);
  }

  commandTransport(kind: ConnectedDeviceTransport): ConnectedDeviceCommandTransport {
    const transport = this.commandTransports.get(kind);
    if (!transport) {
      throw new Error(`Connected-device command transport is unavailable: ${kind}`);
    }
    return transport;
  }
}
