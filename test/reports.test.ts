import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_REPORTS_PER_SHARE, REPORT_RETENTION_MS, ReportInbox, isReportReason } from "../src/reports.ts";
import { MemoryKV } from "./support.ts";

const T0 = Date.UTC(2026, 11, 16, 3, 0, 0);

test("SS-08：只记编号、原因、时间", async () => {
  const kv = new MemoryKV();
  const inbox = new ReportInbox(kv);
  assert.equal(await inbox.add("a7Kq2ZxP9m", "abuse", T0), "recorded");
  assert.deepEqual(inbox.list(), [{ shareID: "a7Kq2ZxP9m", entries: [{ reason: "abuse", at: T0 }], resolution: null, latestSeq: 1 }]);
  assert.ok(kv.alarm !== null, "排了清理闹钟");
});

test("SS-08：第 6 次举报不增加记录", async () => {
  const inbox = new ReportInbox(new MemoryKV());
  for (let i = 0; i < MAX_REPORTS_PER_SHARE; i++) assert.equal(await inbox.add("a7Kq2ZxP9m", "sexual", T0 + i), "recorded");
  assert.equal(await inbox.add("a7Kq2ZxP9m", "sexual", T0 + 99), "ignored");
  assert.equal(inbox.list()[0]?.entries.length, MAX_REPORTS_PER_SHARE);
});

test("SS-08：30 天清理，清完不再排闹钟", async () => {
  const kv = new MemoryKV();
  const inbox = new ReportInbox(kv);
  await inbox.add("a7Kq2ZxP9m", "privacy", T0);
  await inbox.add("b8Lr3AyQ1n", "other", T0 + REPORT_RETENTION_MS / 2);
  kv.alarm = null;
  await inbox.cleanUp(T0 + REPORT_RETENTION_MS);
  assert.deepEqual(
    inbox.list().map((item) => item.shareID),
    ["b8Lr3AyQ1n"],
  );
  assert.ok(kv.alarm !== null);
  kv.alarm = null;
  await inbox.cleanUp(T0 + REPORT_RETENTION_MS * 2);
  assert.deepEqual(inbox.list(), []);
  assert.equal(kv.alarm, null);
});

test("原因只收固定几项", () => {
  assert.ok(isReportReason("abuse"));
  assert.ok(!isReportReason("spam"));
  assert.ok(!isReportReason(1));
});

test("SS-15：每条举报只推送一次，按原因汇总", async () => {
  const inbox = new ReportInbox(new MemoryKV());
  assert.equal(inbox.unnotified().count, 0);
  await inbox.add("a7Kq2ZxP9m", "sexual", T0);
  await inbox.add("a7Kq2ZxP9m", "sexual", T0 + 1);
  await inbox.add("b8Lr3AyQ1n", "abuse", T0 + 2);
  const batch = inbox.unnotified();
  assert.deepEqual({ count: batch.count, reasons: batch.reasons }, { count: 3, reasons: { sexual: 2, abuse: 1 } });
  inbox.markNotified(batch.through);
  assert.equal(inbox.unnotified().count, 0);
});

test("SS-15：推送没发出去时不标记，下一轮重发", async () => {
  const inbox = new ReportInbox(new MemoryKV());
  await inbox.add("a7Kq2ZxP9m", "other", T0);
  assert.equal(inbox.unnotified().count, 1);
  assert.equal(inbox.unnotified().count, 1);
});

test("SS-15：读出一批之后、标记之前同一毫秒又来一条，标记不会吞掉它", async () => {
  const inbox = new ReportInbox(new MemoryKV());
  await inbox.add("a7Kq2ZxP9m", "abuse", T0);
  const batch = inbox.unnotified();
  // Worker 里的时钟在等待网络时不走：推送请求发出期间到达的举报，时间可能和上一批完全相同。
  await inbox.add("b8Lr3AyQ1n", "sexual", T0);
  inbox.markNotified(batch.through);
  assert.deepEqual(inbox.unnotified().reasons, { sexual: 1 });
});

test("SS-16：处理过的不再待处理；之后又有新举报，重新待处理", async () => {
  const inbox = new ReportInbox(new MemoryKV());
  await inbox.add("a7Kq2ZxP9m", "abuse", T0);
  await inbox.add("b8Lr3AyQ1n", "other", T0);
  assert.equal(inbox.resolve("a7Kq2ZxP9m", "dismissed", T0 + 10, inbox.pending()[0]?.latestSeq as number), true);
  assert.deepEqual(
    inbox.pending().map((item) => item.shareID),
    ["b8Lr3AyQ1n"],
  );
  assert.equal(inbox.list().find((item) => item.shareID === "a7Kq2ZxP9m")?.resolution, "dismissed");
  await inbox.add("a7Kq2ZxP9m", "sexual", T0 + 20);
  assert.deepEqual(inbox.pending().map((item) => item.shareID).sort(), ["a7Kq2ZxP9m", "b8Lr3AyQ1n"]);
  assert.equal(inbox.resolve("zzzzzzzzzz", "dismissed", T0, 99), false);
});

test("SS-16：处理和新举报交错：处理页打开后才到的举报，点了处理仍然待处理", async () => {
  const inbox = new ReportInbox(new MemoryKV());
  await inbox.add("a7Kq2ZxP9m", "abuse", T0);
  const seen = inbox.pending()[0]?.latestSeq as number;
  // 看处理页的同时又来一条，然后才点「不用处理」。
  await inbox.add("a7Kq2ZxP9m", "sexual", T0);
  inbox.resolve("a7Kq2ZxP9m", "dismissed", T0, seen);
  assert.deepEqual(
    inbox.pending().map((item) => item.entries.map((entry) => entry.reason)),
    [["abuse", "sexual"]],
  );
});

/** 记下读、写、列举的次数；Durable Object 按行计费，这几项就是用量。 */
class CountingKV extends MemoryKV {
  reads = 0;
  writes = 0;
  listings = 0;
  override get(key: string): any {
    this.reads++;
    return super.get(key);
  }
  override put(key: string, value: unknown): void {
    this.writes++;
    super.put(key, value);
  }
  override keys(): string[] {
    this.listings++;
    return super.keys();
  }
}

test("SS-15：没有新举报时，检查一次不翻已有记录", async () => {
  const kv = new CountingKV();
  const inbox = new ReportInbox(kv);
  for (let i = 0; i < 100; i++) await inbox.add(`id${String(i).padStart(8, "0")}`, "abuse", T0 + i);
  inbox.markNotified(inbox.unnotified().through);
  kv.reads = kv.listings = 0;
  assert.equal(inbox.unnotified().count, 0);
  assert.equal(kv.listings, 0);
  assert.ok(kv.reads <= 2, `读了 ${kv.reads} 次`);
});

test("SS-08：清理时没到期的记录不重写", async () => {
  const kv = new CountingKV();
  const inbox = new ReportInbox(kv);
  for (let i = 0; i < 100; i++) await inbox.add(`id${String(i).padStart(8, "0")}`, "abuse", T0 + i);
  kv.writes = 0;
  await inbox.cleanUp(T0 + 24 * 3600 * 1000);
  assert.equal(kv.writes, 0);
  assert.equal(inbox.list().length, 100);
});
