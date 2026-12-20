import { BaseTool } from "./BaseTool.js";
import { ToolSpec, ToolFunctionSpec } from "./ToolSpec.js";

export class SpecTool extends BaseTool {
  id: string;
  description: string;

  constructor(private readonly spec: ToolSpec) {
    super();
    this.id = spec.id;
    this.description = spec.description;
  }

  get voiceResource() { return this.spec.voiceResource; }
  get requiresExplicitSelection() { return this.spec.requiresExplicitSelection; }

  getFunctions(): ToolFunctionSpec[] {
    return this.spec.functions;
  }

  getEnabledOverride(): boolean | undefined {
    if (typeof this.spec.isEnabled === "function") {
      return this.spec.isEnabled();
    }
    if (typeof this.spec.isEnabled === "boolean") {
      return this.spec.isEnabled;
    }

    return undefined;
  }
}
