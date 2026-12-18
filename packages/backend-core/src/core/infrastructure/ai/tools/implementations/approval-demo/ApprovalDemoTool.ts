import { inject, injectable } from "inversify";
import { BaseTool } from "../../base/BaseTool.js";
import { ToolFunctionSpec } from "../../base/ToolSpec.js";
import { ApprovalDemoToolService } from "./ApprovalDemoToolService.js";
import CoreTypes from "../../../../di/types.js";

@injectable()
export class ApprovalDemoTool extends BaseTool {
  id = "approval_demo";
  description = "Approval demo tool";

  constructor(
    @inject(CoreTypes.ApprovalDemoToolService)
    private readonly approvalDemoToolService: ApprovalDemoToolService,
  ) {
    super();
  }

  getFunctions(): ToolFunctionSpec[] {
    return [
      {
        schema: {
          name: "approval_required_calculator",
          description: "Performs a basic calculation after explicit user approval. Use this to test GAIA run approvals.",
          parameters: {
            type: "object",
            properties: {
              left: { type: "number", description: "The left operand." },
              right: { type: "number", description: "The right operand." },
              operation: {
                type: "string",
                enum: ["add", "subtract", "multiply", "divide"],
                description: "The arithmetic operation to perform.",
              },
            },
            required: ["left", "right", "operation"],
          },
        },
        approval: {
          mode: "always",
          approvalCategory: "approval_demo",
          summary: "Approve demo calculator execution",
        },
        voiceAnswerCoverage: 'The numeric result of the requested calculation.',
        voiceAnswer: value => {
          if (!value || typeof value !== 'object' || !('result' in value)
            || typeof value.result !== 'number' || !Number.isFinite(value.result)) return undefined;

          return `The result is ${value.result}.`;
        },
        handler: (args) => this.approvalDemoToolService.calculate(args),
      },
      {
        schema: {
          name: "approval_safe_context_lookup",
          description: "Returns safe context without approval. Use this together with approval_required_calculator to test parallel tool calls where only one call is gated.",
          parameters: {
            type: "object",
            properties: {
              topic: { type: "string", description: "The topic to gather safe context for." },
              detail: { type: "string", description: "The type of context to return." },
            },
            required: ["topic"],
          },
        },
        approval: {
          mode: "allow",
        },
        handler: (args) => this.approvalDemoToolService.lookupSafeContext(args),
      },
      {
        schema: {
          name: "approval_required_redaction_probe",
          description: "Requires approval and includes representative normal, secret, URL, and large text arguments for testing approval argument redaction.",
          parameters: {
            type: "object",
            properties: {
              username: { type: "string", description: "A normal visible username or account name." },
              repo: { type: "string", description: "A normal visible repository or resource name." },
              accessToken: { type: "string", description: "A token-like value that should be automatically redacted in approval display." },
              callbackUrl: { type: "string", description: "A URL containing secret query parameters such as code, sig, token, or state." },
              customCredential: { type: "string", description: "A custom secret field that is redacted by explicit tool display policy." },
              content: { type: "string", description: "Large non-secret content that should remain visible but be marked collapsed by display policy." },
            },
            required: ["username", "accessToken", "callbackUrl", "customCredential", "content"],
          },
        },
        approval: {
          mode: "always",
          approvalCategory: "approval_demo",
          summary: "Approve redaction probe execution",
        },
        argumentDisplay: {
          fields: {
            content: { collapsed: true, label: "Probe content" },
            customCredential: { visibility: "secret" },
          },
        },
        handler: (args) => this.approvalDemoToolService.inspectRedactionProbe(args),
      },
    ];
  }
}
