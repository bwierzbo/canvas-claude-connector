import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { createServer } from "../src/server.js";
import { BASE_URL, TOKEN } from "./helpers.js";
import { NOW, school } from "./fixtures.js";

const EXPECTED_TOOLS = [
  "get_assignment",
  "get_page",
  "get_syllabus",
  "get_upcoming_deadlines",
  "list_announcements",
  "list_assignments",
  "list_calendar_events",
  "list_courses",
  "list_modules",
  "search_course_content",
];

async function connect(overrides: Parameters<typeof school>[0] = {}) {
  const canvas = school(overrides);
  const server = createServer({ baseUrl: BASE_URL, auth: TOKEN, fetch: canvas.fetch, now: () => NOW });
  const client = new Client({ name: "test-client", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return { client, canvas };
}

const textOf = (result: unknown) =>
  ((result as { content: Array<{ type: string; text: string }> }).content ?? []).map((block) => block.text);

describe("MCP server", () => {
  it("exposes exactly the ten read-only tools with schemas and instructions", async () => {
    const { client } = await connect();
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name).sort()).toEqual(EXPECTED_TOOLS);
    for (const tool of tools) {
      expect(tool.annotations?.readOnlyHint, tool.name).toBe(true);
      expect(tool.description?.length, tool.name).toBeGreaterThan(40);
      expect(tool.inputSchema.type).toBe("object");
    }
    const search = tools.find((tool) => tool.name === "search_course_content")!;
    expect(search.inputSchema.required).toEqual(["course_id", "query"]);
    expect(client.getInstructions()).toMatch(/get_upcoming_deadlines/);
  });

  it("only ever sends GET requests to Canvas", async () => {
    const methods: string[] = [];
    const canvas = school();
    const server = createServer({
      baseUrl: BASE_URL,
      auth: TOKEN,
      now: () => NOW,
      fetch: (input, init) => {
        methods.push(init?.method ?? "GET");
        return canvas.fetch(input, init);
      },
    });
    const client = new Client({ name: "test-client", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    await client.callTool({ name: "get_upcoming_deadlines", arguments: {} });
    await client.callTool({ name: "search_course_content", arguments: { course_id: "101", query: "due" } });
    await client.callTool({ name: "list_calendar_events", arguments: {} });
    expect(methods.length).toBeGreaterThan(5);
    expect(new Set(methods)).toEqual(new Set(["GET"]));
  });

  it("answers a tool call end to end, accepting numeric IDs", async () => {
    const { client } = await connect();
    const result = await client.callTool({ name: "get_assignment", arguments: { course_id: 101, assignment_id: 1001 } });
    expect(result.isError).toBeFalsy();
    const [meta, markdown] = textOf(result);
    expect(JSON.parse(meta!).due.local).toBe("Thu, Dec 3, 2026, 11:59 PM EST");
    expect(markdown).toContain("**9.1 to 9.6**");
  });

  it("returns Canvas failures as readable tool errors without the token", async () => {
    const { client } = await connect({
      "/courses/101/assignments": { status: 401, body: { errors: [{ message: "Invalid access token." }] } },
    });
    const result = await client.callTool({ name: "list_assignments", arguments: { course_id: "101" } });
    expect(result.isError).toBe(true);
    const [message] = textOf(result);
    expect(message).toMatch(/Canvas rejected the access token/);
    expect(message).not.toContain(TOKEN);
  });

  it("rejects invalid arguments and bad dates clearly", async () => {
    const { client } = await connect();
    const badBucket = await client.callTool({ name: "list_assignments", arguments: { course_id: "101", bucket: "someday" } });
    expect(badBucket.isError).toBe(true);
    const badDate = await client.callTool({ name: "list_announcements", arguments: { since: "last tuesday" } });
    expect(badDate.isError).toBe(true);
    expect(textOf(badDate)[0]).toMatch(/Use YYYY-MM-DD/);
  });

  it("never includes the token in any tool output", async () => {
    const { client } = await connect();
    const outputs: string[] = [];
    for (const [name, args] of [
      ["list_courses", {}],
      ["get_upcoming_deadlines", {}],
      ["get_syllabus", { course_id: "101" }],
      ["list_modules", { course_id: "101" }],
      ["list_announcements", {}],
      ["search_course_content", { course_id: "101", query: "project" }],
    ] as const) {
      outputs.push(...textOf(await client.callTool({ name, arguments: args })));
    }
    expect(outputs.join("\n")).not.toContain(TOKEN);
  });
});
