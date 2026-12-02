import type { CanvasAssignment } from "../canvas/types.js";
import { relativeTo, when } from "../dates.js";
import { htmlToMarkdown } from "../html.js";
import { compact, pathId, type ToolContext, type ToolResult } from "./context.js";

export type SubmissionStatus =
  | "excused"
  | "graded"
  | "submitted"
  | "missing"
  | "not_submitted"
  | "nothing_to_submit_online";

const NO_ONLINE_SUBMISSION = new Set(["none", "not_graded", "on_paper", "wiki_page"]);

export function submissionStatus(assignment: CanvasAssignment): SubmissionStatus {
  const submission = assignment.submission;
  if (submission?.excused) return "excused";
  if (submission?.workflow_state === "graded" && submission.score !== null && submission.score !== undefined) {
    return "graded";
  }
  if (submission?.submitted_at || submission?.workflow_state === "submitted" || submission?.workflow_state === "pending_review") {
    return "submitted";
  }
  if (submission?.missing) return "missing";
  const types = assignment.submission_types ?? [];
  if (types.length > 0 && types.every((type) => NO_ONLINE_SUBMISSION.has(type))) return "nothing_to_submit_online";
  return "not_submitted";
}

export function isDone(status: SubmissionStatus): boolean {
  return status === "excused" || status === "graded" || status === "submitted";
}

/** Past due and still owed. */
export function isOverdue(assignment: CanvasAssignment, now: Date): boolean {
  if (!assignment.due_at) return false;
  if (new Date(assignment.due_at).getTime() >= now.getTime()) return false;
  const status = submissionStatus(assignment);
  return status === "missing" || status === "not_submitted";
}

export function summarizeAssignment(assignment: CanvasAssignment, timeZone: string, now: Date) {
  const submission = assignment.submission;
  const due = when(assignment.due_at, timeZone);
  return compact({
    id: assignment.id,
    name: assignment.name,
    due,
    due_in: due ? relativeTo(new Date(due.utc), now) : undefined,
    no_due_date_in_canvas: due ? undefined : true,
    unlocks: when(assignment.unlock_at, timeZone),
    locks: when(assignment.lock_at, timeZone),
    points_possible: assignment.points_possible,
    submission_types: assignment.submission_types,
    status: submissionStatus(assignment),
    submitted_at: when(submission?.submitted_at, timeZone)?.local,
    late: submission?.late ? true : undefined,
    score: submission?.score,
    grade: submission?.grade,
    locked_for_user: assignment.locked_for_user ? true : undefined,
    html_url: assignment.html_url,
  });
}

export async function fetchAssignments(ctx: ToolContext, courseId: string | number): Promise<{ items: CanvasAssignment[]; truncated: boolean }> {
  return ctx.client.paginate<CanvasAssignment>(
    `/courses/${pathId(courseId)}/assignments`,
    { "include[]": ["submission"], order_by: "due_at" },
    { resource: `assignments for course ${courseId}` },
  );
}

export type Bucket = "upcoming" | "overdue" | "past" | "undated" | "all";

export function inBucket(assignment: CanvasAssignment, bucket: Bucket, now: Date): boolean {
  const due = assignment.due_at ? new Date(assignment.due_at).getTime() : undefined;
  switch (bucket) {
    case "all":
      return true;
    case "undated":
      return due === undefined;
    case "upcoming":
      return due !== undefined && due >= now.getTime();
    case "past":
      return due !== undefined && due < now.getTime();
    case "overdue":
      return isOverdue(assignment, now);
  }
}

function byDueDate(direction: 1 | -1) {
  return (a: CanvasAssignment, b: CanvasAssignment) => {
    const left = a.due_at ? new Date(a.due_at).getTime() : Number.POSITIVE_INFINITY;
    const right = b.due_at ? new Date(b.due_at).getTime() : Number.POSITIVE_INFINITY;
    if (left === right) return 0;
    if (left === Number.POSITIVE_INFINITY) return 1;
    if (right === Number.POSITIVE_INFINITY) return -1;
    return (left - right) * direction;
  };
}

export async function listAssignments(
  ctx: ToolContext,
  args: { course_id: string | number; bucket?: Bucket },
): Promise<ToolResult> {
  const bucket = args.bucket ?? "upcoming";
  const [timeZone, page] = await Promise.all([ctx.timeZone(), fetchAssignments(ctx, args.course_id)]);
  const now = ctx.now();

  const matching = page.items
    .filter((assignment) => inBucket(assignment, bucket, now))
    // Soonest first for upcoming; most recent first when looking backwards.
    .sort(byDueDate(bucket === "past" || bucket === "overdue" ? -1 : 1));
  const undated = page.items.filter((assignment) => !assignment.due_at).length;

  const notes: string[] = [];
  if (undated > 0 && bucket !== "all" && bucket !== "undated") {
    notes.push(
      `${undated} assignment(s) in this course have no due date in Canvas and are not shown in the "${bucket}" bucket. ` +
        'Use bucket "undated" to list them; their real deadlines may be in the syllabus, a module page or an announcement ' +
        "(try search_course_content).",
    );
  }
  if (page.truncated) notes.push("This course has more assignments than were loaded; results may be incomplete.");

  return {
    data: compact({
      course_id: String(args.course_id),
      bucket,
      time_zone: timeZone,
      count: matching.length,
      assignments: matching.map((assignment) => summarizeAssignment(assignment, timeZone, now)),
      notes,
    }),
  };
}

export async function getAssignment(
  ctx: ToolContext,
  args: { course_id: string | number; assignment_id: string | number },
): Promise<ToolResult> {
  const [timeZone, assignment] = await Promise.all([
    ctx.timeZone(),
    ctx.client.get<CanvasAssignment>(
      `/courses/${pathId(args.course_id)}/assignments/${pathId(args.assignment_id)}`,
      { "include[]": ["submission"] },
      `assignment ${args.assignment_id} in course ${args.course_id}`,
    ),
  ]);

  const description = htmlToMarkdown(assignment.description, { baseUrl: ctx.client.baseUrl });
  const rubric = (assignment.rubric ?? []).map((criterion) =>
    compact({
      criterion: criterion.description,
      details: htmlToMarkdown(criterion.long_description) || undefined,
      points: criterion.points,
    }),
  );

  const notes: string[] = [];
  if (!assignment.due_at) {
    notes.push(
      "Canvas has no due date for this assignment. Check the description below, the syllabus, module pages and " +
        "announcements for the real deadline (search_course_content can help).",
    );
  }
  if (description === "") {
    notes.push(
      assignment.locked_for_user
        ? "The description is hidden because the assignment is locked for you right now."
        : "This assignment has no description in Canvas. Instructions may be in a module page, the syllabus or an announcement.",
    );
  }

  return {
    data: compact({
      course_id: String(args.course_id),
      time_zone: timeZone,
      ...summarizeAssignment(assignment, timeZone, ctx.now()),
      grading_type: assignment.grading_type,
      allowed_extensions: assignment.allowed_extensions,
      allowed_attempts:
        assignment.allowed_attempts && assignment.allowed_attempts > 0 ? assignment.allowed_attempts : undefined,
      lock_explanation: assignment.lock_explanation ? htmlToMarkdown(assignment.lock_explanation) : undefined,
      rubric,
      notes,
    }),
    markdown: description === "" ? undefined : `# ${assignment.name ?? "Assignment"}\n\n${description}`,
  };
}
