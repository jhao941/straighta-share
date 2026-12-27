import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
// @ts-ignore 脚本是普通的 .mjs，没有类型声明。
import { PRIVATE_FILES, findProblems, usePlaceholders } from "../scripts/private-files.mjs";

const REPO = new URL("..", import.meta.url).pathname;
const FILES = Object.keys(PRIVATE_FILES);

function emptyCheckout(t: { after(fn: () => void): void }) {
  const root = mkdtempSync(join(tmpdir(), "private-files-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of ["src", "public"]) mkdirSync(join(root, dir));
  for (const example of Object.values(PRIVATE_FILES) as string[]) cpSync(join(REPO, example), join(root, example), { recursive: true });
  return root;
}

test("SS-05：缺少词表或图片时能查出来；补上占位图后本地可以运行，但不能部署", (t) => {
  const root = emptyCheckout(t);
  assert.deepEqual(findProblems(root, { deploying: false }).missing, FILES);
  assert.deepEqual(usePlaceholders(root), FILES);
  assert.deepEqual(findProblems(root, { deploying: false }), { missing: [], placeholders: [] });
  assert.deepEqual(findProblems(root, { deploying: true }), { missing: [], placeholders: FILES });
});

test("补占位图不会覆盖已有的文件", (t) => {
  const root = emptyCheckout(t);
  writeFileSync(join(root, "public/card.jpg"), "真图");
  assert.ok(!usePlaceholders(root).includes("public/card.jpg"));
  assert.equal(readFileSync(join(root, "public/card.jpg"), "utf8"), "真图");
  assert.ok(!findProblems(root, { deploying: true }).placeholders.includes("public/card.jpg"));
});
