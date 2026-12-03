import { ConnectedDeviceActionsService } from "../../../../shared/application/services/devices/ConnectedDeviceActionsService.js";
import { ConnectedDeviceRuleActionInvoker, ConnectedDeviceRuleActionInvokeRequest } from "../../application/ports/services/ConnectedDeviceRuleActionInvoker.js";

export class SharedConnectedDeviceRuleActionInvoker implements ConnectedDeviceRuleActionInvoker {
  constructor(
    private readonly getActionsService: () => ConnectedDeviceActionsService,
  ) {}

  invoke<T = unknown>(userId: string, request: ConnectedDeviceRuleActionInvokeRequest): Promise<T> {
    return this.getActionsService().invoke<T>(userId, request);
  }
}
