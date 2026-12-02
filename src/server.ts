import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { StaticTokenAuth, type CanvasAuth } from "./canvas/auth.js";
import { CanvasClient } from "./canvas/client.js";
import { CanvasError } from "./canvas/errors.js";
import { ConfigError } from "./config.js";
import { DateInputError } from "./dates.js";
import { listAnnouncements } from "./tools/announcements.js";
import { getAssignment, listAssignments } from "./tools/assignments.js";
import { listCalendarEvents } from "./tools/calendar.js";
import { getPage, getSyllabus, listModules } from "./tools/content.js";
import { createContext, type ToolContext, type ToolResult } from "./tools/context.js";
import { listCourses } from "./tools/courses.js";
import { getUpcomingDeadlines } from "./tools/deadlines.js";
import { ALL_SOURCES, searchCourseContent } from "./tools/search.js";
import { SERVER_NAME, SERVER_VERSION } from "./version.js";

export interface ServerOptions {
  baseUrl: string;
  /** A personal access token, or any {@link CanvasAuth} (the seam for OAuth later). */
  auth: CanvasAuth | string;
  timeZone?: string;
  /** Injectable for tests and non-Node runtimes. */
  fetch?: typeof fetch;
  now?: () => Date;
}

const INSTRUCTIONS = `Read-only access to the user's Canvas LMS courses. Nothing here can submit work or change Canvas.

Answering "what's due?":
1. Start with get_upcoming_deadlines. It covers every active course, sorted, in the user's time zone.
2. Canvas due dates are often incomplete. If the result lists items under no_due_date_in_canvas, or the user asks about
   something that is not there (an exam, a project milestone), look in the text: search_course_content (try "due",
   "deadline", "exam", a month name), then get_syllabus, list_modules + get_page, and list_announcements.
3. For "what exactly do I need to do?", call get_assignment for the full instructions and rubric.

When a date found in text disagrees with the Canvas due date, tell the user both and where each came from; a recent
announcement usually overrides the syllabus. All dates are returned as { utc, local }; quote the local value.`;

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true } as const;

const id = (what: string) =>
  z.union([z.string().min(1), z.number().int().positive()]).describe(`${what} (the numeric Canvas ID, e.g. 12345)`);
const courseId = id("Course ID from list_courses");

/** Turns a tool's result or failure into MCP content. Error text is written for the end user. */
async function run(task: () => Promise<ToolResult>): Promise<CallToolResult> {
  try {
    const result = await task();
    const content: CallToolResult["content"] = [{ type: "text", text: JSON.stringify(result.data, null, 1) }];
    if (result.markdown) content.push({ type: "text", text: result.markdown });
    return { content };
  } catch (error) {
    const known = error instanceof CanvasError || error instanceof DateInputError || error instanceof ConfigError;
    const message = error instanceof Error ? error.message : String(error);
    return { isError: true, content: [{ type: "text", text: known ? message : `Unexpected error: ${message}` }] };
  }
}

export function createToolContext(options: ServerOptions): ToolContext {
  const auth = typeof options.auth === "string" ? new StaticTokenAuth(options.auth) : options.auth;
  const client = new CanvasClient({
    baseUrl: options.baseUrl,
    auth,
    fetch: options.fetch,
    userAgent: `${SERVER_NAME}/${SERVER_VERSION}`,
  });
  return createContext({ client, timeZone: options.timeZone, now: options.now });
}

export function registerTools(server: McpServer, ctx: ToolContext): void {
  server.registerTool(
    "list_courses",
    {
      title: "List courses",
      description:
        "List the user's Canvas courses with IDs, names, course codes and terms. Returns only current, active courses " +
        "unless include_concluded is true. Call this first to get the course_id other tools need.",
      inputSchema: {
        include_concluded: z.boolean().optional().describe("Also include past/concluded courses (default false)"),
      },
      annotations: READ_ONLY,
    },
    (args) => run(() => listCourses(ctx, args)),
  );

  server.registerTool(
    "list_assignments",
    {
      title: "List assignments in a course",
      description:
        "List assignments for one course with due, unlock and lock dates, points and the user's submission status. " +
        "Buckets: upcoming (due in the future, default), overdue (past due and not submitted), past (already due), " +
        "undated (no due date in Canvas), all. For deadlines across every course use get_upcoming_deadlines instead.",
      inputSchema: {
        course_id: courseId,
        bucket: z.enum(["upcoming", "overdue", "past", "undated", "all"]).optional().describe("Which assignments to return (default upcoming)"),
      },
      annotations: READ_ONLY,
    },
    (args) => run(() => listAssignments(ctx, args)),
  );

  server.registerTool(
    "get_assignment",
    {
      title: "Get assignment details",
      description:
        "Get one assignment in full: the complete instructions as markdown, rubric, dates, points, allowed file types " +
        "and the user's submission status. Use this to answer \"what exactly do I need to do?\".",
      inputSchema: { course_id: courseId, assignment_id: id("Assignment ID from list_assignments or get_upcoming_deadlines") },
      annotations: READ_ONLY,
    },
    (args) => run(() => getAssignment(ctx, args)),
  );

  server.registerTool(
    "get_syllabus",
    {
      title: "Get course syllabus",
      description:
        "Get a course's syllabus as markdown. Syllabi often hold the real schedule: exam dates, late policy and " +
        "deadlines that never made it into Canvas due dates.",
      inputSchema: { course_id: courseId },
      annotations: READ_ONLY,
    },
    (args) => run(() => getSyllabus(ctx, args)),
  );

  server.registerTool(
    "list_modules",
    {
      title: "List course modules",
      description:
        "List a course's modules and their items in order (pages, assignments, quizzes, files, links) with due dates " +
        "and completion state. Page items include a page_url to pass to get_page.",
      inputSchema: { course_id: courseId },
      annotations: READ_ONLY,
    },
    (args) => run(() => listModules(ctx, args)),
  );

  server.registerTool(
    "get_page",
    {
      title: "Get a course page",
      description:
        "Get the content of a Canvas page as markdown. page_url is the page slug from list_modules or " +
        "search_course_content (e.g. \"week-3-overview\"); a full Canvas page link also works. Use \"front_page\" for the course home page.",
      inputSchema: {
        course_id: courseId,
        page_url: z.string().min(1).describe("Page slug (e.g. \"week-3-overview\"), a full page URL, or \"front_page\""),
      },
      annotations: READ_ONLY,
    },
    (args) => run(() => getPage(ctx, args)),
  );

  server.registerTool(
    "list_announcements",
    {
      title: "List announcements",
      description:
        "List recent course announcements, newest first, with the full message as markdown. Instructors often " +
        "announce deadline changes and extensions here. Defaults to all active courses and the last 14 days.",
      inputSchema: {
        course_ids: z.array(id("Course ID")).optional().describe("Courses to check (default: all active courses)"),
        since: z
          .string()
          .optional()
          .describe("Only announcements posted on or after this date: YYYY-MM-DD or ISO 8601 with offset (default: 14 days ago)"),
      },
      annotations: READ_ONLY,
    },
    (args) => run(() => listAnnouncements(ctx, args)),
  );

  server.registerTool(
    "list_calendar_events",
    {
      title: "List calendar events",
      description:
        "List Canvas calendar entries in a date range: events (class meetings, exams, office hours) and assignment " +
        "due dates, sorted by time. Defaults to the next 14 days across all active courses plus the user's personal calendar.",
      inputSchema: {
        start: z.string().optional().describe("Range start: YYYY-MM-DD (in the user's time zone) or ISO 8601 with offset (default: now)"),
        end: z.string().optional().describe("Range end, inclusive when given as YYYY-MM-DD (default: 14 days after start)"),
        course_ids: z.array(id("Course ID")).optional().describe("Limit to these courses (default: all active courses)"),
      },
      annotations: READ_ONLY,
    },
    (args) => run(() => listCalendarEvents(ctx, args)),
  );

  server.registerTool(
    "get_upcoming_deadlines",
    {
      title: "Get upcoming deadlines",
      description:
        "The best starting point for \"what's due?\". Aggregates assignment deadlines across all active courses for the " +
        "next N days, sorted soonest first, in the user's time zone, with submission status. Also returns overdue " +
        "unsubmitted work and unsubmitted assignments that have no due date in Canvas (their real deadline may only " +
        "be written in the syllabus, a page or an announcement).",
      inputSchema: {
        days: z.number().int().min(1).max(180).optional().describe("How many days ahead to look (default 14)"),
        include_overdue: z.boolean().optional().describe("Include unsubmitted work that was due in the last 30 days (default true)"),
      },
      annotations: READ_ONLY,
    },
    (args) => run(() => getUpcomingDeadlines(ctx, args)),
  );

  server.registerTool(
    "search_course_content",
    {
      title: "Search course content",
      description:
        "Full-text search across a course's syllabus, pages, assignment descriptions and announcements. Returns " +
        "snippets around each match, the date phrases found in them (dates_mentioned), and how to open the full " +
        "document. Use it to find deadlines that are only mentioned in text: search \"due\", \"deadline\", \"exam\", " +
        "\"midterm\", an assignment name, or a month.",
      inputSchema: {
        course_id: courseId,
        query: z.string().min(1).max(200).describe("Words or a phrase to look for (case-insensitive)"),
        sources: z.array(z.enum(ALL_SOURCES as [string, ...string[]])).optional().describe("Limit to some sources (default: all four)"),
        max_results: z.number().int().min(1).max(50).optional().describe("Maximum matching documents to return (default 20)"),
      },
      annotations: READ_ONLY,
    },
    (args) => run(() => searchCourseContent(ctx, { ...args, sources: args.sources as typeof ALL_SOURCES | undefined })),
  );
}

/** Builds a fully configured MCP server. Transport-agnostic: connect it to stdio or HTTP. */
export function createServer(options: ServerOptions): McpServer {
  const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION }, { instructions: INSTRUCTIONS });
  registerTools(server, createToolContext(options));
  return server;
}
