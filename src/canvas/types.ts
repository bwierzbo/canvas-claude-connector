/**
 * The subset of Canvas REST API fields this server reads. IDs are strings because the
 * client requests `application/json+canvas-string-ids`.
 */

export interface CanvasTerm {
  id: string;
  name?: string;
  start_at?: string | null;
  end_at?: string | null;
}

export interface CanvasCourse {
  id: string;
  name?: string;
  course_code?: string;
  workflow_state?: string;
  start_at?: string | null;
  end_at?: string | null;
  time_zone?: string;
  term?: CanvasTerm;
  concluded?: boolean;
  access_restricted_by_date?: boolean;
  syllabus_body?: string | null;
  default_view?: string;
}

export interface CanvasSubmission {
  workflow_state?: string;
  submitted_at?: string | null;
  graded_at?: string | null;
  score?: number | null;
  grade?: string | null;
  late?: boolean;
  missing?: boolean;
  excused?: boolean | null;
  attempt?: number | null;
}

export interface CanvasRubricCriterion {
  description?: string;
  long_description?: string;
  points?: number;
}

export interface CanvasAssignment {
  id: string;
  course_id?: string;
  name?: string;
  description?: string | null;
  due_at?: string | null;
  lock_at?: string | null;
  unlock_at?: string | null;
  points_possible?: number | null;
  grading_type?: string;
  submission_types?: string[];
  allowed_extensions?: string[];
  allowed_attempts?: number | null;
  html_url?: string;
  published?: boolean;
  locked_for_user?: boolean;
  lock_explanation?: string;
  has_submitted_submissions?: boolean;
  is_quiz_assignment?: boolean;
  quiz_id?: string;
  submission?: CanvasSubmission | null;
  rubric?: CanvasRubricCriterion[];
  updated_at?: string | null;
}

export interface CanvasModuleItem {
  id: string;
  title?: string;
  type?: string;
  position?: number;
  indent?: number;
  content_id?: string;
  page_url?: string;
  html_url?: string;
  external_url?: string;
  completion_requirement?: { type?: string; completed?: boolean };
  content_details?: {
    due_at?: string | null;
    unlock_at?: string | null;
    lock_at?: string | null;
    points_possible?: number | null;
    locked_for_user?: boolean;
  };
}

export interface CanvasModule {
  id: string;
  name?: string;
  position?: number;
  unlock_at?: string | null;
  state?: string;
  items_count?: number;
  items?: CanvasModuleItem[];
}

export interface CanvasPage {
  page_id?: string;
  url?: string;
  title?: string;
  body?: string | null;
  updated_at?: string | null;
  html_url?: string;
  front_page?: boolean;
  locked_for_user?: boolean;
  lock_explanation?: string;
}

export interface CanvasAnnouncement {
  id: string;
  title?: string;
  message?: string | null;
  posted_at?: string | null;
  delayed_post_at?: string | null;
  context_code?: string;
  html_url?: string;
  author?: { display_name?: string };
  user_name?: string;
}

export interface CanvasCalendarEvent {
  id: string;
  title?: string;
  description?: string | null;
  start_at?: string | null;
  end_at?: string | null;
  all_day?: boolean;
  all_day_date?: string | null;
  location_name?: string | null;
  context_code?: string;
  html_url?: string;
  type?: string;
  workflow_state?: string;
  assignment?: CanvasAssignment;
}

export interface CanvasProfile {
  id: string;
  name?: string;
  time_zone?: string;
}
