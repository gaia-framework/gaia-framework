import { ConnectedDeviceAppService } from "../../application/services/ConnectedDeviceAppService.js";
import { ConnectedDeviceActionInvokeRequest, ConnectedDeviceActionsService } from "../../../../shared/application/services/devices/ConnectedDeviceActionsService.js";
import { ConnectedDeviceTransportRegistry } from "../../application/ports/services/ConnectedDeviceCommandTransport.js";

export class CompositeConnectedDeviceActionsService implements ConnectedDeviceActionsService {
  constructor(
    private readonly getConnectedDeviceAppService: () => ConnectedDeviceAppService,
    private readonly transports: ConnectedDeviceTransportRegistry,
  ) {}

  async invoke<T = unknown>(userId: string, request: ConnectedDeviceActionInvokeRequest): Promise<T> {
    const appService = this.getConnectedDeviceAppService();
    let targetedRequest = request;
    if (!request.deviceId) {
      const session = await appService.resolveInvocationSession({
        userId,
        action: request.action,
      });
      if (!session?.deviceId) {
        return this.transports.commandTransport("local_agent_websocket").invoke<T>(userId, request);
      }
      targetedRequest = { ...request, deviceId: session.deviceId };
    }

    const device = await appService.getDevice(userId, targetedRequest.deviceId!);
    await appService.assertDeviceActionAvailable(userId, targetedRequest.deviceId!, request.action);
    return this.transports.commandTransport(device.transport ?? "local_agent_websocket").invoke<T>(userId, targetedRequest);
  }

}
