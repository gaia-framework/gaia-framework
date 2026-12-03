import { inject, injectable } from "inversify";
import { BaseTool } from "../../base/BaseTool.js";
import { ToolFunctionSpec } from "../../base/ToolSpec.js";
import { runtimeExecutorToolSchemas } from "./schemas.js";
import { RuntimeExecutorService } from "./RuntimeExecutorService.js";
import CoreTypes from "../../../../di/types.js";

@injectable()
export class RuntimeExecutorTool extends BaseTool {
  id: string = "runtimeExecutor";
  description: string = "Runtime Executor tool";

  constructor(
    @inject(CoreTypes.RuntimeExecutorService) private readonly runtimeExecutorService: RuntimeExecutorService,
  ) {
    super();
  }

  getFunctions(): ToolFunctionSpec[] {
    return [
      {
        schema: runtimeExecutorToolSchemas.execute_runtime,
        handler: (args: any, _userId: string, _conversationId, context) =>
          this.runtimeExecutorService.execute(args, context),
      },
    ];
  }
}
