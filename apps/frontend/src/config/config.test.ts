import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

it.each([["/", ""], ["/api/v1", "/api/v1"]])("joins browser auth routes at %s", async (mount, prefix) => {
  vi.stubEnv("VITE_API_BASE_URL", "https://api.example.test/");
  vi.stubEnv("VITE_API_BASE_PATH", mount);
  const { config } = await import("./config");
  const authorize = config.apiBaseUrl + config.apiBasePath + "/oauth/authorize";
  expect(authorize).toBe("https://api.example.test" + prefix + "/oauth/authorize");
  const { isAllowedAbsolutePostLoginRedirect } = await import("../utils/postLoginRedirect");
  expect(isAllowedAbsolutePostLoginRedirect(authorize)).toBe(true);
});
