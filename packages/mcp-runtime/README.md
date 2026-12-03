# @gaia-framework/mcp-runtime

Connect a Node.js application to a remote Model Context Protocol (MCP) server over Streamable HTTP. GAIA's backend and MCP gateway use this package to list tools, call tools, and validate gateway requests.

## Installation

```sh
yarn add @gaia-framework/mcp-runtime
```

## List tools

```js
import { connectRemote } from "@gaia-framework/mcp-runtime";

const session = await connectRemote("catalog", {
  type: "http",
  url: "https://mcp.example.com/mcp",
});

try {
  const { tools } = await session.listTools();
  console.log(tools.map(tool => tool.name));
} finally {
  await session.closePersonalSession();
}
```

Replace the example URL with your server's Streamable HTTP endpoint. Supply endpoint headers if the server requires authentication. Keep credentials on the server that opens the connection.

The package also exports TypeScript declarations, the `gatewayRequest` schema, and `gatewaySchemas()` for applications integrating the GAIA gateway protocol.
