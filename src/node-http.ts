#!/usr/bin/env node
import { createServer as createNodeServer } from "node:http";
import { Readable } from "node:stream";
import { loadHttpSecret } from "./config.js";
import { createHttpHandler } from "./http.js";

/** Runs the web-standard handler on plain Node, for local use or any container host. */
const handler = createHttpHandler();
const port = Number(process.env.PORT ?? 3000);
// Loopback by default; set HOST=0.0.0.0 to accept connections from other machines.
const host = process.env.HOST ?? "127.0.0.1";

if (!loadHttpSecret(process.env)) {
  console.error("MCP_AUTH_TOKEN is not set. Refusing to start an unprotected server. Generate one with: openssl rand -hex 32");
  process.exit(1);
}

const nodeServer = createNodeServer(async (req, res) => {
  try {
    const headers = new Headers();
    for (const [key, value] of Object.entries(req.headers)) {
      if (Array.isArray(value)) value.forEach((entry) => headers.append(key, entry));
      else if (value !== undefined) headers.set(key, value);
    }
    const hasBody = req.method !== "GET" && req.method !== "HEAD";
    const request = new Request(`http://${req.headers.host ?? `${host}:${port}`}${req.url ?? "/"}`, {
      method: req.method,
      headers,
      body: hasBody ? (Readable.toWeb(req) as ReadableStream<Uint8Array>) : undefined,
      // Required by Node when streaming a request body.
      ...(hasBody ? { duplex: "half" } : {}),
    } as RequestInit);

    const response = await handler(request, process.env);
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch {
    if (!res.headersSent) res.writeHead(500, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "Internal server error." }));
  }
});

nodeServer.listen(port, host, () => {
  console.error(`canvas-claude-connector listening on http://${host}:${port}/mcp`);
});
