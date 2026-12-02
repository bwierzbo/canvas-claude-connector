#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ConfigError, loadCanvasConfig } from "./config.js";
import { createServer } from "./server.js";

async function main(): Promise<void> {
  const config = loadCanvasConfig(process.env);
  const server = createServer({ baseUrl: config.baseUrl, auth: config.apiToken, timeZone: config.timeZone });
  await server.connect(new StdioServerTransport());
  // stdout carries the MCP protocol; diagnostics must go to stderr. The token is never printed.
  console.error(`canvas-claude-connector running on stdio for ${new URL(config.baseUrl).host}`);
}

main().catch((error: unknown) => {
  console.error(error instanceof ConfigError ? error.message : `Failed to start: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
