import { CanvasError } from "../canvas/errors.js";
import type { CanvasCourse, CanvasModule, CanvasModuleItem, CanvasPage } from "../canvas/types.js";
import { when } from "../dates.js";
import { htmlToMarkdown } from "../html.js";
import { compact, mapLimit, pathId, type ToolContext, type ToolResult } from "./context.js";

export async function getSyllabus(ctx: ToolContext, args: { course_id: string | number }): Promise<ToolResult> {
  const course = await ctx.client.get<CanvasCourse>(
    `/courses/${pathId(args.course_id)}`,
    { "include[]": ["syllabus_body", "term"] },
    `course ${args.course_id}`,
  );
  const markdown = htmlToMarkdown(course.syllabus_body, { baseUrl: ctx.client.baseUrl });

  return {
    data: compact({
      course_id: course.id,
      course_name: course.name,
      term: course.term?.name,
      has_syllabus: markdown !== "",
      note:
        markdown === ""
          ? "This course has no syllabus text in Canvas. Instructors often put it in a module page or an uploaded file " +
            "instead: try list_modules, get_page with page_url \"front_page\", or search_course_content for \"syllabus\"."
          : undefined,
    }),
    markdown: markdown === "" ? undefined : `# Syllabus: ${course.name ?? `course ${course.id}`}\n\n${markdown}`,
  };
}

function summarizeItem(item: CanvasModuleItem, timeZone: string) {
  return compact({
    title: item.title,
    type: item.type,
    // Feed page_url to get_page, and assignment_id to get_assignment.
    page_url: item.type === "Page" ? item.page_url : undefined,
    assignment_id: item.type === "Assignment" ? item.content_id : undefined,
    content_id: item.type !== "Assignment" && item.type !== "Page" ? item.content_id : undefined,
    due: when(item.content_details?.due_at, timeZone),
    points_possible: item.content_details?.points_possible,
    completed: item.completion_requirement?.completed,
    locked_for_user: item.content_details?.locked_for_user ? true : undefined,
    external_url: item.external_url,
    html_url: item.html_url,
  });
}

export async function listModules(ctx: ToolContext, args: { course_id: string | number }): Promise<ToolResult> {
  const course = pathId(args.course_id);
  const [timeZone, page] = await Promise.all([
    ctx.timeZone(),
    ctx.client.paginate<CanvasModule>(
      `/courses/${course}/modules`,
      { "include[]": ["items", "content_details"] },
      { resource: `modules for course ${args.course_id}` },
    ),
  ]);

  // Canvas leaves `items` out when a module is large; fetch those separately.
  const modules = await mapLimit(page.items, 4, async (module) => {
    if (module.items || !module.items_count) return module;
    const items = await ctx.client.getAll<CanvasModuleItem>(
      `/courses/${course}/modules/${pathId(module.id)}/items`,
      { "include[]": ["content_details"] },
      { resource: `items in module "${module.name ?? module.id}"` },
    );
    return { ...module, items };
  });

  return {
    data: compact({
      course_id: String(args.course_id),
      time_zone: timeZone,
      count: modules.length,
      modules: modules.map((module) =>
        compact({
          id: module.id,
          name: module.name,
          state: module.state,
          unlocks: when(module.unlock_at, timeZone),
          items: (module.items ?? []).map((item) => summarizeItem(item, timeZone)),
        }),
      ),
      note: page.truncated ? "This course has more modules than were loaded; results may be incomplete." : undefined,
    }),
  };
}

/** Accepts a page slug, "front_page", or a full Canvas page URL and returns the slug. */
export function normalizePageRef(input: string): string {
  let ref = input.trim();
  const fromUrl = /\/pages\/([^/?#]+)/.exec(ref);
  if (fromUrl?.[1]) ref = fromUrl[1];
  else ref = ref.replace(/[?#].*$/, "").replace(/^\/+|\/+$/g, "");
  try {
    ref = decodeURIComponent(ref);
  } catch {
    // Not percent-encoded; use as is.
  }
  return ref;
}

export async function getPage(
  ctx: ToolContext,
  args: { course_id: string | number; page_url: string },
): Promise<ToolResult> {
  const ref = normalizePageRef(args.page_url);
  if (ref === "") throw new CanvasError("bad_request", "page_url is empty. Pass a page slug from list_modules, or \"front_page\".");

  const course = pathId(args.course_id);
  const isFrontPage = ref === "front_page" || ref === "front-page";
  const [timeZone, page] = await Promise.all([
    ctx.timeZone(),
    ctx.client.get<CanvasPage>(
      isFrontPage ? `/courses/${course}/front_page` : `/courses/${course}/pages/${encodeURIComponent(ref)}`,
      {},
      isFrontPage ? `the front page of course ${args.course_id}` : `page "${ref}" in course ${args.course_id}`,
    ),
  ]);

  const markdown = htmlToMarkdown(page.body, { baseUrl: ctx.client.baseUrl });
  return {
    data: compact({
      course_id: String(args.course_id),
      page_url: page.url,
      title: page.title,
      updated: when(page.updated_at, timeZone)?.local,
      html_url: page.html_url,
      note:
        markdown === ""
          ? page.locked_for_user
            ? `This page is locked for you right now.${page.lock_explanation ? ` ${htmlToMarkdown(page.lock_explanation)}` : ""}`
            : "This page has no text content."
          : undefined,
    }),
    markdown: markdown === "" ? undefined : `# ${page.title ?? ref}\n\n${markdown}`,
  };
}
