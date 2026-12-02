import { describe, expect, it } from "vitest";
import { StaticTokenAuth } from "../src/canvas/auth.js";
import { CanvasClient, parseNextLink } from "../src/canvas/client.js";
import { CanvasError } from "../src/canvas/errors.js";
import { BASE_URL, TOKEN, mockCanvas, reply } from "./helpers.js";

async function expectCanvasError(promise: Promise<unknown>): Promise<CanvasError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(CanvasError);
    return error as CanvasError;
  }
  throw new Error("expected the request to fail");
}

describe("parseNextLink", () => {
  it("finds rel=next among several links", () => {
    const header =
      '<https://canvas.test/api/v1/courses?page=1&per_page=100>; rel="current",' +
      '<https://canvas.test/api/v1/courses?page=2&per_page=100>; rel="next",' +
      '<https://canvas.test/api/v1/courses?page=5&per_page=100>; rel="last"';
    expect(parseNextLink(header)).toBe("https://canvas.test/api/v1/courses?page=2&per_page=100");
  });

  it("returns undefined when there is no next page", () => {
    expect(parseNextLink('<https://canvas.test/api/v1/courses?page=1>; rel="current"')).toBeUndefined();
    expect(parseNextLink(null)).toBeUndefined();
  });
});

describe("CanvasClient requests", () => {
  it("sends the bearer token and asks for string IDs", async () => {
    const canvas = mockCanvas({ "/users/self/profile": reply({ id: "1" }) });
    await canvas.client.get("/users/self/profile");
    const headers = canvas.calls[0]!.headers;
    expect(headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(headers.get("accept")).toContain("canvas-string-ids");
  });

  it("serializes array parameters as repeated keys", () => {
    const canvas = mockCanvas({});
    const url = new URL(canvas.client.buildUrl("/courses", { "include[]": ["term", "concluded"], skip: undefined }));
    expect(url.searchParams.getAll("include[]")).toEqual(["term", "concluded"]);
    expect(url.searchParams.has("skip")).toBe(false);
  });
});

describe("CanvasClient pagination", () => {
  const pages: Record<string, { ids: number[]; next?: string }> = {
    "1": { ids: [1, 2], next: "2" },
    "2": { ids: [3, 4], next: "3" },
    "3": { ids: [5] },
  };
  const paged = (url: URL) => {
    const page = pages[url.searchParams.get("page") ?? "1"]!;
    return reply(
      page.ids.map((id) => ({ id })),
      page.next
        ? { headers: { link: `<${BASE_URL}/api/v1/items?page=${page.next}&per_page=100>; rel="next"` } }
        : {},
    );
  };

  it("follows Link headers until the last page", async () => {
    const canvas = mockCanvas({ "/items": paged });
    const result = await canvas.client.paginate<{ id: number }>("/items");
    expect(result.items.map((item) => item.id)).toEqual([1, 2, 3, 4, 5]);
    expect(result.truncated).toBe(false);
    expect(canvas.calls).toHaveLength(3);
    expect(canvas.calls[0]!.url.searchParams.get("per_page")).toBe("100");
  });

  it("stops at maxItems and reports truncation", async () => {
    const canvas = mockCanvas({ "/items": paged });
    const result = await canvas.client.paginate<{ id: number }>("/items", {}, { maxItems: 3 });
    expect(result.items).toHaveLength(3);
    expect(result.truncated).toBe(true);
    expect(canvas.calls).toHaveLength(2);
  });

  it("stops at maxPages and reports truncation", async () => {
    const canvas = mockCanvas({ "/items": paged });
    const result = await canvas.client.paginate<{ id: number }>("/items", {}, { maxPages: 1 });
    expect(result.items).toHaveLength(2);
    expect(result.truncated).toBe(true);
  });

  it("refuses to follow a next link to another host", async () => {
    const canvas = mockCanvas({
      "/items": reply([{ id: 1 }], { headers: { link: '<https://evil.example/api/v1/items?page=2>; rel="next"' } }),
    });
    const error = await expectCanvasError(canvas.client.paginate("/items"));
    expect(error.message).toMatch(/different host/);
    expect(canvas.calls).toHaveLength(1);
  });
});

describe("CanvasClient rate limiting", () => {
  it("retries with backoff when Canvas throttles with 403 Rate Limit Exceeded", async () => {
    const canvas = mockCanvas({
      "/courses": (_url, call) =>
        call < 3
          ? { status: 403, body: "403 Forbidden (Rate Limit Exceeded)", headers: { "x-rate-limit-remaining": "0" } }
          : reply([{ id: "1" }]),
    });
    const courses = await canvas.client.getAll("/courses");
    expect(courses).toEqual([{ id: "1" }]);
    expect(canvas.calls).toHaveLength(3);
    // Two backoff sleeps, the second longer than the first (plus proactive slow-downs).
    const backoffs = canvas.sleeps.filter((ms) => ms >= 500);
    expect(backoffs.length).toBeGreaterThanOrEqual(2);
    expect(backoffs[1]!).toBeGreaterThan(backoffs[0]!);
  });

  it("honors Retry-After on 429", async () => {
    const canvas = mockCanvas({
      "/courses": (_url, call) => (call === 1 ? { status: 429, body: "", headers: { "retry-after": "7" } } : reply([])),
    });
    await canvas.client.getAll("/courses");
    expect(canvas.sleeps).toContain(7_000);
  });

  it("gives up with a rate_limited error after maxRetries", async () => {
    const canvas = mockCanvas(
      { "/courses": { status: 403, body: "403 Forbidden (Rate Limit Exceeded)" } },
      { maxRetries: 2 },
    );
    const error = await expectCanvasError(canvas.client.getAll("/courses"));
    expect(error.kind).toBe("rate_limited");
    expect(canvas.calls).toHaveLength(3);
  });

  it("slows down proactively when X-Rate-Limit-Remaining runs low", async () => {
    const canvas = mockCanvas({
      "/a": reply({}, { headers: { "x-rate-limit-remaining": "40.5" } }),
      "/b": reply({}),
    });
    await canvas.client.get("/a");
    expect(canvas.sleeps).toEqual([]);
    expect(canvas.client.rateLimitRemaining).toBe(40.5);
    await canvas.client.get("/b");
    expect(canvas.sleeps).toHaveLength(1);
    expect(canvas.sleeps[0]!).toBeGreaterThan(0);
  });

  it("retries transient 503s", async () => {
    const canvas = mockCanvas({ "/courses": (_url, call) => (call === 1 ? { status: 503, body: "" } : reply([])) });
    await expect(canvas.client.getAll("/courses")).resolves.toEqual([]);
  });
});

describe("CanvasClient errors", () => {
  it("explains an invalid token and mentions institutions that disable tokens", async () => {
    const canvas = mockCanvas({
      "/courses": { status: 401, body: { errors: [{ message: "Invalid access token." }] } },
    });
    const error = await expectCanvasError(canvas.client.getAll("/courses"));
    expect(error.kind).toBe("invalid_token");
    expect(error.message).toMatch(/New Access Token/);
    expect(error.message).toMatch(/school has disabled personal access tokens/);
  });

  it("treats Canvas's 401 'not authorized' as a permission problem, not a bad token", async () => {
    const canvas = mockCanvas({
      "/courses/9/pages": {
        status: 401,
        body: { status: "unauthorized", errors: [{ message: "user not authorized to perform that action" }] },
      },
    });
    const error = await expectCanvasError(canvas.client.getAll("/courses/9/pages", {}, { resource: "pages for course 9" }));
    expect(error.kind).toBe("forbidden");
    expect(error.message).toMatch(/does not have permission to view pages for course 9/);
  });

  it("maps a plain 403 to forbidden without retrying", async () => {
    const canvas = mockCanvas({ "/courses/9": { status: 403, body: { message: "Forbidden" } } });
    const error = await expectCanvasError(canvas.client.get("/courses/9"));
    expect(error.kind).toBe("forbidden");
    expect(canvas.calls).toHaveLength(1);
  });

  it("maps 404 to not_found with a hint about hidden content", async () => {
    const canvas = mockCanvas({});
    const error = await expectCanvasError(canvas.client.get("/courses/404", {}, "course 404"));
    expect(error.kind).toBe("not_found");
    expect(error.message).toMatch(/course 404/);
  });

  it("detects an HTML login page as a wrong base URL", async () => {
    const canvas = mockCanvas({
      "/courses": { status: 200, body: "<!DOCTYPE html><html><body>Log in</body></html>" },
    });
    const error = await expectCanvasError(canvas.client.getAll("/courses"));
    expect(error.kind).toBe("bad_base_url");
  });

  it("never leaks the token, even when the network error text contains it", async () => {
    const client = new CanvasClient({
      baseUrl: BASE_URL,
      auth: new StaticTokenAuth(TOKEN),
      fetch: async () => {
        throw new Error(`connect failed for Bearer ${TOKEN}`);
      },
      sleep: async () => {},
      maxRetries: 1,
    });
    const error = await expectCanvasError(client.get("/courses"));
    expect(error.kind).toBe("network");
    expect(error.message).not.toContain(TOKEN);
    expect(JSON.stringify(new StaticTokenAuth(TOKEN))).not.toContain(TOKEN);
  });

  it("retries once after a 401 when the auth provider can refresh (OAuth seam)", async () => {
    let token = "old";
    const seen: string[] = [];
    const client = new CanvasClient({
      baseUrl: BASE_URL,
      auth: {
        getAccessToken: async () => token,
        refresh: async () => {
          token = "new";
          return true;
        },
      },
      fetch: async (_input, init) => {
        const auth = new Headers(init?.headers).get("authorization")!;
        seen.push(auth);
        return auth === "Bearer new"
          ? new Response("[]", { status: 200 })
          : new Response(JSON.stringify({ errors: [{ message: "Invalid access token." }] }), { status: 401 });
      },
      sleep: async () => {},
    });
    await expect(client.getAll("/courses")).resolves.toEqual([]);
    expect(seen).toEqual(["Bearer old", "Bearer new"]);
  });
});
