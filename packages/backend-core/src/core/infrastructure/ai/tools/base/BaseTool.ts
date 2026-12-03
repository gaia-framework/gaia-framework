import { injectable } from "inversify";
import { Tool } from "./Tool.js";
import { FunctionToolSchema } from "../../../../domain/models/tools/schemas/FunctionToolSchema.js";
import { ToolApprovalPolicy } from "../../../../domain/services/runs/RunApprovalService.js";
import { ToolArgumentDisplayPolicy } from "../../../../domain/models/tools/ToolArgumentDisplay.js";
import { ToolFunctionSpec, type ToolResultDisplayProjector } from "./ToolSpec.js";
import type { ToolExecutionContext } from "../../../../domain/models/tools/ToolExecutionContext.js";

export type FunctionHandlerMapping = {
  [key: string]: (args: any, userId: string, conversationId?: string, context?: ToolExecutionContext) => Promise<any>;
};

@injectable()
export abstract class BaseTool implements Tool {
  abstract id: string;
  abstract description: string;

  getFunctions(): ToolFunctionSpec[] {
    return [];
  }

  getFunctionMappings(): FunctionHandlerMapping {
    return Object.fromEntries(
      this.getFunctions()
        .filter((fn) => this.isFunctionEnabled(fn))
        .map((fn) => [
          fn.schema.name,
          async (args: any, userId: string, conversationId?: string, context?: ToolExecutionContext) =>
            await Promise.resolve(context
              ? fn.handler(args, userId, conversationId, context)
              : fn.handler(args, userId, conversationId)),
        ]),
    );
  }

  getSchemas(): FunctionToolSchema[] {
    return this.getFunctions()
      .filter((fn) => this.isFunctionEnabled(fn))
      .map((fn) => fn.schema);
  }

  getApprovalPolicy(): Record<string, ToolApprovalPolicy> {
    return Object.fromEntries(
      this.getFunctions()
        .filter((fn) => this.isFunctionEnabled(fn))
        .filter((fn) => fn.approval)
        .map((fn) => [fn.schema.name, fn.approval as ToolApprovalPolicy]),
    );
  }

  getArgumentDisplayPolicy(): Record<string, ToolArgumentDisplayPolicy> {
    return Object.fromEntries(
      this.getFunctions()
        .filter((fn) => this.isFunctionEnabled(fn))
        .filter((fn) => fn.argumentDisplay)
        .map((fn) => [fn.schema.name, fn.argumentDisplay as ToolArgumentDisplayPolicy]),
    );
  }

  getResultDisplayProjectors(): Record<string, ToolResultDisplayProjector> {
    return Object.fromEntries(
      this.getFunctions()
        .filter(fn => fn.resultDisplay)
        .map(fn => [fn.schema.name, fn.resultDisplay as ToolResultDisplayProjector]),
    );
  }

  async handle(
    functionName: string,
    args: any,
    userId: string,
    conversationId?: string,
    context?: ToolExecutionContext,
  ): Promise<any> {
    const functionMappings: FunctionHandlerMapping = this.getFunctionMappings();
    const functionToCall = functionMappings[functionName];

    if (!functionToCall) {
      throw new Error(`Function ${functionName} is not supported by ${this.constructor.name}`);
    }

    return await functionToCall(args, userId, conversationId, context);
  }

  private isFunctionEnabled(fn: ToolFunctionSpec): boolean {
    if (typeof fn.isEnabled === "function") {
      return fn.isEnabled();
    }

    if (typeof fn.isEnabled === "boolean") {
      return fn.isEnabled;
    }

    return true;
  }
}
