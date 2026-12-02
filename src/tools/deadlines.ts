import type { CanvasAssignment, CanvasCourse } from "../canvas/types.js";
import { when } from "../dates.js";
import { fetchAssignments, isDone, isOverdue, submissionStatus, summarizeAssignment } from "./assignments.js";
import { compact, errorMessage, mapLimit, type ToolContext, type ToolResult } from "./context.js";

const DAY_MS = 24 * 60 * 60 * 1000;
/** Overdue work older than this is usually a closed chapter, not something to act on. */
const OVERDUE_LOOKBACK_DAYS = 30;
const MAX_UNDATED_PER_COURSE = 15;

interface CourseLoad {
  course: CanvasCourse;
  assignments: CanvasAssignment[];
  truncated: boolean;
  error?: string;
}

export async function getUpcomingDeadlines(
  ctx: ToolContext,
  args: { days?: number; include_overdue?: boolean },
): Promise<ToolResult> {
  const days = args.days ?? 14;
  const includeOverdue = args.include_overdue ?? true;
  const [timeZone, courses] = await Promise.all([ctx.timeZone(), ctx.activeCourses()]);
  const now = ctx.now();
  const windowEnd = now.getTime() + days * DAY_MS;
  const overdueFloor = now.getTime() - OVERDUE_LOOKBACK_DAYS * DAY_MS;

  // One failing course (unpublished, restricted) should not hide every other course's deadlines.
  const loads = await mapLimit(courses, 4, async (course): Promise<CourseLoad> => {
    try {
      const page = await fetchAssignments(ctx, course.id);
      return { course, assignments: page.items, truncated: page.truncated };
    } catch (error) {
      return { course, assignments: [], truncated: false, error: errorMessage(error) };
    }
  });

  const label = (course: CanvasCourse) => ({ course_id: course.id, course_name: course.name ?? course.course_code });
  const tagged = loads.flatMap(({ course, assignments }) => assignments.map((assignment) => ({ course, assignment })));
  const dueTime = (assignment: CanvasAssignment) => new Date(assignment.due_at ?? 0).getTime();

  const upcoming = tagged
    .filter(({ assignment }) => assignment.due_at && dueTime(assignment) >= now.getTime() && dueTime(assignment) <= windowEnd)
    .sort((a, b) => dueTime(a.assignment) - dueTime(b.assignment))
    .map(({ course, assignment }) => ({ ...label(course), ...summarizeAssignment(assignment, timeZone, now) }));

  const overdue = includeOverdue
    ? tagged
        .filter(({ assignment }) => isOverdue(assignment, now) && dueTime(assignment) >= overdueFloor)
        .sort((a, b) => dueTime(b.assignment) - dueTime(a.assignment))
        .map(({ course, assignment }) => ({ ...label(course), ...summarizeAssignment(assignment, timeZone, now) }))
    : [];

  // Work with no Canvas due date is exactly where deadlines hide in syllabus or page text.
  const undated = loads
    .map(({ course, assignments }) => {
      const open = assignments.filter(
        (assignment) =>
          !assignment.due_at &&
          !isDone(submissionStatus(assignment)) &&
          submissionStatus(assignment) !== "nothing_to_submit_online" &&
          // Skip items that have already closed.
          !(assignment.lock_at && new Date(assignment.lock_at).getTime() < now.getTime()),
      );
      return compact({
        ...label(course),
        count: open.length,
        assignments: open.slice(0, MAX_UNDATED_PER_COURSE).map((assignment) =>
          compact({
            id: assignment.id,
            name: assignment.name,
            locks: when(assignment.lock_at, timeZone),
            points_possible: assignment.points_possible,
            html_url: assignment.html_url,
          }),
        ),
      });
    })
    .filter((entry) => (entry.count ?? 0) > 0);

  const notes: string[] = [];
  if (undated.length > 0) {
    notes.push(
      "Some unsubmitted assignments have no due date in Canvas (see no_due_date_in_canvas). Their real deadlines may be " +
        "written in the syllabus, a module page or an announcement: use search_course_content, get_syllabus or list_announcements to check.",
    );
  }
  notes.push(
    "This list comes from Canvas assignment due dates (including graded quizzes and discussions). Deadlines an instructor " +
      "only mentions in text, and ungraded events, are not included: see search_course_content and list_calendar_events.",
  );
  if (loads.some((load) => load.truncated)) {
    notes.push("At least one course has more assignments than were loaded; results may be incomplete.");
  }

  return {
    data: compact({
      time_zone: timeZone,
      generated: when(now.toISOString(), timeZone),
      window: { days, until: when(new Date(windowEnd).toISOString(), timeZone) },
      courses_checked: courses.length,
      upcoming_count: upcoming.length,
      upcoming,
      overdue_count: includeOverdue ? overdue.length : undefined,
      overdue,
      no_due_date_in_canvas: undated,
      courses_with_errors: loads
        .filter((load) => load.error)
        .map((load) => ({ ...label(load.course), error: load.error })),
      notes,
    }),
  };
}
