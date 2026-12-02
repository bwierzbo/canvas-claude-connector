import { StaticTokenAuth } from "../src/canvas/auth.js";
import { CanvasClient } from "../src/canvas/client.js";

export const BASE_URL = "https://canvas.test";
export const TOKEN = "secret-token-abc123";

export interface MockReply {
  status?: number;
  body?: unknown;
  headers?: Record<string, string>;
}

export type Handler = (url: URL, call: number) => MockReply | undefined;

export interface MockCanvas {
  fetch: typeof fetch;
  /** Every request made, in order. */
  calls: Array<{ url: URL; headers: Headers }>;
  sleeps: number[];
  client: CanvasClient;
}

export function reply(body: unknown, init: Omit<MockReply, "body"> = {}): MockReply {
  return { body, ...init };
}

/**
 * Builds a CanvasClient wired to an in-memory fake. `routes` maps an API path
 * (without /api/v1) to a static reply or a function of the request URL.
 * Unknown paths answer 404 like Canvas does.
 */
export function mockCanvas(
  routes: Record<string, MockReply | Handler>,
  options: { maxRetries?: number } = {},
): MockCanvas {
  const calls: MockCanvas["calls"] = [];
  const sleeps: number[] = [];
  const counts = new Map<string, number>();

  const fakeFetch: typeof fetch = async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    calls.push({ url, headers: new Headers(init?.headers) });

    const path = url.pathname.replace(/^\/api\/v1/, "");
    const route = routes[path];
    const count = (counts.get(path) ?? 0) + 1;
    counts.set(path, count);

    const result = typeof route === "function" ? route(url, count) : route;
    if (!result) {
      return new Response(JSON.stringify({ errors: [{ message: "The specified resource does not exist." }] }), {
        status: 404,
        headers: { "content-type": "application/json" },
      });
    }
    const body = typeof result.body === "string" ? result.body : JSON.stringify(result.body ?? null);
    return new Response(body, {
      status: result.status ?? 200,
      headers: { "content-type": "application/json", "x-rate-limit-remaining": "700", ...result.headers },
    });
  };

  const client = new CanvasClient({
    baseUrl: BASE_URL,
    auth: new StaticTokenAuth(TOKEN),
    fetch: fakeFetch,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    maxRetries: options.maxRetries,
  });

  return { fetch: fakeFetch, calls, sleeps, client };
}
