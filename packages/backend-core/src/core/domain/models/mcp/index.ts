/**
 * Configuration for MCP servers used by the Gaia backend.
 * Maps server names to their respective configuration objects.
 */
export interface McpServersConfig {
  /**
   * If true, this config layer replaces any lower-priority defaults instead of merging.
   * Intended primarily for external consumers who want full control over MCP topology.
   */
  replaceDefaults?: boolean;
  servers: Record<string, McpServer>;
}

/**
 * Union type representing either a local (stdio) or remote (Streamable HTTP) MCP server configuration.
 */
export type McpServer = McpStdioServer | McpRemoteServer;

/**
 * Configuration for a local MCP server using stdio.
 */
export interface McpStdioServer {
  /** Specifies the server type as "stdio". */
  type: "stdio";
  /** Whether the server is enabled. */
  enabled: boolean;
  /** Command to start the server process. */
  command: string;
  /** Arguments to pass to the server process. */
  args: string[];
  /** Optional environment variables for the server process. */
  env?: Record<string, string>;
}

/**
 * Configuration for a remote MCP server using Streamable HTTP.
 */
export interface McpRemoteServer {
  /** Specifies the server type as Streamable HTTP. */
  type: "http";
  /** Whether the server is enabled. */
  enabled: boolean;
  /** URL of the remote server. */
  url: string;
  /** Optional environment variables for the remote server. */
  env?: Record<string, string>;
  /** Operator-registered public OAuth client for personal Streamable HTTP connections. */
  authorization?: {
    mode: "user-oauth";
    issuer: string;
    clientId?: string;
    redirectUri: string;
    nativeRedirectUris?: Partial<Record<"gaia-winui" | "gaia-android" | "gaia-ios", string>>;
    scope?: string;
  };
  /** Optional HTTP headers for the remote server. */
  headers?: Record<string, string>;
}