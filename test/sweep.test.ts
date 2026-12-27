import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error 脚本是普通的 JavaScript，没有类型声明。
import { findNamespace, listStoredObjects, sweep } from "../scripts/sweep.mjs";

const noSleep = async () => {};
const objectID = (n: number) => n.toString(16).padStart(64, "0");

test("SS-02：清扫只认存放课表的命名空间，找不到或不止一个都停下", async () => {
  const share = { id: "share", script: "straighta-share", class: "ShareObject" };
  const others = [
    { id: "quota", script: "straighta-share", class: "QuotaObject" },
    { id: "admin", script: "straighta-share", class: "AdminObject" },
    { id: "push", script: "straighta-push", class: "ShareObject" },
  ];
  const pages = (list: unknown[][]) => async (path: string) => {
    const page = Number(new URL(path, "https://x").searchParams.get("page"));
    return { result: list[page - 1], result_info: { total_pages: list.length } };
  };
  assert.equal(await findNamespace(pages([others, [share]])), "share", "在第二页也找得到");
  await assert.rejects(findNamespace(pages([others])));
  await assert.rejects(findNamespace(pages([[share, { ...share, id: "again" }]])));
});

test("SS-02：清扫翻完所有页，只留还有数据的对象，不重复", async () => {
  const requests: string[] = [];
  const pages: Record<string, { result: unknown[]; result_info: { cursor?: string } }> = {
    "": { result: [{ id: objectID(1), hasStoredData: true }, { id: objectID(2), hasStoredData: false }], result_info: { cursor: "b" } },
    b: { result: [{ id: objectID(3), hasStoredData: true }, { id: objectID(1), hasStoredData: true }], result_info: { cursor: "c" } },
    c: { result: [], result_info: { cursor: "d" } },
  };
  const ids = await listStoredObjects(async (path: string) => {
    requests.push(path);
    return pages[new URL(path, "https://x").searchParams.get("cursor") ?? ""];
  }, "ns");
  assert.deepEqual(ids, [objectID(1), objectID(3)]);
  assert.equal(requests.length, 3);
});

test("SS-02：清扫逐个触发到期检查，限流和网络错误重试，一直失败的记下来不挡住后面的", async () => {
  const waits: number[] = [];
  const answers: Record<string, (attempt: number) => { status: number; result?: string }> = {
    [objectID(1)]: () => ({ status: 200, result: "deleted" }),
    [objectID(2)]: (attempt) => (attempt === 1 ? { status: 429 } : { status: 200, result: "kept" }),
    [objectID(3)]: () => ({ status: 503 }),
    [objectID(4)]: (attempt) => {
      if (attempt === 1) throw new Error("offline");
      return { status: 200, result: "empty" };
    },
  };
  const attempts = new Map<string, number>();
  const summary = await sweep(
    Object.keys(answers),
    async (id: string) => {
      const attempt = (attempts.get(id) ?? 0) + 1;
      attempts.set(id, attempt);
      return answers[id]!(attempt);
    },
    { sleep: async (ms: number) => void waits.push(ms) },
  );
  assert.deepEqual(summary, { deleted: 1, kept: 1, empty: 1, failed: 1 });
  assert.deepEqual([...attempts.values()], [1, 2, 3, 2]);
  // 相邻两个对象之间留 250 毫秒，10 秒最多 40 个，低于边缘限流的 50 个（SS-06）。
  assert.equal(waits.filter((ms) => ms === 250).length, 3);
});

test("SS-09：运维令牌不对时第一个就停下，不把剩下的都试一遍", async () => {
  let calls = 0;
  await assert.rejects(
    sweep([objectID(1), objectID(2)], async () => (calls++, { status: 404 }), { sleep: noSleep }),
    /运维令牌/,
  );
  assert.equal(calls, 1);
});
