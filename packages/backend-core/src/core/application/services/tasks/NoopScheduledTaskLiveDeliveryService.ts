import { injectable } from "inversify";
import {
  ScheduledTaskLiveDeliveryRequest,
  ScheduledTaskLiveDeliveryResult,
  ScheduledTaskLiveDeliveryService,
} from "../../../domain/ports/services/scheduling/ScheduledTaskLiveDeliveryService.js";

@injectable()
export class NoopScheduledTaskLiveDeliveryService implements ScheduledTaskLiveDeliveryService {
  async deliver(_request: ScheduledTaskLiveDeliveryRequest): Promise<ScheduledTaskLiveDeliveryResult> {
    return {
      delivered: false,
      outcome: 'skipped',
      skippedReason: "No live delivery adapter is registered",
    };
  }
}
