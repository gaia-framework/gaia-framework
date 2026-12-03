import { describe, expect, it, vi } from "vitest";
import { getCliOAuthAuthorizeRequest, isAllowedAbsolutePostLoginRedirect } from "./postLoginRedirect";

describe("post-login redirects", () => {
  it("allows loopback CLI OAuth authorize redirects", () => {
    expect(isAllowedAbsolutePostLoginRedirect(
      "http://127.0.0.1:57134/api/v1/oauth/authorize?client_id=gaia-cli&response_type=code",
    )).toBe(true);
    expect(isAllowedAbsolutePostLoginRedirect(
      "http://localhost:3001/api/v1/oauth/authorize?client_id=gaia-cli&response_type=code",
    )).toBe(true);
  });

  it("accepts the root-mounted authorization endpoint after browser login", async () => {
    vi.stubEnv("VITE_API_BASE_URL", "https://api.example.test:8443/");
    vi.stubEnv("VITE_API_BASE_PATH", "/");
    vi.resetModules();
    try {
      const { config } = await import("../config/config");
      const { isAllowedAbsolutePostLoginRedirect } = await import("./postLoginRedirect");
      const authorize = `${config.apiBaseUrl}${config.apiBasePath}/oauth/authorize`;
      expect(authorize).toBe("https://api.example.test:8443/oauth/authorize");
      expect(isAllowedAbsolutePostLoginRedirect(authorize)).toBe(true);
      expect(isAllowedAbsolutePostLoginRedirect("https://api.example.test:8443//oauth/authorize")).toBe(false);
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });

  it("rejects non-authorize loopback redirects", () => {
    expect(isAllowedAbsolutePostLoginRedirect("http://127.0.0.1:57134/callback")).toBe(false);
  });

  it("rejects non-loopback absolute redirects", () => {
    expect(isAllowedAbsolutePostLoginRedirect("https://example.com/api/v1/oauth/authorize")).toBe(false);
  });

  it("reports missing OAuth state before navigating or completing the request", () => {
    expect(() => getCliOAuthAuthorizeRequest("http://localhost:3001/api/v1/oauth/authorize?client_id=gaia-cli"))
      .toThrow("missing its OAuth state");
  });

  it("extracts CLI OAuth authorize request parameters", () => {
    expect(getCliOAuthAuthorizeRequest(
      "http://localhost:3001/api/v1/oauth/authorize?client_id=gaia-cli&response_type=code&redirect_uri=http%3A%2F%2F127.0.0.1%3A51356%2Fcallback&code_challenge=challenge&code_challenge_method=S256&scope=cli&state=state",
    )).toEqual({
      client_id: "gaia-cli",
      response_type: "code",
      redirect_uri: "http://127.0.0.1:51356/callback",
      code_challenge: "challenge",
      code_challenge_method: "S256",
      scope: "cli",
      state: "state",
    });
  });

});
