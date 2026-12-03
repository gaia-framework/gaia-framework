import { inject, injectable } from "inversify";
import { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import { RunRecoveryService } from "../../../domain/services/runs/RunRecoveryService.js";
import CoreTypes from "../../di/types.js";

@injectable()
export class NoopRunRecoveryService implements RunRecoveryService {
  constructor(
    @inject(CoreTypes.LoggerService)
    private readonly loggerService: LoggerService,
  ) {}

  async recoverStaleRuns(): Promise<number> {
    this.loggerService.debug("[NoopRunRecoveryService] Recovery scan skipped because durable recovery is disabled for this mode");
    return 0;
  }
}
