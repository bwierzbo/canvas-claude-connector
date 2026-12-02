import type { EnvSource } from "./config.js";
import { createHttpHandler } from "./http.js";

/**
 * Cloudflare Workers entry point. Configure CANVAS_BASE_URL, CANVAS_API_TOKEN and
 * MCP_AUTH_TOKEN as Worker secrets (`wrangler secret put ...`).
 */
const handler = createHttpHandler();

export default {
  fetch(request: Request, env: EnvSource): Promise<Response> {
    return handler(request, env);
  },
};
