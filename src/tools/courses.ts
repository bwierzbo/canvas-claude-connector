import type { CanvasCourse } from "../canvas/types.js";
import { when } from "../dates.js";
import { compact, isCurrentCourse, type ToolContext, type ToolResult } from "./context.js";

export function summarizeCourse(course: CanvasCourse, timeZone: string) {
  return compact({
    id: course.id,
    name: course.name,
    course_code: course.course_code,
    term: course.term?.name,
    starts: when(course.start_at ?? course.term?.start_at, timeZone)?.local,
    ends: when(course.end_at ?? course.term?.end_at, timeZone)?.local,
    concluded: course.concluded === true ? true : undefined,
  });
}

export async function listCourses(ctx: ToolContext, args: { include_concluded?: boolean }): Promise<ToolResult> {
  const timeZone = await ctx.timeZone();
  let courses: CanvasCourse[];
  if (args.include_concluded) {
    courses = await ctx.client.getAll<CanvasCourse>(
      "/courses",
      { "include[]": ["term", "concluded"] },
      { resource: "your course list" },
    );
  } else {
    courses = (await ctx.activeCourses()).filter(isCurrentCourse);
  }

  return {
    data: {
      time_zone: timeZone,
      count: courses.length,
      courses: courses.map((course) => summarizeCourse(course, timeZone)),
    },
  };
}
