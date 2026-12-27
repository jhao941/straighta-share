import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { checkShareDocument, userText } from "../src/document.ts";

/** App 测试产出的样例（跨仓库约定）。改文档格式时两边一起改。 */
export function sample(): any {
  return JSON.parse(readFileSync(new URL("./fixtures/sample-share.json", import.meta.url), "utf8"));
}

function rejects(mutate: (document: any) => void, reason: RegExp) {
  const document = sample();
  mutate(document);
  const result = checkShareDocument(document);
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.error, reason);
}

test("App 产出的样例通过", () => {
  assert.equal(checkShareDocument(sample()).ok, true);
});

test("多一个字段就拒绝，包括 generatedBy", () => {
  rejects((d) => (d.extra = 1), /\$\.extra is not allowed/);
  rejects((d) => (d.generatedBy = { appName: "StraightA" }), /generatedBy is not allowed/);
  rejects((d) => (d.schedule.courses[0].note = "x"), /note is not allowed/);
  rejects((d) => (d.schedule.courses[2].change.extra = true), /change\.extra is not allowed/);
});

test("错一个类型就拒绝", () => {
  rejects((d) => (d.schedule.totalWeeks = "18"), /totalWeeks must be an integer/);
  rejects((d) => (d.schedule.courses[0].weekday = 2.5), /weekday must be an integer/);
  rejects((d) => (d.schedule.courses[0].weeks = [1, "2"]), /weeks\[1\] must be an integer/);
  rejects((d) => (d.schedule.courses[0].teacher = null), /teacher must be a string/);
  rejects((d) => (d.exportedAt = "2026"), /exportedAt must be a number/);
  rejects((d) => (d.schedule.courses[1].sundayAnchor = "pending"), /sundayAnchor has an unknown value/);
  rejects((d) => (d.schedule.courses = {}), /courses must be an array/);
  rejects((d) => delete d.schedule.rules, /rules is required/);
});

test("格式标识不符、未知版本都拒绝", () => {
  rejects((d) => (d.formatIdentifier = "com.example.other"), /unknown format/);
  rejects((d) => (d.formatVersion = 2), /unknown format version/);
});

test("周日课缺归属就拒绝，非周日课可以不带", () => {
  rejects((d) => delete d.schedule.courses[1].sundayAnchor, /courses\[1\]\.sundayAnchor is required on Sunday/);
  rejects(
    (d) => delete d.schedule.courses[2].change.originalSundayAnchor,
    /courses\[2\]\.change\.originalSundayAnchor is required on Sunday/,
  );
  const document = sample();
  assert.equal(document.schedule.courses[0].sundayAnchor, undefined);
  assert.equal(checkShareDocument(document).ok, true);
});

test("课名是 200 个带肤色的 emoji 也通过：字数不归服务器管", () => {
  const document = sample();
  document.schedule.courses[0].name = "👍🏽".repeat(200);
  assert.equal(checkShareDocument(document).ok, true);
});

test("词表检查覆盖课表名、课名、教室、教师和调课前的教室", () => {
  const result = checkShareDocument(sample());
  assert.ok(result.ok);
  if (!result.ok) return;
  const texts = userText(result.document);
  for (const expected of ["大二上学期", "人工智能导论", "信息楼508", "陈明远", "理教A101"]) {
    assert.ok(texts.includes(expected), expected);
  }
});
