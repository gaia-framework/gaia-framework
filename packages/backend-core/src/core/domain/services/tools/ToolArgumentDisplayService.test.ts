import { expect } from "chai";
import { ToolArgumentDisplayService } from "./ToolArgumentDisplayService.js";

describe("ToolArgumentDisplayService", () => {
  it("shows normal arguments while masking secret-looking fields", () => {
    const service = new ToolArgumentDisplayService();

    const display = service.buildDisplayArguments({
      rawArguments: {
        username: "tony",
        owner: "stark-industries",
        repo: "mark-42",
        deviceId: "spotify-device-1",
        accessToken: "ghp_secret",
        nested: {
          api_key: "secret-key",
        },
      },
    });

    expect(display.value).to.deep.equal({
      username: "tony",
      owner: "stark-industries",
      repo: "mark-42",
      deviceId: "spotify-device-1",
      accessToken: "[REDACTED]",
      nested: {
        api_key: "[REDACTED]",
      },
    });
    expect(display.redactions).to.deep.include({ path: "$.accessToken", reason: "secret_field" });
    expect(display.redactions).to.deep.include({ path: "$.nested.api_key", reason: "secret_field" });
  });

  it("redacts secret URL query and hash parameters", () => {
    const service = new ToolArgumentDisplayService();

    const display = service.buildDisplayArguments({
      rawArguments: {
        url: "https://example.com/callback?code=abc&state=xyz&id=42#access_token=secret&view=ok",
      },
    });

    expect(display.value).to.deep.equal({
      url: "https://example.com/callback?code=%5BREDACTED%5D&state=%5BREDACTED%5D&id=42#access_token=%5BREDACTED%5D&view=ok",
    });
    expect(display.redactions).to.deep.equal([
      { path: "$.url", reason: "secret_url_param" },
    ]);
  });

  it("preserves ordinary content and URLs exactly when no secrets need redaction", () => {
    const service = new ToolArgumentDisplayService();
    const rawArguments = {
      subject: "GAIA-SYNTHETIC-MS: Approved Subject",
      body: "GAIA-SYNTHETIC-MS: First line\nSecond line with Mixed CASE.",
      recurrence: ["RRULE:FREQ=DAILY;COUNT=3"],
      links: ["HTTPS://Example.COM:443/path?view=%7e#Section", "mailto:User@Example.COM"],
    };

    const display = service.buildDisplayArguments({ rawArguments });

    expect(display.value).to.deep.equal(rawArguments);
    expect(display.redactions).to.deep.equal([]);
  });

  it("applies tool display policy for secrets and collapsed fields", () => {
    const service = new ToolArgumentDisplayService();

    const display = service.buildDisplayArguments({
      rawArguments: {
        content: "long file content",
        ordinary: "visible",
        customCredential: "hide-me",
      },
      displayPolicy: {
        fields: {
          content: { collapsed: true, label: "File content" },
          customCredential: { visibility: "secret" },
        },
      },
    });

    expect(display.value).to.deep.equal({
      content: "long file content",
      ordinary: "visible",
      customCredential: "[REDACTED]",
    });
    expect(display.collapsed).to.deep.equal([
      { path: "$.content", label: "File content", reason: "tool_display_policy" },
    ]);
    expect(display.redactions).to.deep.equal([
      { path: "$.customCredential", reason: "tool_display_policy" },
    ]);
  });
});
