import { createHash, randomUUID } from "node:crypto";
import { inject, injectable, optional } from "inversify";
import { z } from "zod";
import {
  OAuthError, discoverAuthorizationServerMetadata, exchangeAuthorization, refreshAuthorization, registerClient, startAuthorization,
} from "@modelcontextprotocol/client";
import { isMcpUnauthorized, scopedFetch, validateEndpoint } from "@gaia-framework/mcp-runtime";
import type { McpSession } from "../client/McpClient.js";
import type { OAuthTokensSchema } from "@modelcontextprotocol/core";
import { personalOAuthProvider as provider } from "../../../../shared/integrations/personalMcpProviders.js";
import { SharedTypes } from "../../../../shared/di/types.js";
import { OAuthRefreshRejectedError, type OAuthTempStateStore, type OAuthTokenStore } from "../../../../shared/interfaces/OauthTokenStore.js";
import { ConfigService } from "@gaia-framework/config";
import { encrypt } from "../../../../shared/utils/crypto.js";
import { AppError } from "../../../../shared/types/errorTypes.js";
import type { McpServer } from "../../../domain/models/mcp/index.js";
import CoreTypes from "../../di/types.js";
import { McpClient } from "../client/McpClient.js";

import { receiveAppleMcpConsent, consumeAppleMcpReceipt } from "./AppleMcpConsent.js";
import type { AppleMcpProviderReturn } from "../../../../shared/interfaces/PersonalMcpAccounts.js";
import type { OAuthTempState } from "../../../../shared/domain/models/OAuthTempState.js";
import { UserMcpServers } from "./UserMcpServers.js";

const transportUrl = z.string().check(z.url()).refine(value => {
  const url = new URL(value);
  return (url.protocol === "https:" || url.protocol === "http:" && ["127.0.0.1", "[::1]"].includes(url.hostname)) && !url.username && !url.password && !url.hash;
});
const callbackUrl = z.string().check(z.url()).refine(value => {
  const url = new URL(value);
  return (url.protocol === "https:" || url.protocol === "http:" && ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname))
    && !url.username && !url.password && !url.hash && !url.search;
});
const mobileCallback = callbackUrl.refine(value => value.startsWith("https://"));
const nativeRedirectUris = z.object({
  "gaia-winui": z.string().regex(/^[a-z][a-z0-9-]*(?:\.[a-z0-9][a-z0-9-]*)+:\/oauth\/mcp\/callback$/).optional(),
  "gaia-android": mobileCallback.optional(),
  "gaia-ios": mobileCallback.optional(),
}).strict();

const personalServer = z.object({
  type: z.literal("http"), url: transportUrl, enabled: z.boolean(),
  authorization: z.object({
    mode: z.literal("user-oauth"), issuer: transportUrl, clientId: z.string().min(1).optional(),
    redirectUri: callbackUrl, scope: z.string().optional(), nativeRedirectUris: nativeRedirectUris.optional(),
  }).strict(),
  headers: z.never().optional(), env: z.never().optional(),
});
type Server = z.infer<typeof personalServer> & { id: string; accountId: string };

const reconnect = () => new AppError(409, "Connect this MCP server in Integrations.");


function tokenFields(raw: z.infer<typeof OAuthTokensSchema>) {
  if (raw.token_type.toLowerCase() !== "bearer") throw new AppError(502, "Unsupported MCP token type.");
  return {
    accessToken: raw.access_token, refreshToken: raw.refresh_token,
    expiresAt: raw.expires_in === undefined ? undefined : new Date(Date.now() + raw.expires_in * 1000),
    scopes: raw.scope?.split(" "),
  };
}

async function oauthOptions(server: Server, privateOrigins: string[], clientId = server.authorization.clientId ?? '') {
  const fetchOAuth = scopedFetch(server.authorization.issuer, privateOrigins);
  const issuer = server.authorization.issuer;
  const metadata = await discoverAuthorizationServerMetadata(issuer, { fetchFn: fetchOAuth });
  if (!metadata || metadata.issuer !== issuer || !transportUrl.safeParse(metadata.authorization_endpoint).success
    || !transportUrl.safeParse(metadata.token_endpoint).success) {
    throw new AppError(502, "Invalid MCP authorization server metadata.");
  }
  for (const endpoint of [metadata.authorization_endpoint, metadata.token_endpoint, metadata.registration_endpoint].filter((url): url is string => !!url)) {
    if (validateEndpoint(endpoint, privateOrigins).origin !== new URL(issuer).origin) throw new AppError(502, "MCP OAuth endpoint changed issuer origin.");
  }
  return { metadata, clientInformation: { client_id: clientId }, resource: new URL(server.url), fetchFn: fetchOAuth };
}

@injectable()
export class PersonalMcpConnections {
  private readonly registrations = new Map<string, Promise<string>>();
  private readonly servers = new Map<string, Server>();

  constructor(
    @inject(SharedTypes.OAuthTokenStore) private readonly tokens: OAuthTokenStore,
    @inject(SharedTypes.OAuthTempStateStore) private readonly states: OAuthTempStateStore,
    @inject(CoreTypes.McpClient) private readonly mcp: McpClient,
    @inject(CoreTypes.ConfigService) private readonly config: ConfigService,
    @inject(UserMcpServers) @optional() readonly custom?: UserMcpServers,
  ) {}

  register(id: string, entry: McpServer): void {
    const parsed = personalServer.safeParse(entry);
    if (!parsed.success || !/^[a-zA-Z0-9_-]{1,40}$/.test(id)) throw new Error("Invalid personal MCP server configuration");
    const server = parsed.data;
    // Adding native callback registrations must preserve grants created in the web app.
    const { nativeRedirectUris: _callbacks, ...grantConfiguration } = server.authorization;
    const accountId = createHash("sha256").update(JSON.stringify([id, server.url, grantConfiguration])).digest("hex");
    this.servers.set(id, { ...server, id, accountId });
  }

  ids() { return Array.from(this.servers.keys()); }

  clear() {
    this.servers.clear();
    this.registrations.clear();
  }

  private server(id: string) {
    const server = this.servers.get(id);
    if (!server) throw new AppError(404, "Unknown personal MCP server.");
    return server;
  }

  async list(userId: string) {
    if (!this.servers.size) return [];
    const credentials = await this.tokens.getTokens(userId, provider);
    const connected = new Set(credentials.filter(token => token.accessToken && !token.metadata?.reconnectRequired
      && (token.refreshToken || !token.expiresAt || token.expiresAt.getTime() > Date.now())).map(token => token.providerAccountId));
    return Array.from(this.servers.values(), server => ({ id: server.id, connected: connected.has(server.accountId) }));
  }

  private registerPublicClient(server: Server, options: Awaited<ReturnType<typeof oauthOptions>>, redirectUri: string) {
    const registrationKey = JSON.stringify([server.accountId, redirectUri]);
    const existing = this.registrations.get(registrationKey);
    if (existing) return existing;
    if (!transportUrl.safeParse(options.metadata.registration_endpoint).success) {
      throw new AppError(409, "This MCP server requires a registered OAuth client ID.");
    }
    const registration = registerClient(server.authorization.issuer, {
      ...options, clientMetadata: {
        client_name: "GAIA Framework", redirect_uris: [redirectUri],
        token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"],
      }, scope: server.authorization.scope,
    }).then(client => {
      if (client.client_secret) throw new AppError(502, "This MCP server requires a confidential OAuth client.");
      return client.client_id;
    }).catch(error => { this.registrations.delete(registrationKey); throw error; });
    this.registrations.set(registrationKey, registration);
    return registration;
  }

  private get encryptionKey(): Buffer {
    return Buffer.from(this.config.getString("integrations.oauthTokenEncryptionKey"), "hex");
  }

  async start(userId: string, id: string, gaiaClientId?: string, sessionId?: string) {
    const server = this.server(id);
    const { issuer, scope } = server.authorization;
    let redirectUri = server.authorization.redirectUri;
    if (gaiaClientId === "gaia-winui" || gaiaClientId === "gaia-android" || gaiaClientId === "gaia-ios") {
      const callback = server.authorization.nativeRedirectUris?.[gaiaClientId];
      if (!callback) throw new AppError(409, "This server has no provider callback configured for this app.");
      redirectUri = callback;
    }
    const hostedApple = gaiaClientId === "gaia-ios";
    if (hostedApple && (!sessionId || !new URL(redirectUri).pathname.endsWith("/integrations/mcp/native/ios/callback"))) {
      throw new AppError(409, "Configure the hosted iOS MCP callback for this deployment.");
    }
    const state = "mcp-" + randomUUID();
    const options = await oauthOptions(server, this.mcp.privateOrigins());
    options.clientInformation.client_id ||= await this.registerPublicClient(server, options, redirectUri);
    const { authorizationUrl, codeVerifier } = await startAuthorization(issuer, {
      ...options, redirectUrl: redirectUri, scope, state,
    });
    await this.states.createTempState(userId, state, {
      codeVerifier: hostedApple ? undefined : codeVerifier,
      expiresAt: Date.now() + 600_000,
      continuation: {
        redirectUri, accountId: server.accountId, clientId: options.clientInformation.client_id,
        ...(hostedApple ? { appleSessionId: sessionId, issuer, sealedVerifier: encrypt(codeVerifier, this.encryptionKey) } : {}),
      },
    });
    return { authorizationUrl: authorizationUrl.href, state };
  }

  async finish(userId: string, id: string, state: string, code: string, issuer: string) {
    const server = this.server(id);
    const invalid = () => new AppError(400, "Invalid or expired MCP authorization.");
    if (!state.startsWith("mcp-")) throw invalid();
    const pending = await this.states.getTempState(state);
    if (pending?.continuation?.appleSessionId || pending?.userId !== userId || pending.continuation?.accountId !== server.accountId
      || issuer !== server.authorization.issuer) throw invalid();
    const current = await this.states.consumeTempState(state);
    if (!current?.codeVerifier || current.userId !== userId || current.continuation?.accountId !== server.accountId) throw invalid();
    await this.exchange(userId, server, current, code, issuer);
  }

  appleReturn(input: AppleMcpProviderReturn) { return receiveAppleMcpConsent(this.states, input, this.encryptionKey); }

  async redeemApple(userId: string, id: string, sessionId: string, state: string, receipt: string) {
    const server = this.server(id);
    const current = await consumeAppleMcpReceipt(this.states, userId, server.accountId, sessionId, state, receipt, this.encryptionKey);
    if (current.continuation?.denied === true) return "denied" as const;
    const code = current.continuation?.code;
    if (typeof code !== "string" || current.continuation?.redirectUri !== server.authorization.nativeRedirectUris?.["gaia-ios"]) {
      throw new AppError(400, "The provider did not complete MCP authorization.");
    }
    await this.exchange(userId, server, current, code, server.authorization.issuer);
    return "connected" as const;
  }

  private async exchange(userId: string, server: Server, current: OAuthTempState, code: string, issuer: string) {
    const invalid = () => new AppError(400, "Invalid or expired MCP authorization.");
    const clientId = current.continuation?.clientId;
    if (typeof clientId !== "string" || !clientId || !current.codeVerifier) throw invalid();
    const redirectUri = current.continuation?.redirectUri ?? server.authorization.redirectUri;
    if (typeof redirectUri !== "string" || ![server.authorization.redirectUri, ...Object.values(server.authorization.nativeRedirectUris ?? {})].includes(redirectUri)) throw invalid();
    const raw = await exchangeAuthorization(server.authorization.issuer, {
      ...await oauthOptions(server, this.mcp.privateOrigins(), clientId), authorizationCode: code,
      iss: issuer, codeVerifier: current.codeVerifier, redirectUri,
    });
    await this.tokens.storeTokens(userId, provider, server.accountId, server.id, { ...tokenFields(raw), metadata: { clientId } }, true);
  }

  async disconnect(userId: string, id: string) {
    await this.tokens.deleteTokens(userId, provider, this.server(id).accountId);
  }

  private async credential(userId: string, server: Server) {
    let [credential] = await this.tokens.getTokens(userId, provider, server.accountId);
    if (!credential?.accessToken || credential.metadata?.reconnectRequired) throw reconnect();
    const remainingMs = credential.expiresAt ? credential.expiresAt.getTime() - Date.now() : Infinity;
    if (!credential.refreshToken && remainingMs <= 0) throw reconnect();
    if (credential.refreshToken && remainingMs <= 5_000) {
      credential = await this.tokens.refreshCredential(credential, async current => {
        if (!current.refreshToken) throw reconnect();
        try {
          const refreshed = tokenFields(await refreshAuthorization(server.authorization.issuer, {
            ...await oauthOptions(server, this.mcp.privateOrigins(), current.metadata?.clientId), refreshToken: current.refreshToken,
          }));
          return { ...refreshed, expiresAt: refreshed.expiresAt ?? null };
        } catch (error) {
          if (error instanceof OAuthError && error.code === "invalid_grant") throw new OAuthRefreshRejectedError("invalid_grant");
          throw new AppError(502, "The MCP provider could not refresh this connection.");
        }
      }).catch((error: unknown) => {
        if (error instanceof OAuthRefreshRejectedError) throw reconnect();
        throw error;
      });
    }
    if (!credential.accessToken) throw reconnect();
    return credential;
  }

  async withClient<T>(userId: string, id: string, action: (client: McpSession) => Promise<T>) {
    const server = this.server(id);
    const credential = await this.credential(userId, server);
    let client: McpSession | undefined;
    try {
      client = await this.mcp.connect(id, {
        type: "http", enabled: true, url: server.url, authorization: server.authorization,
        headers: { Authorization: `Bearer ${credential.accessToken}` },
      }, userId);
      return await action(client);
    } catch (error) {
      if (isMcpUnauthorized(error)) {
        await this.tokens.markReconnectRequired(credential, "resource_unauthorized");
        throw reconnect();
      }
      throw new AppError(502, "The personal MCP server could not complete this request.");
    } finally {
      if (client) await this.mcp.closePersonalSession(client).catch(() => undefined);
    }
  }
}
