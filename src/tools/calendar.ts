import type { CanvasCalendarEvent } from "../canvas/types.js";
import { DateInputError, parseDateInput, when } from "../dates.js";
import { htmlToMarkdown } from "../html.js";
import { CONTEXT_CODES_PER_REQUEST } from "./announcements.js";
import { submissionStatus } from "./assignments.js";
import { chunk, compact, mapLimit, type ToolContext, type ToolResult } from "./context.js";

const DAY_MS = 24 * 60 * 60 * 1000;

export async function listCalendarEvents(
  ctx: ToolContext,
  args: { start?: string; end?: string; course_ids?: Array<string | number> },
): Promise<ToolResult> {
  const timeZone = await ctx.timeZone();
  const start = args.start ? parseDateInput(args.start, timeZone, "start", "start date") : ctx.now();
  const end = args.end
    ? parseDateInput(args.end, timeZone, "end", "end date")
    : new Date(start.getTime() + 14 * DAY_MS);
  if (end.getTime() <= start.getTime()) throw new DateInputError("end must be after start.");

  const courses = await ctx.activeCourses().catch(() => []);
  const names = new Map(courses.map((course) => [`course_${course.id}`, course.name]));
  const contextCodes = args.course_ids?.length
    ? args.course_ids.map((id) => `course_${id}`)
    : courses.map((course) => `course_${course.id}`);

  // Personal calendar events live on the user context; include them when not narrowed to courses.
  if (!args.course_ids?.length) {
    const profile = await ctx.profile().catch(() => undefined);
    if (profile?.id) contextCodes.unshift(`user_${profile.id}`);
  }

  const requests = chunk(contextCodes, CONTEXT_CODES_PER_REQUEST).flatMap((codes) =>
    (["event", "assignment"] as const).map((type) => ({ codes, type })),
  );
  const batches = await mapLimit(requests, 4, ({ codes, type }) =>
    ctx.client.getAll<CanvasCalendarEvent>(
      "/calendar_events",
      {
        type,
        start_date: start.toISOString(),
        end_date: end.toISOString(),
        "context_codes[]": codes,
      },
      { resource: "calendar events", maxItems: 500 },
    ),
  );

  const seen = new Set<string>();
  const events = batches
    .flat()
    .filter((event) => (seen.has(event.id) ? false : (seen.add(event.id), true)))
    .sort((a, b) => new Date(a.start_at ?? a.all_day_date ?? 0).getTime() - new Date(b.start_at ?? b.all_day_date ?? 0).getTime());

  return {
    data: compact({
      time_zone: timeZone,
      start: when(start.toISOString(), timeZone),
      end: when(end.toISOString(), timeZone),
      count: events.length,
      events: events.map((event) => {
        const isAssignment = event.assignment !== undefined || event.type === "assignment";
        const courseId = event.context_code?.startsWith("course_") ? event.context_code.slice("course_".length) : undefined;
        return compact({
          kind: isAssignment ? "assignment" : "event",
          title: event.title,
          course_id: courseId,
          course_name: event.context_code ? names.get(event.context_code) : undefined,
          starts: when(event.start_at, timeZone),
          ends: event.end_at && event.end_at !== event.start_at ? when(event.end_at, timeZone) : undefined,
          all_day: event.all_day ? true : undefined,
          location: event.location_name || undefined,
          assignment_id: event.assignment?.id,
          points_possible: event.assignment?.points_possible,
          // Only report a status when Canvas actually sent the submission; otherwise it would be a guess.
          status: event.assignment?.submission ? submissionStatus(event.assignment) : undefined,
          description: isAssignment
            ? undefined
            : htmlToMarkdown(event.description, { baseUrl: ctx.client.baseUrl, maxChars: 1_500 }) || undefined,
          html_url: event.html_url,
        });
      }),
    }),
  };
}
