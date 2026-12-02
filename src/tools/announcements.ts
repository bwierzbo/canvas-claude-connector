import type { CanvasAnnouncement, CanvasCourse } from "../canvas/types.js";
import { parseDateInput, when } from "../dates.js";
import { htmlToMarkdown } from "../html.js";
import { chunk, compact, mapLimit, type ToolContext, type ToolResult } from "./context.js";

const DAY_MS = 24 * 60 * 60 * 1000;
/** Canvas caps how many context codes one request may carry. */
export const CONTEXT_CODES_PER_REQUEST = 10;

export async function fetchAnnouncements(
  ctx: ToolContext,
  courseIds: string[],
  since: Date,
): Promise<CanvasAnnouncement[]> {
  if (courseIds.length === 0) return [];
  // A day of slack so an announcement posted moments ago is never cut off by clock skew.
  const until = new Date(ctx.now().getTime() + DAY_MS);
  const batches = await mapLimit(chunk(courseIds, CONTEXT_CODES_PER_REQUEST), 3, (ids) =>
    ctx.client.getAll<CanvasAnnouncement>(
      "/announcements",
      {
        "context_codes[]": ids.map((id) => `course_${id}`),
        start_date: since.toISOString(),
        end_date: until.toISOString(),
        active_only: true,
      },
      { resource: "announcements", maxItems: 300 },
    ),
  );
  return batches.flat();
}

export async function listAnnouncements(
  ctx: ToolContext,
  args: { course_ids?: Array<string | number>; since?: string },
): Promise<ToolResult> {
  const timeZone = await ctx.timeZone();
  const since = args.since
    ? parseDateInput(args.since, timeZone, "start", "since date")
    : new Date(ctx.now().getTime() - 14 * DAY_MS);

  const courses: CanvasCourse[] = await ctx.activeCourses().catch(() => []);
  const names = new Map(courses.map((course) => [course.id, course.name]));
  const courseIds = args.course_ids?.length ? args.course_ids.map(String) : courses.map((course) => course.id);

  const announcements = (await fetchAnnouncements(ctx, courseIds, since)).sort(
    (a, b) => new Date(b.posted_at ?? 0).getTime() - new Date(a.posted_at ?? 0).getTime(),
  );

  return {
    data: compact({
      time_zone: timeZone,
      since: when(since.toISOString(), timeZone),
      courses_checked: courseIds.length,
      count: announcements.length,
      announcements: announcements.map((announcement) => {
        const courseId = announcement.context_code?.replace(/^course_/, "");
        return compact({
          id: announcement.id,
          title: announcement.title,
          course_id: courseId,
          course_name: courseId ? names.get(courseId) : undefined,
          posted: when(announcement.posted_at, timeZone),
          author: announcement.author?.display_name ?? announcement.user_name,
          message: htmlToMarkdown(announcement.message, { baseUrl: ctx.client.baseUrl, maxChars: 6_000 }),
          html_url: announcement.html_url,
        });
      }),
    }),
  };
}
