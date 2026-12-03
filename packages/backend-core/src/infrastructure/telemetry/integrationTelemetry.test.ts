import { expect } from "chai";
import type { Span } from "@opentelemetry/api";
import type { IncomingMessage } from "node:http";
import {
  integrationAutoInstrumentationConfig,
  integrationTelemetryAttributes,
  integrationTelemetryUrl,
} from "./integrationTelemetry.js";

describe("Integration HTTP telemetry privacy", () => {
  it("redacts Express-accepted route casing through HTTP and fetch instrumentation hooks", () => {
    const config = integrationAutoInstrumentationConfig();
    const http = config["@opentelemetry/instrumentation-http"]!;
    const undici = config["@opentelemetry/instrumentation-undici"]!;

    for (const provider of ["Google", "MICROSOFT"]) {
      for (const downloads of ["downloads", "DOWNLOADS"]) {
        for (const prefix of ["/api/v1", "/downloads/v1", "/integrations/google/downloads/prefix"]) {
          const path = `${prefix}/INTEGRATIONS/${provider}/${downloads}/private-reference?private=query`;
          const expected = `${prefix}/INTEGRATIONS/${provider}/${downloads}/:reference`;
          const attributes: Record<string, unknown> = {};
          const span = { setAttributes: (value: Record<string, unknown>) => Object.assign(attributes, value) } as unknown as Span;

          http.requestHook!(span, { url: path, headers: { host: "localhost:4001" } } as IncomingMessage);
          const fetchAttributes = undici.startSpanHook!({
            origin: "http://localhost:4001", path,
          } as Parameters<NonNullable<typeof undici.startSpanHook>>[0]);

          for (const result of [attributes, fetchAttributes]) {
            expect(result["url.path"]).to.equal(expected);
            expect(result["url.query"]).to.equal("");
            expect(JSON.stringify(result)).not.to.include("private-");
            expect(JSON.stringify(result)).not.to.include("private=query");
          }
        }
      }
    }
  });

  it("removes OAuth codes, state and owner download references for both providers", () => {
    for (const provider of ["google", "microsoft"]) {
      expect(
        integrationTelemetryUrl(
          `http://localhost:4001/api/v1/integrations/${provider}/oauth/callback?code=private-code&state=private-state`,
        ),
      ).to.equal(
        `http://localhost:4001/api/v1/integrations/${provider}/oauth/callback`,
      );
      expect(
        integrationTelemetryUrl(
          `/api/v1/integrations/${provider}/downloads/private-ref?token=private-token`,
        ),
      ).to.equal(`/api/v1/integrations/${provider}/downloads/:reference`);
    }
  });

  it("redacts provider resource identities, queries and signed content capabilities", () => {
    for (const value of [
      "https://graph.microsoft.com/v1.0/me/messages/private-mail-id?$search=private-subject",
      "https://www.googleapis.com/calendar/v3/calendars/private@example.test/events?q=private-title",
      "https://login.microsoftonline.com/common/oauth2/v2.0/token?client_secret=private-secret",
      "https://tenant.sharepoint.com/personal/private@example.test/private-path?tempauth=private-cache",
      "https://download.example.test/private-path?X-Goog-Signature=private-signature",
      "https://download.example.test/private-path?AUTHKEY=private-key",
    ]) {
      const safe = integrationTelemetryAttributes(value);

      expect(safe["url.path"]).to.equal("/:integration-resource");
      expect(safe["url.query"]).to.equal("");
      expect(JSON.stringify(safe)).not.to.include("private-");
      expect(JSON.stringify(safe)).not.to.include("private@");
    }
  });

  it("uses maintained HTTP and fetch instrumentation hooks without disabling tracing", () => {
    const config = integrationAutoInstrumentationConfig();
    const http = config["@opentelemetry/instrumentation-http"]!;
    const undici = config["@opentelemetry/instrumentation-undici"]!;
    const attributes: Record<string, unknown> = {};
    const span = {
      setAttributes: (value: Record<string, unknown>) =>
        Object.assign(attributes, value),
    } as unknown as Span;
    http.requestHook!(span, {
      url: "/api/v1/integrations/microsoft/oauth/callback?code=private-code",
      headers: { host: "localhost:4001" },
    } as IncomingMessage);

    expect(attributes["url.query"]).to.equal("");
    expect(JSON.stringify(attributes)).not.to.include("private-code");
    const fetchAttributes = undici.startSpanHook!({
      origin: "https://graph.microsoft.com",
      path: "/v1.0/me/messages?private=private-message",
    } as Parameters<NonNullable<typeof undici.startSpanHook>>[0]);

    expect(fetchAttributes["url.full"]).to.equal(
      "https://graph.microsoft.com/:integration-resource",
    );
    expect(http).not.to.have.property("enabled", false);
    expect(http.redactedQueryParams).to.include.members([
      "sig",
      "X-Amz-Security-Token",
      "code",
      "state",
      "tempauth",
    ]);
    expect(
      config["@opentelemetry/instrumentation-pg"]?.enhancedDatabaseReporting,
    ).to.equal(false);
  });

  it("preserves ordinary technical URLs and leaves application payloads outside this boundary", () => {
    const value = "https://api.example.test/health?version=3";

    expect(integrationTelemetryUrl(value)).to.equal(value);
    expect(integrationTelemetryAttributes(value)).to.deep.equal({});
    expect(
      integrationTelemetryUrl(
        "https://cdn.example.test/opaque-capability/file?opaque=value",
        true,
      ),
    ).to.equal("https://cdn.example.test/:integration-resource");
  });
});
