import { expect } from "chai";
import {
  createAndroidIntegrationResultUri,
  isAllowedIntegrationReturnUri,
  isAllowedRedirectUri,
} from "./index.js";

describe("isAllowedRedirectUri", () => {
  it("returns true for exact http match (host, port, path)", () => {
    const allowed = ["http://example.com/callback"];
    expect(isAllowedRedirectUri("http://example.com/callback", allowed)).to.equal(true);
  });

  it("returns true for exact https match (host, port, path)", () => {
    const allowed = ["https://example.com/callback"];
    expect(isAllowedRedirectUri("https://example.com/callback", allowed)).to.equal(true);
  });

  it("returns false for different protocol", () => {
    const allowed = ["https://example.com/callback"];
    expect(isAllowedRedirectUri("http://example.com/callback", allowed)).to.equal(false);
  });

  it("returns false for different host", () => {
    const allowed = ["https://example.com/callback"];
    expect(isAllowedRedirectUri("https://evil.com/callback", allowed)).to.equal(false);
  });

  it("returns false for different path", () => {
    const allowed = ["https://example.com/callback"];
    expect(isAllowedRedirectUri("https://example.com/other", allowed)).to.equal(false);
  });

  it("returns true for https with default port", () => {
    const allowed = ["https://example.com:443/callback"];
    expect(isAllowedRedirectUri("https://example.com/callback", allowed)).to.equal(true);
  });

  it("returns true for http with default port", () => {
    const allowed = ["http://example.com:80/callback"];
    expect(isAllowedRedirectUri("http://example.com/callback", allowed)).to.equal(true);
  });

  it("returns false for different port", () => {
    const allowed = ["https://example.com:444/callback"];
    expect(isAllowedRedirectUri("https://example.com/callback", allowed)).to.equal(false);
  });

  it("returns true for custom scheme with host", () => {
    const allowed = ["myapp://host"];
    expect(isAllowedRedirectUri("myapp://host", allowed)).to.equal(true);
  });

  it("returns false for custom scheme with different host", () => {
    const allowed = ["myapp://host"];
    expect(isAllowedRedirectUri("myapp://otherhost", allowed)).to.equal(false);
  });

  it("returns true for custom scheme without host", () => {
    const allowed = ["myapp://"];
    expect(isAllowedRedirectUri("myapp://anything", allowed)).to.equal(true);
  });

  it("returns false for invalid redirectUri", () => {
    const allowed = ["https://example.com/callback"];
    expect(isAllowedRedirectUri("not a url", allowed)).to.equal(false);
  });

  it("returns false for invalid allowedUrl", () => {
    const allowed = ["not a url"];
    expect(isAllowedRedirectUri("https://example.com/callback", allowed)).to.equal(false);
  });

  it("returns true if any allowedUrl matches", () => {
    const allowed = [
      "https://example.com/callback",
      "https://other.com/callback"
    ];
    expect(isAllowedRedirectUri("https://other.com/callback", allowed)).to.equal(true);
  });

  it("returns false if none of the allowedUrls match", () => {
    const allowed = [
      "https://example.com/callback",
      "https://other.com/callback"
    ];
    expect(isAllowedRedirectUri("https://nope.com/callback", allowed)).to.equal(false);
  });

  it("returns true for custom scheme with path and no host in allowed", () => {
    const allowed = ["gaia://"];
    expect(isAllowedRedirectUri("gaia://some/path", allowed)).to.equal(true);
  });

  it("returns false for http with matching host but different path", () => {
    const allowed = ["http://example.com/callback"];
    expect(isAllowedRedirectUri("http://example.com/other", allowed)).to.equal(false);
  });

  it("returns false for https with matching host and path but different port", () => {
    const allowed = ["https://example.com:444/callback"];
    expect(isAllowedRedirectUri("https://example.com/callback", allowed)).to.equal(false);
  });
});

describe('isAllowedIntegrationReturnUri', () => {
  const oauthRedirects = ['https://app.example.test/oauth/native/android/callback'];

  it('accepts only the exact Android integration App Link derived from OAuth configuration', () => {
    expect(isAllowedIntegrationReturnUri(
      'https://app.example.test/integrations/native/android/callback',
      [],
      oauthRedirects,
    )).to.equal(true);
    expect(isAllowedIntegrationReturnUri(
      'https://app.example.test/integrations/native/android/callback?next=evil',
      [],
      oauthRedirects,
    )).to.equal(false);
    expect(isAllowedIntegrationReturnUri(
      'https://evil.example/integrations/native/android/callback',
      [],
      oauthRedirects,
    )).to.equal(false);
  });

  it('preserves existing frontend redirect policy', () => {
    expect(isAllowedIntegrationReturnUri(
      'https://app.example.test/settings/integrations',
      ['https://app.example.test/settings/integrations'],
      oauthRedirects,
    )).to.equal(true);
  });

  it('adds a bounded completion result only to the exact Android return', () => {
    expect(createAndroidIntegrationResultUri(
      'https://app.example.test/integrations/native/android/callback',
      'github',
      oauthRedirects,
    )).to.equal(
      'https://app.example.test/integrations/native/android/callback?integrationProvider=github&integrationStatus=success',
    );
    expect(createAndroidIntegrationResultUri(
      'https://app.example.test/settings/integrations',
      'github',
      oauthRedirects,
    )).to.equal('https://app.example.test/settings/integrations');
  });
});
