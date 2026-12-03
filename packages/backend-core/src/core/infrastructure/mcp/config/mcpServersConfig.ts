import { McpServersConfig } from "../../../domain/models/mcp/index.js";

/**
 * Built-in MCP server defaults shipped with GAIA Framework.
 *
 * Intentionally empty by default, add servers via:
 * - `.gaia/mcp.json` (local dev; gitignored)
 * - `.gaia/mcp.{yaml|yml}` (local dev; gitignored)
 * - `options.mcpServers` (external package consumers)
 * 
 * Note: No "defaults" are strictly required since GAIA's MCP system is opt-in and dynamic, but this file serves as a convenient place to document and maintain any built-in servers we want to ship with GAIA itself.
 * For now, we are not shipping any built-in servers, but this can be expanded in the future as needed
 */
export const builtInMcpServers: McpServersConfig = {
  servers: {},
};