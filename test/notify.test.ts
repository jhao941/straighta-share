import assert from "node:assert/strict";
import { test } from "node:test";
import { REVIEW_URL, barkNotifier, notifyNewReports, type Notification } from "../src/notify.ts";
import { ReportInbox } from "../src/reports.ts";
import { MemoryKV } from "./support.ts";

const T0 = Date.UTC(2026, 11, 16, 3, 0, 0);

function source(inbox: ReportInbox) {
  return { unnotified: async () => inbox.unnotified(), markNotified: async (n: number) => inbox.markNotified(n) };
}

test("SS-15：有新举报才推送；通知里没有编号和课表内容", async () => {
  const inbox = new ReportInbox(new MemoryKV());
  const sent: Notification[] = [];
  const notify = async (n: Notification) => (sent.push(n), true);
  assert.equal(await notifyNewReports(source(inbox), notify), "none");
  await inbox.add("a7Kq2ZxP9m", "sexual", T0);
  await inbox.add("b8Lr3AyQ1n", "abuse", T0);
  assert.equal(await notifyNewReports(source(inbox), notify), "sent");
  assert.equal(sent.length, 1);
  assert.equal(sent[0]?.url, REVIEW_URL);
  assert.equal(sent[0]?.body, "2 条：色情低俗 1、辱骂或骚扰 1。点开处理。");
  assert.ok(!JSON.stringify(sent).includes("a7Kq2ZxP9m") && !JSON.stringify(sent).includes("b8Lr3AyQ1n"));
  assert.equal(await notifyNewReports(source(inbox), notify), "none", "同一批不重复推送");
});

test("SS-15：推送失败时下一轮重发", async () => {
  const inbox = new ReportInbox(new MemoryKV());
  await inbox.add("a7Kq2ZxP9m", "other", T0);
  assert.equal(await notifyNewReports(source(inbox), async () => false), "failed");
  const sent: Notification[] = [];
  assert.equal(await notifyNewReports(source(inbox), async (n) => (sent.push(n), true)), "sent");
  assert.equal(sent[0]?.body, "1 条：其他 1。点开处理。");
});

test("Bark：按文档的 JSON 接口发送；非 2xx 或网络错误都算没发出去", async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const ok = barkNotifier("KEY123", undefined, (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response("{}", { status: 200 });
  }) as typeof fetch);
  assert.equal(await ok({ title: "t", body: "b", url: REVIEW_URL }), true);
  assert.equal(calls[0]?.url, "https://api.day.app/push");
  assert.deepEqual(JSON.parse(calls[0]?.init.body as string), { device_key: "KEY123", group: "满绩课表", title: "t", body: "b", url: REVIEW_URL });
  assert.equal(await barkNotifier("K", undefined, (async () => new Response("", { status: 500 })) as typeof fetch)({ title: "t", body: "b" }), false);
  assert.equal(await barkNotifier("K", undefined, (async () => { throw new Error("offline"); }) as typeof fetch)({ title: "t", body: "b" }), false);
});
