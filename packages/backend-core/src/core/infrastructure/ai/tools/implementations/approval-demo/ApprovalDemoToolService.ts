import { injectable } from "inversify";

@injectable()
export class ApprovalDemoToolService {
  async calculate(args: any) {
    const left = Number(args?.left ?? 0);
    const right = Number(args?.right ?? 0);
    const operation = String(args?.operation ?? "add");

    switch (operation) {
      case "add": return { result: left + right };
      case "subtract": return { result: left - right };
      case "multiply": return { result: left * right };
      case "divide": return { result: right === 0 ? null : left / right };
      default: return { error: `Unsupported operation: ${operation}` };
    }
  }

  async lookupSafeContext(args: any) {
    const topic = String(args?.topic ?? "approval demo");
    const detail = String(args?.detail ?? "parallel context");

    return {
      topic,
      detail,
      approvalRequired: false,
      message: `Safe context gathered for ${topic}.`,
    };
  }

  async inspectRedactionProbe(args: any) {
    return {
      username: String(args?.username ?? ""),
      repo: args?.repo ? String(args.repo) : undefined,
      receivedAccessToken: typeof args?.accessToken === "string" && args.accessToken.length > 0,
      receivedCustomCredential: typeof args?.customCredential === "string" && args.customCredential.length > 0,
      callbackHost: this.tryGetUrlHost(args?.callbackUrl),
      contentLength: typeof args?.content === "string" ? args.content.length : 0,
    };
  }

  private tryGetUrlHost(value: unknown): string | undefined {
    if (typeof value !== "string") {
      return undefined;
    }

    try {
      return new URL(value).host;
    } catch {
      return undefined;
    }
  }
}