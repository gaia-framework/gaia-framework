import { RunAppService } from "../../../../core/application/services/runs/RunAppService.js";
import {
  ConnectedDeviceRuleRunDispatcher,
  DispatchDeviceRuleRunInput,
  DispatchDeviceRuleRunResult,
} from "../../application/ports/services/ConnectedDeviceRuleRunDispatcher.js";

export class CoreConnectedDeviceRuleRunDispatcher implements ConnectedDeviceRuleRunDispatcher {
  constructor(private readonly getRunAppService: () => RunAppService) {}

  createRunFromDeviceRule(input: DispatchDeviceRuleRunInput): Promise<DispatchDeviceRuleRunResult> {
    return this.getRunAppService().createRun({
      userId: input.userId,
      conversationId: input.conversationId,
      content: input.content,
      instructions: input.instructions,
      origin: "device_rule",
      deviceEventWatcherId: input.deviceEventWatcherId,
      deviceEventId: input.deviceEventId,
    });
  }
}
