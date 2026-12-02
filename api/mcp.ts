import { createHttpHandler } from "../src/http.js";

/**
 * Vercel Function entry point (Node.js runtime, web-standard fetch handler).
 * vercel.json rewrites /mcp to this function. Set CANVAS_BASE_URL, CANVAS_API_TOKEN
 * and MCP_AUTH_TOKEN in the project's environment variables.
 */
const handler = createHttpHandler();

export default {
  fetch(request: Request): Promise<Response> {
    return handler(request, process.env);
  },
};
