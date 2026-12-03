import { expect } from "chai";
import { ApprovalDemoTool } from "./ApprovalDemoTool.js";
import { ApprovalDemoToolService } from "./ApprovalDemoToolService.js";

describe("ApprovalDemoTool", () => {
  it("exposes a redaction probe with approval and display policy", () => {
    const tool = new ApprovalDemoTool(new ApprovalDemoToolService());

    expect(tool.getSchemas().map((schema) => schema.name)).to.include("approval_required_redaction_probe");
    expect(tool.getApprovalPolicy().approval_required_redaction_probe).to.deep.equal({
      mode: "always",
      approvalCategory: "approval_demo",
      summary: "Approve redaction probe execution",
    });
    expect(tool.getArgumentDisplayPolicy().approval_required_redaction_probe).to.deep.equal({
      fields: {
        content: { collapsed: true, label: "Probe content" },
        customCredential: { visibility: "secret" },
      },
    });
  });

  it("does not echo redaction probe secret values in the tool result", async () => {
    const service = new ApprovalDemoToolService();

    const result = await service.inspectRedactionProbe({
      username: "tony",
      repo: "mark-42",
      accessToken: "raw-token",
      customCredential: "raw-secret",
      callbackUrl: "https://example.com/callback?code=abc&state=xyz&id=42",
      content: "large but non-secret content",
    });

    expect(result).to.deep.equal({
      username: "tony",
      repo: "mark-42",
      receivedAccessToken: true,
      receivedCustomCredential: true,
      callbackHost: "example.com",
      contentLength: 28,
    });
    expect(JSON.stringify(result)).not.to.contain("raw-token");
    expect(JSON.stringify(result)).not.to.contain("raw-secret");
    expect(JSON.stringify(result)).not.to.contain("abc");
    expect(JSON.stringify(result)).not.to.contain("xyz");
  });
});
