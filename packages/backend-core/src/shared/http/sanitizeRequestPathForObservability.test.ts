import { expect } from "chai";
import { sanitizeRequestPathForObservability } from "./sanitizeRequestPathForObservability.js";

describe("sanitizeRequestPathForObservability", () => {
  it("redacts filesystem media capability tokens", () => {
    expect(sanitizeRequestPathForObservability("/api/v1/media/content/signed-secret-token"))
      .to.equal("/api/v1/media/content/:token");
    expect(sanitizeRequestPathForObservability("/api/v1/media/content/signed-secret-token?download=1"))
      .to.equal("/api/v1/media/content/:token?download=1");
  });

  it("keeps only the hosted MCP callback path in diagnostics", () => {
    const path = "/custom/api/integrations/mcp/native/ios/callback";
    expect(sanitizeRequestPathForObservability(path + "?code=private&state=private")).to.equal(path);
  });

  it("leaves ordinary media and API paths unchanged", () => {
    expect(sanitizeRequestPathForObservability("/api/v1/media/media-1"))
      .to.equal("/api/v1/media/media-1");
    expect(sanitizeRequestPathForObservability("/health/ready"))
      .to.equal("/health/ready");
  });

  it('redacts accepted case variants without changing the surrounding path', () => {
    for (const provider of ['Google', 'MICROSOFT']) {
      expect(sanitizeRequestPathForObservability(`/api/v1/INTEGRATIONS/${provider}/OAuth/Callback?code=private&state=private#private`))
        .to.equal(`/api/v1/INTEGRATIONS/${provider}/OAuth/Callback`);

      for (const downloads of ['downloads', 'DOWNLOADS']) {
        expect(sanitizeRequestPathForObservability(`/api/v1/integrations/${provider}/${downloads}/private-reference?download=1`))
          .to.equal(`/api/v1/integrations/${provider}/${downloads}/:reference`);
      }
    }

    expect(sanitizeRequestPathForObservability('/api/v1/MEDIA/Content/private-token'))
      .to.equal('/api/v1/MEDIA/Content/:token');
  });

  it('removes both integration callbacks credentials and download references from diagnostics', () => {
    for (const provider of ['google', 'microsoft']) {
      expect(sanitizeRequestPathForObservability(`/api/v1/integrations/${provider}/oauth/callback?code=private&state=private`))
        .to.equal(`/api/v1/integrations/${provider}/oauth/callback`);
      expect(sanitizeRequestPathForObservability(`/api/v1/integrations/${provider}/downloads/private?download=1`))
        .to.equal(`/api/v1/integrations/${provider}/downloads/:reference`);
    }

    expect(sanitizeRequestPathForObservability('/api/v1/tasks?limit=10')).to.equal('/api/v1/tasks?limit=10');
  });

  it('redacts the provider reference while preserving a custom API prefix', () => {
    for (const prefix of ['/downloads/v1', '/integrations/google/downloads/prefix']) {
      for (const provider of ['Google', 'MICROSOFT']) {
        for (const trailing of ['', '/']) {
          const route = `${prefix}/INTEGRATIONS/${provider}/DOWNLOADS/`;

          expect(sanitizeRequestPathForObservability(`${route}private-reference${trailing}?private=query#private`))
            .to.equal(`${route}:reference${trailing}`);
        }
      }
    }
  });
});
