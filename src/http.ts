import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import type { CanvasAuth } from "./canvas/auth.js";
import { ConfigError, loadCanvasConfig, loadHttpSecret, type EnvSource } from "./config.js";
import { createServer } from "./server.js";
import { SERVER_NAME, SERVER_VERSION } from "./version.js";

/** The Canvas identity a request acts as. */
export interface CanvasCredentials {
  baseUrl: string;
  auth: CanvasAuth | string;
  timeZone?: string;
}

/**
 * Decides whether a request may use the server and which Canvas account it acts as.
 * Return a Response to reject the request.
 *
 * The default ({@link sharedSecretAuthenticator}) checks one per-deployment bearer secret and
 * uses the Canvas token from the environment: one deployment serves one student.
 * This is the seam for OAuth: a multi-user authenticator would validate the caller's MCP access
 * token and return that user's Canvas OAuth credentials instead.
 */
export type Authenticator = (request: Request, env: EnvSource) => Promise<CanvasCredentials | Response>;

export interface HttpHandlerOptions {
  authenticate?: Authenticator;
  /** Passed to the Canvas client; injectable for tests. */
  fetch?: typeof fetch;
}

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", ...headers },
  });
}

function rpcError(status: number, message: string, headers: Record<string, string> = {}): Response {
  return json(status, { jsonrpc: "2.0", error: { code: -32000, message }, id: null }, headers);
}

/** Compares secrets without leaking, through timing, how much of a guess was right. */
export async function timingSafeEqual(a: string, b: string): Promise<boolean> {
  const encoder = new TextEncoder();
  const [left, right] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(a)),
    crypto.subtle.digest("SHA-256", encoder.encode(b)),
  ]);
  const x = new Uint8Array(left);
  const y = new Uint8Array(right);
  let diff = 0;
  for (let index = 0; index < x.length; index += 1) diff |= (x[index] ?? 0) ^ (y[index] ?? 0);
  return diff === 0;
}

export const sharedSecretAuthenticator: Authenticator = async (request, env) => {
  const secret = loadHttpSecret(env);
  if (!secret) {
    // Fail closed: without a secret the endpoint would hand a student's Canvas data to anyone.
    return rpcError(503, "Server is not configured: set the MCP_AUTH_TOKEN environment variable to a long random secret.");
  }

  const header = request.headers.get("authorization") ?? "";
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (!match?.[1] || !(await timingSafeEqual(match[1].trim(), secret))) {
    return rpcError(401, "Unauthorized: send the deployment secret as \"Authorization: Bearer <MCP_AUTH_TOKEN>\".", {
      "www-authenticate": `Bearer realm="${SERVER_NAME}"`,
    });
  }

  try {
    const config = loadCanvasConfig(env);
    return { baseUrl: config.baseUrl, auth: config.apiToken, timeZone: config.timeZone };
  } catch (error) {
    // ConfigError messages name the missing variables but never include their values.
    return rpcError(500, error instanceof ConfigError ? error.message : "Server configuration error.");
  }
};

/**
 * Creates a Streamable HTTP handler built only on web standards (Request/Response), so the
 * same function runs on Node, Vercel and Cloudflare Workers.
 *
 * It is stateless: every POST gets a fresh MCP server and transport, which suits
 * serverless platforms where consecutive requests may land on different instances.
 */
export function createHttpHandler(options: HttpHandlerOptions = {}) {
  const authenticate = options.authenticate ?? sharedSecretAuthenticator;

  return async function handle(request: Request, env: EnvSource): Promise<Response> {
    const { pathname } = new URL(request.url);
    const path = pathname.replace(/\/+$/, "") || "/";

    if (path === "/" || path === "/health") {
      return json(200, { name: SERVER_NAME, version: SERVER_VERSION, status: "ok", mcp_endpoint: "/mcp" });
    }
    // "/mcp" everywhere, "/api/mcp" when called directly as a Vercel function.
    if (!path.endsWith("/mcp")) return json(404, { error: "Not found. The MCP endpoint is /mcp." });

    // Authenticate before anything else so unauthenticated callers learn nothing.
    const credentials = await authenticate(request, env);
    if (credentials instanceof Response) return credentials;

    if (request.method !== "POST") {
      // Stateless mode has no server-initiated stream (GET) and no session to end (DELETE).
      return rpcError(405, "Method not allowed. This server is stateless: use POST.", { allow: "POST" });
    }

    const server = createServer({ ...credentials, fetch: options.fetch });
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    try {
      await server.connect(transport);
      return await transport.handleRequest(request);
    } catch {
      return rpcError(500, "Internal server error.");
    } finally {
      // With JSON responses the body is complete by now, so the per-request server can go.
      void server.close().catch(() => {});
    }
  };
}
