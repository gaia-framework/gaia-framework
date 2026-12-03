import { ModelService } from "../../../../core/domain/services/models/ModelService.js";
import { ConnectedDeviceRuleModelProvider } from "../../application/ports/services/ConnectedDeviceRuleModelProvider.js";

export class CoreConnectedDeviceRuleModelProvider implements ConnectedDeviceRuleModelProvider {
  constructor(private readonly getModelService: () => ModelService) {}

  getDefaultConversationModel(): string {
    return this.getModelService().getDefaultModel();
  }
}
