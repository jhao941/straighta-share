// 课表文档的结构校验（SS-04）。只查结构：字段白名单、类型、格式标识与版本、周日课的归属。
// 字数、课程数、节次与调课是否自洽由 App 读取时判断（OL-03），这里不重复。

export const FORMAT_IDENTIFIER = "com.hao941.straighta.schedule";
export const KNOWN_FORMAT_VERSIONS: readonly number[] = [1];
/** 256 KB。28 门课约 8 KB，真实课表远到不了。 */
export const MAX_DOCUMENT_BYTES = 262_144;

const SUNDAY_ANCHORS = ["following", "preceding"] as const;
const CHANGE_KINDS = ["regular", "rescheduled", "cancelled"] as const;

type Spec =
  | { kind: "string" }
  | { kind: "integer" }
  | { kind: "number" }
  | { kind: "enum"; values: readonly string[] }
  | { kind: "array"; element: Spec }
  | { kind: "object"; fields: Record<string, Field> };
type Field = { spec: Spec; optional?: boolean };

const string: Spec = { kind: "string" };
const integer: Spec = { kind: "integer" };
const number: Spec = { kind: "number" };
const object = (fields: Record<string, Field | Spec>): Spec => ({
  kind: "object",
  fields: Object.fromEntries(
    Object.entries(fields).map(([key, value]) => [key, "spec" in value ? value : { spec: value }]),
  ),
});
const optional = (spec: Spec): Field => ({ spec, optional: true });
const array = (element: Spec): Spec => ({ kind: "array", element });

const changeSpec = object({
  kind: { kind: "enum", values: CHANGE_KINDS },
  originalWeek: integer,
  originalWeekday: integer,
  originalStartPeriod: integer,
  originalEndPeriod: integer,
  originalLocation: string,
  groupReference: string,
  changedAt: number,
  originalSundayAnchor: optional({ kind: "enum", values: SUNDAY_ANCHORS }),
});

const courseSpec = object({
  name: string,
  location: string,
  teacher: string,
  weekday: integer,
  startPeriod: integer,
  endPeriod: integer,
  weeks: array(integer),
  colorHex: string,
  sundayAnchor: optional({ kind: "enum", values: SUNDAY_ANCHORS }),
  change: optional(changeSpec),
});

/** `generatedBy` 不在白名单里：分享不带 App 版本（SL-01）。 */
const documentSpec = object({
  formatIdentifier: string,
  formatVersion: integer,
  exportedAt: number,
  schedule: object({
    name: string,
    startDate: object({ year: integer, month: integer, day: integer }),
    totalWeeks: integer,
    periods: array(object({ period: integer, startTime: string, endTime: string })),
    rules: object({
      lessonDuration: integer,
      breakDuration: integer,
      longBreaks: array(object({ afterPeriod: integer, duration: integer })),
    }),
    courses: array(courseSpec),
  }),
});

export interface ShareCourse {
  name: string;
  location: string;
  teacher: string;
  weekday: number;
  sundayAnchor?: string;
  change?: { originalWeekday: number; originalLocation: string; originalSundayAnchor?: string };
}

export interface ShareDocument {
  formatIdentifier: string;
  formatVersion: number;
  schedule: { name: string; courses: ShareCourse[] };
}

export type DocumentCheck = { ok: true; document: ShareDocument } | { ok: false; error: string };

export function checkShareDocument(value: unknown): DocumentCheck {
  const structural = check(documentSpec, value, "$");
  if (structural) return { ok: false, error: structural };
  const document = value as ShareDocument;
  if (document.formatIdentifier !== FORMAT_IDENTIFIER) return { ok: false, error: "unknown format" };
  if (!KNOWN_FORMAT_VERSIONS.includes(document.formatVersion)) return { ok: false, error: "unknown format version" };
  for (const [index, course] of document.schedule.courses.entries()) {
    // 周日课不带归属就不知道是哪一个周日（SL-03、OL-03）。
    if (course.weekday === 7 && course.sundayAnchor === undefined) {
      return { ok: false, error: `$.schedule.courses[${index}].sundayAnchor is required on Sunday` };
    }
    if (course.change?.originalWeekday === 7 && course.change.originalSundayAnchor === undefined) {
      return { ok: false, error: `$.schedule.courses[${index}].change.originalSundayAnchor is required on Sunday` };
    }
  }
  return { ok: true, document };
}

/** 文档里所有用户写的文字，词表检查用（SS-05）。 */
export function userText(document: ShareDocument): string[] {
  const texts = [document.schedule.name];
  for (const course of document.schedule.courses) {
    texts.push(course.name, course.location, course.teacher);
    if (course.change) texts.push(course.change.originalLocation);
  }
  return texts;
}

function check(spec: Spec, value: unknown, path: string): string | null {
  switch (spec.kind) {
    case "string":
      return typeof value === "string" ? null : `${path} must be a string`;
    case "integer":
      return Number.isSafeInteger(value) ? null : `${path} must be an integer`;
    case "number":
      return typeof value === "number" && Number.isFinite(value) ? null : `${path} must be a number`;
    case "enum":
      return typeof value === "string" && spec.values.includes(value) ? null : `${path} has an unknown value`;
    case "array": {
      if (!Array.isArray(value)) return `${path} must be an array`;
      for (const [index, element] of value.entries()) {
        const problem = check(spec.element, element, `${path}[${index}]`);
        if (problem) return problem;
      }
      return null;
    }
    case "object": {
      if (typeof value !== "object" || value === null || Array.isArray(value)) return `${path} must be an object`;
      const record = value as Record<string, unknown>;
      for (const key of Object.keys(record)) {
        if (!Object.hasOwn(spec.fields, key)) return `${path}.${key} is not allowed`;
      }
      for (const [key, field] of Object.entries(spec.fields)) {
        if (!Object.hasOwn(record, key)) {
          if (field.optional) continue;
          return `${path}.${key} is required`;
        }
        const problem = check(field.spec, record[key], `${path}.${key}`);
        if (problem) return problem;
      }
      return null;
    }
  }
}
