import { createContext, type ToolContext } from "../src/tools/context.js";
import { BASE_URL, mockCanvas, reply, type Handler, type MockCanvas, type MockReply } from "./helpers.js";

/** "Now" for every tool test: Tue, Dec 1, 2026, 10:00 AM EST. */
export const NOW = new Date("2026-12-01T15:00:00Z");

const UNAUTHORIZED: MockReply = {
  status: 401,
  body: { status: "unauthorized", errors: [{ message: "user not authorized to perform that action" }] },
};

export const courses = [
  { id: "101", name: "AE 301 Aerodynamics", course_code: "AE301", concluded: false, term: { id: "1", name: "Fall 2026" } },
  { id: "102", name: "HU 145 Themes in Humanities", course_code: "HU145", concluded: false, term: { id: "1", name: "Fall 2026" } },
  { id: "103", name: "MA 241 Calculus I", course_code: "MA241", concluded: true, term: { id: "0", name: "Spring 2026" } },
  { id: "104", name: "Restricted Seminar", course_code: "RS100", concluded: false },
];

const assignments101 = [
  {
    id: "1001",
    name: "Problem Set 9",
    due_at: "2026-12-04T04:59:00Z",
    unlock_at: "2026-11-27T05:00:00Z",
    lock_at: "2026-12-06T04:59:00Z",
    points_possible: 50,
    submission_types: ["online_upload"],
    allowed_extensions: ["pdf"],
    html_url: `${BASE_URL}/courses/101/assignments/1001`,
    description:
      '<h3>Instructions</h3><p>Solve problems <strong>9.1 to 9.6</strong>. Show all work.</p>' +
      '<script>track("view")</script><p>See the <a href="/courses/101/files/77/download">formula sheet</a>.</p>',
    rubric: [{ description: "Correctness", long_description: "<p>Right answers</p>", points: 40 }, { description: "Clarity", points: 10 }],
    submission: { workflow_state: "unsubmitted", submitted_at: null, missing: false },
  },
  {
    id: "1002",
    name: "Lab Report 3",
    due_at: "2026-11-25T04:59:00Z",
    points_possible: 100,
    submission_types: ["online_upload"],
    description: "<p>Write up the boundary layer lab.</p>",
    submission: { workflow_state: "unsubmitted", submitted_at: null, missing: true },
  },
  {
    id: "1003",
    name: "Wind Tunnel Project",
    due_at: null,
    points_possible: 200,
    submission_types: ["online_upload"],
    description: "<p>Final project report. See the syllabus for the schedule.</p>",
    submission: { workflow_state: "unsubmitted", submitted_at: null },
  },
  {
    id: "1004",
    name: "Problem Set 8",
    due_at: "2026-11-20T04:59:00Z",
    points_possible: 50,
    submission_types: ["online_upload"],
    description: null,
    submission: { workflow_state: "graded", submitted_at: "2026-11-19T20:00:00Z", score: 45, grade: "45" },
  },
  {
    id: "1005",
    name: "Final Exam",
    due_at: "2026-12-20T14:00:00Z",
    points_possible: 300,
    submission_types: ["on_paper"],
    description: "<p>In person.</p>",
    submission: { workflow_state: "unsubmitted", submitted_at: null },
  },
];

const assignments102 = [
  {
    id: "2001",
    name: "Essay 2",
    due_at: "2026-12-02T22:00:00Z",
    points_possible: 100,
    submission_types: ["online_text_entry"],
    description: "<p>1,200 words on a theme from the reading.</p>",
    submission: { workflow_state: "submitted", submitted_at: "2026-11-30T18:00:00Z", late: false },
  },
  {
    id: "2002",
    name: "Reading Response 1",
    due_at: "2026-09-01T04:59:00Z",
    points_possible: 10,
    submission_types: ["online_text_entry"],
    description: "<p>Short response.</p>",
    submission: { workflow_state: "unsubmitted", submitted_at: null, missing: true },
  },
];

const syllabus101 =
  "<style>p{margin:0}</style><h2>Course Schedule</h2>" +
  "<p>The Wind Tunnel Project report is due Friday, December 11 at 5:00 PM. Late work loses 10% per day.</p>" +
  "<p>Midterm exam: Oct 14 in class.</p>";

const pages101 = [
  {
    page_id: "501",
    url: "week-14-overview",
    title: "Week 14 Overview",
    html_url: `${BASE_URL}/courses/101/pages/week-14-overview`,
    updated_at: "2026-11-28T12:00:00Z",
    body: "<p>Project presentations happen in Week 15. Submit your project slides by Dec 9 at 11:59 PM.</p>",
  },
  { page_id: "502", url: "office-hours", title: "Office Hours", body: "<p>Tuesdays 2 to 4 PM in COAS 301.</p>" },
];

const announcements = [
  {
    id: "9001",
    title: "Project deadline extended",
    message: "<p>Good news: the wind tunnel project report is now due Dec 14 at noon instead.</p>",
    posted_at: "2026-11-30T14:00:00Z",
    context_code: "course_101",
    author: { display_name: "Dr. Rivera" },
    html_url: `${BASE_URL}/courses/101/discussion_topics/9001`,
  },
  {
    id: "9002",
    title: "Welcome back",
    message: "<p>Hope you had a good break.</p>",
    posted_at: "2026-11-29T14:00:00Z",
    context_code: "course_102",
    author: { display_name: "Prof. Chen" },
  },
];

const modules101 = [
  {
    id: "301",
    name: "Week 14",
    state: "started",
    items_count: 2,
    items: [
      { id: "1", title: "Week 14 Overview", type: "Page", page_url: "week-14-overview", html_url: `${BASE_URL}/courses/101/modules/items/1` },
      {
        id: "2",
        title: "Problem Set 9",
        type: "Assignment",
        content_id: "1001",
        content_details: { due_at: "2026-12-04T04:59:00Z", points_possible: 50 },
        completion_requirement: { type: "must_submit", completed: false },
      },
    ],
  },
  // Canvas omits `items` for large modules.
  { id: "302", name: "Week 15", state: "locked", unlock_at: "2026-12-07T05:00:00Z", items_count: 1 },
];

const calendarEvents = {
  event: [
    {
      id: "7001",
      title: "Final exam review session",
      start_at: "2026-12-10T19:00:00Z",
      end_at: "2026-12-10T20:30:00Z",
      location_name: "COAS 126",
      context_code: "course_101",
      description: "<p>Bring questions.</p>",
      type: "event",
    },
    { id: "7002", title: "Dentist", start_at: "2026-12-03T15:00:00Z", end_at: "2026-12-03T16:00:00Z", context_code: "user_42", type: "event" },
  ],
  assignment: [
    {
      id: "assignment_1001",
      title: "Problem Set 9",
      start_at: "2026-12-04T04:59:00Z",
      end_at: "2026-12-04T04:59:00Z",
      context_code: "course_101",
      type: "assignment",
      assignment: { id: "1001", points_possible: 50 },
    },
  ],
};

export interface School extends MockCanvas {
  ctx: ToolContext;
}

/** A small fake school. Pass `overrides` to replace or add routes for one test. */
export function school(overrides: Record<string, MockReply | Handler> = {}, options: { timeZone?: string } = {}): School {
  const canvas = mockCanvas({
    "/users/self/profile": reply({ id: "42", name: "Sam Student", time_zone: "America/New_York" }),
    "/courses": (url) =>
      reply(url.searchParams.get("enrollment_state") === "active" ? courses.filter((course) => course.id !== "103") : courses),
    "/courses/101": reply({ ...courses[0], syllabus_body: syllabus101 }),
    "/courses/102": reply({ ...courses[1], syllabus_body: null }),
    "/courses/101/assignments": reply(assignments101),
    "/courses/101/assignments/1001": reply(assignments101[0]),
    "/courses/101/assignments/1003": reply(assignments101[2]),
    "/courses/102/assignments": reply(assignments102),
    "/courses/104/assignments": UNAUTHORIZED,
    "/courses/101/pages": reply(pages101),
    "/courses/101/pages/week-14-overview": reply(pages101[0]),
    "/courses/101/front_page": reply({ url: "home", title: "Welcome to AE 301", body: "<p>Start here.</p>" }),
    "/courses/101/modules": reply(modules101),
    "/courses/101/modules/302/items": reply([{ id: "3", title: "Project Slides", type: "Assignment", content_id: "1006" }]),
    "/announcements": (url) => {
      const codes = url.searchParams.getAll("context_codes[]");
      const since = new Date(url.searchParams.get("start_date") ?? 0).getTime();
      return reply(
        announcements.filter((item) => codes.includes(item.context_code) && new Date(item.posted_at).getTime() >= since),
      );
    },
    "/calendar_events": (url) => {
      const codes = url.searchParams.getAll("context_codes[]");
      const type = url.searchParams.get("type") === "assignment" ? "assignment" : "event";
      return reply(calendarEvents[type].filter((event) => codes.includes(event.context_code)));
    },
    ...overrides,
  });

  const ctx = createContext({ client: canvas.client, now: () => NOW, timeZone: options.timeZone });
  return { ...canvas, ctx };
}
