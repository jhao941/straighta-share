import assert from "node:assert/strict";
import { test } from "node:test";
import { sourceKey } from "../src/ip.ts";
import { QuotaKeeper, SITE_DAILY_LIMIT, SOURCE_DAILY_LIMIT } from "../src/quota.ts";
import { MemoryKV } from "./support.ts";

const DAY = Date.UTC(2026, 11, 16, 3, 0, 0);
const NEXT_DAY = Date.UTC(2026, 11, 17, 0, 0, 0);

test("IPv6 按 /64 计，IPv4 和映射地址按单个地址计", () => {
  assert.equal(sourceKey("2408:8207:1851:a2b0:1c2d:3e4f:5a6b:7c8d"), "2408:8207:1851:a2b0::/64");
  assert.equal(sourceKey("2408:8207:1851:a2b0::1"), "2408:8207:1851:a2b0::/64");
  assert.equal(sourceKey("2408:8207::a2b0:1"), "2408:8207:0:0::/64");
  assert.equal(sourceKey("2408:08207:0001:00b0::1".replace("08207", "8207")), "2408:8207:1:b0::/64");
  assert.equal(sourceKey("203.0.113.7"), "203.0.113.7");
  assert.equal(sourceKey("::ffff:203.0.113.7"), "203.0.113.7");
  assert.equal(sourceKey(null), "unknown");
});

test("SS-14：同一来源第 200 次成功、第 201 次被拒；另一个来源不受影响", async () => {
  const quota = new QuotaKeeper(new MemoryKV());
  for (let i = 0; i < SOURCE_DAILY_LIMIT; i++) {
    assert.equal((await quota.reserve("203.0.113.7", DAY)).status, "ok", `第 ${i + 1} 次`);
  }
  assert.equal((await quota.reserve("203.0.113.7", DAY)).status, "source-full");
  assert.equal((await quota.reserve("198.51.100.1", DAY)).status, "ok");
});

test("SS-14：同一 /64 里的两个地址合计", async () => {
  const quota = new QuotaKeeper(new MemoryKV());
  for (let i = 0; i < SOURCE_DAILY_LIMIT; i++) {
    const ip = i % 2 === 0 ? "2408:8207:1851:a2b0::1" : "2408:8207:1851:a2b0:ffff::9";
    assert.equal((await quota.reserve(sourceKey(ip), DAY)).status, "ok");
  }
  assert.equal((await quota.reserve(sourceKey("2408:8207:1851:a2b0::abcd"), DAY)).status, "source-full");
});

test("SS-14：并发到达上限时不超发", async () => {
  const quota = new QuotaKeeper(new MemoryKV());
  const outcomes = await Promise.all(
    Array.from({ length: SOURCE_DAILY_LIMIT + 30 }, () => quota.reserve("203.0.113.7", DAY)),
  );
  assert.equal(outcomes.filter((o) => o.status === "ok").length, SOURCE_DAILY_LIMIT);
});

test("SS-13：全站第 5,000 次成功、第 5,001 次被拒，并发也不超发", async () => {
  const quota = new QuotaKeeper(new MemoryKV());
  const outcomes = await Promise.all(
    Array.from({ length: SITE_DAILY_LIMIT + 50 }, (_, i) => quota.reserve(`10.0.${i >> 8}.${i & 255}`, DAY)),
  );
  assert.equal(outcomes.filter((o) => o.status === "ok").length, SITE_DAILY_LIMIT);
  assert.equal((await quota.reserve("198.51.100.1", DAY)).status, "site-full");
});

test("SS-13/SS-14：跨过 UTC 零点恢复，前一天的密钥和计数都已删除", async () => {
  const kv = new MemoryKV();
  const quota = new QuotaKeeper(kv);
  for (let i = 0; i < SOURCE_DAILY_LIMIT; i++) await quota.reserve("203.0.113.7", DAY);
  const oldSecret = kv.get("secret");
  const oldKeys = kv.keys().filter((key) => key.startsWith("source:"));
  assert.equal((await quota.reserve("203.0.113.7", NEXT_DAY - 1)).status, "source-full");

  assert.equal((await quota.reserve("203.0.113.7", NEXT_DAY)).status, "ok");
  assert.notEqual(kv.get("secret"), oldSecret);
  for (const key of oldKeys) assert.equal(kv.get(key), undefined);
  assert.equal(kv.get("total"), 1);
});

test("SS-14：存储里找不到原始 IP", async () => {
  const kv = new MemoryKV();
  const quota = new QuotaKeeper(kv);
  const ip = "2408:8207:1851:a2b0::1";
  await quota.reserve(sourceKey(ip), DAY);
  await quota.reserve("203.0.113.7", DAY);
  const dump = JSON.stringify([...kv.map.entries()]);
  // 密钥和摘要本身是十六进制，只查带冒号和点的片段，否则随机值偶尔会碰巧含有「a2b0」。
  for (const fragment of ["2408:", ":8207", "a2b0:", "203.0.113.7", sourceKey(ip)]) assert.ok(!dump.includes(fragment), fragment);
});

test("只有创建成功才计数：退回的名额可以再用，跨日的退回被忽略", async () => {
  const kv = new MemoryKV();
  const quota = new QuotaKeeper(kv);
  const first = await quota.reserve("203.0.113.7", DAY);
  assert.equal(first.status, "ok");
  if (first.status !== "ok") return;
  quota.release(first.ticket);
  assert.equal(kv.get("total"), 0);
  assert.equal(kv.keys().filter((key) => key.startsWith("source:")).length, 0);

  const second = await quota.reserve("203.0.113.7", DAY);
  await quota.reserve("203.0.113.7", NEXT_DAY);
  if (second.status === "ok") quota.release(second.ticket);
  assert.equal(kv.get("total"), 1, "前一天的退回不影响新的一天");
});

test("每日报告：换日后还能读到前一天的总数，读不到更早的；不留来源摘要", async () => {
  const kv = new MemoryKV();
  const keeper = new QuotaKeeper(kv);
  const day1 = Date.UTC(2026, 11, 15, 10);
  const day2 = Date.UTC(2026, 11, 16, 10);
  const day3 = Date.UTC(2026, 11, 17, 10);
  await keeper.reserve("203.0.113.1", day1);
  await keeper.reserve("203.0.113.2", day1);
  assert.equal(keeper.createdOn("2026-12-15"), 2);
  await keeper.reserve("203.0.113.1", day2);
  assert.equal(keeper.createdOn("2026-12-15"), 2);
  assert.equal(keeper.createdOn("2026-12-16"), 1);
  assert.deepEqual(kv.keys().filter((key) => key.startsWith("source:")).length, 1, "前一天的来源摘要已删除");
  await keeper.reserve("203.0.113.1", day3);
  assert.equal(keeper.createdOn("2026-12-15"), 0);
  assert.equal(keeper.createdOn("2026-12-16"), 1);
});

test("SS-13/SS-14：零点前的请求晚到，不会把新一天的计数清零", async () => {
  const quota = new QuotaKeeper(new MemoryKV());
  await quota.reserve("203.0.113.7", NEXT_DAY);
  await quota.reserve("203.0.113.7", NEXT_DAY);
  assert.equal((await quota.reserve("198.51.100.1", NEXT_DAY - 1)).status, "ok");
  await quota.reserve("203.0.113.7", NEXT_DAY);
  assert.equal(quota.createdOn("2026-12-17"), 4);
});

test("SS-14：到了 UTC 零点，即使没有新请求也删掉前一天的密钥和来源摘要", async () => {
  const kv = new MemoryKV();
  const quota = new QuotaKeeper(kv);
  await quota.reserve("203.0.113.7", DAY);
  assert.equal(kv.alarm, NEXT_DAY);
  await quota.closeDay(NEXT_DAY);
  assert.deepEqual(kv.keys(), ["previous"]);
  assert.equal(quota.createdOn("2026-12-16"), 1, "每日报告仍能读到前一天的总数");

  assert.equal((await quota.reserve("203.0.113.7", NEXT_DAY)).status, "ok");
  assert.equal(quota.createdOn("2026-12-16"), 1);
  assert.equal(quota.createdOn("2026-12-17"), 1);
});
