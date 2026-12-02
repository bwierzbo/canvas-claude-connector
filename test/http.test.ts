import { describe, expect, it } from "vitest";
import { createHttpHandler, timingSafeEqual } from "../src/http.js";
import { BASE_URL, TOKEN } from "./helpers.js";
import { school } from "./fixtures.js";

const SECRET = "deployment-secret-xyz";
const ENV = { CANVAS_BASE_URL: BASE_URL, CANVAS_API_TOKEN: TOKEN, MCP_AUTH_TOKEN: SECRET };

function rpc(method: string, params: unknown = {}, init: { auth?: string | null; url?: string; httpMethod?: string } = {}) {
  const headers = new Headers({ "content-type": "application/json", accept: "application/json, text/event-stream" });
  const auth = init.auth === undefined ? `Bearer ${SECRET}` : init.auth;
  if (auth) headers.set("authorization", auth);
  const httpMethod = init.httpMethod ?? "POST";
  return new Request(init.url ?? "https://mcp.example/mcp", {
    method: httpMethod,
    headers,
    body: httpMethod === "POST" ? JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) : undefined,
  });
}

const INITIALIZE = { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } };

describe("HTTP handler authentication", () => {
  const handler = createHttpHandler({ fetch: school().fetch });

  it("fails closed when no deployment secret is configured", async () => {
    const response = await handler(rpc("initialize", INITIALIZE), { ...ENV, MCP_AUTH_TOKEN: "" });
    expect(response.status).toBe(503);
    expect(await response.text()).toMatch(/MCP_AUTH_TOKEN/);
  });

  it("rejects missing, malformed and wrong secrets", async () => {
    for (const auth of [null, SECRET, "Bearer wrong", "Bearer ", `Basic ${SECRET}`, `Bearer ${SECRET}x`]) {
      const response = await handler(rpc("tools/list", {}, { auth }), ENV);
      expect(response.status, String(auth)).toBe(401);
      expect(response.headers.get("www-authenticate")).toMatch(/^Bearer/);
    }
  });

  it("does not accept the Canvas token as the deployment secret", async () => {
    const response = await handler(rpc("tools/list", {}, { auth: `Bearer ${TOKEN}` }), ENV);
    expect(response.status).toBe(401);
  });

  it("checks auth before method, so unauthenticated GETs learn nothing", async () => {
    const response = await handler(rpc("", {}, { auth: null, httpMethod: "GET" }), ENV);
    expect(response.status).toBe(401);
  });

  it("compares secrets correctly", async () => {
    expect(await timingSafeEqual("abc", "abc")).toBe(true);
    expect(await timingSafeEqual("abc", "abd")).toBe(false);
    expect(await timingSafeEqual("abc", "abcd")).toBe(false);
  });
});

describe("HTTP handler MCP traffic", () => {
  it("handles initialize and reports server info", async () => {
    const handler = createHttpHandler({ fetch: school().fetch });
    const response = await handler(rpc("initialize", INITIALIZE), ENV);
    expect(response.status).toBe(200);
    expect(response.headers.get("mcp-session-id")).toBeNull();
    const body = (await response.json()) as { result: { serverInfo: { name: string }; capabilities: { tools?: unknown } } };
    expect(body.result.serverInfo.name).toBe("canvas-claude-connector");
    expect(body.result.capabilities.tools).toBeDefined();
  });

  it("is stateless: tools/list and tools/call work on independent requests", async () => {
    const handler = createHttpHandler({ fetch: school().fetch });
    const list = await handler(rpc("tools/list"), ENV);
    expect(list.status).toBe(200);
    const listed = (await list.json()) as { result: { tools: Array<{ name: string }> } };
    expect(listed.result.tools).toHaveLength(10);

    const call = await handler(rpc("tools/call", { name: "list_courses", arguments: {} }), ENV);
    expect(call.status).toBe(200);
    const text = await call.text();
    expect(text).toContain("AE 301 Aerodynamics");
    expect(text).not.toContain(TOKEN);
    expect(text).not.toContain(SECRET);
  });

  it("also answers on /api/mcp (direct Vercel function path)", async () => {
    const handler = createHttpHandler({ fetch: school().fetch });
    const response = await handler(rpc("tools/list", {}, { url: "https://mcp.example/api/mcp" }), ENV);
    expect(response.status).toBe(200);
  });

  it("answers 405 to authenticated GET and DELETE", async () => {
    const handler = createHttpHandler({ fetch: school().fetch });
    for (const httpMethod of ["GET", "DELETE"]) {
      const response = await handler(rpc("", {}, { httpMethod }), ENV);
      expect(response.status).toBe(405);
      expect(response.headers.get("allow")).toBe("POST");
    }
  });

  it("reports missing Canvas configuration by variable name only", async () => {
    const handler = createHttpHandler({ fetch: school().fetch });
    const response = await handler(rpc("tools/list"), { MCP_AUTH_TOKEN: SECRET, CANVAS_BASE_URL: BASE_URL });
    expect(response.status).toBe(500);
    expect(await response.text()).toMatch(/CANVAS_API_TOKEN/);
  });

  it("serves a health check without auth and 404s elsewhere, revealing no secrets", async () => {
    const handler = createHttpHandler({ fetch: school().fetch });
    const health = await handler(new Request("https://mcp.example/health"), ENV);
    expect(health.status).toBe(200);
    const text = await health.text();
    expect(text).toContain('"status":"ok"');
    expect(text).not.toContain(TOKEN);
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain("canvas.test");
    expect((await handler(new Request("https://mcp.example/admin"), ENV)).status).toBe(404);
  });

  it("supports a custom authenticator (the OAuth seam)", async () => {
    const handler = createHttpHandler({
      fetch: school().fetch,
      authenticate: async (request) =>
        request.headers.get("x-user") === "sam"
          ? { baseUrl: BASE_URL, auth: { getAccessToken: async () => "per-user-oauth-token" } }
          : new Response("no", { status: 401 }),
    });
    const denied = await handler(rpc("tools/list", {}, { auth: null }), {});
    expect(denied.status).toBe(401);
    const request = rpc("tools/call", { name: "list_courses", arguments: {} }, { auth: null });
    request.headers.set("x-user", "sam");
    const allowed = await handler(request, {});
    expect(allowed.status).toBe(200);
    expect(await allowed.text()).toContain("AE 301 Aerodynamics");
  });
});
