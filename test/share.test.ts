import assert from "node:assert/strict";
import { test } from "node:test";
import { DELETE_RETRY_MS, SHARE_LIFETIME_MS, ShareKeeper } from "../src/share.ts";
import { MemoryShareStore } from "./support.ts";

const T0 = Date.UTC(2026, 11, 16, 4, 0, 0);
const DOC = '{"schedule":"A"}';

async function created(store = new MemoryShareStore()) {
  const keeper = new ShareKeeper(store);
  assert.deepEqual(await keeper.create(DOC, T0), { status: "created", expiresAt: T0 + SHARE_LIFETIME_MS });
  return { store, keeper };
}

test("SS-02：到期前 1 毫秒可读，到期那一刻 404，闹钟没执行也一样", async () => {
  const { store, keeper } = await created();
  assert.equal(store.alarm, T0 + SHARE_LIFETIME_MS);
  assert.equal(keeper.read(T0 + SHARE_LIFETIME_MS - 1), DOC);
  assert.equal(keeper.read(T0 + SHARE_LIFETIME_MS), null);
  assert.ok(store.record, "闹钟还没执行，内容仍在存储里");
});

test("SS-02：闹钟到点删除内容和闹钟", async () => {
  const { store, keeper } = await created();
  assert.equal(await keeper.expire(T0 + SHARE_LIFETIME_MS), "deleted");
  assert.equal(store.record, undefined);
  assert.equal(store.alarm, null);
});

test("SS-02：闹钟提前触发时只重新排期，不删", async () => {
  const { store, keeper } = await created();
  assert.equal(await keeper.expire(T0 + 1000), "kept");
  assert.equal(keeper.read(T0 + 1000), DOC);
  assert.equal(store.alarm, T0 + SHARE_LIFETIME_MS);
});

test("SS-02：删除连续失败 7 次，每次都排好下一次，第 8 次删掉", async () => {
  const { store, keeper } = await created();
  store.failClear = 7;
  let now = T0 + SHARE_LIFETIME_MS;
  for (let attempt = 1; attempt <= 7; attempt++) {
    assert.equal(await keeper.expire(now), "kept");
    assert.equal(store.alarm, now + DELETE_RETRY_MS, `第 ${attempt} 次失败后排了下一次`);
    assert.equal(keeper.read(now), null);
    now = store.alarm!;
  }
  assert.equal(await keeper.expire(now), "deleted");
  assert.equal(store.record, undefined);
});

test("SS-02：删除和重新排期都失败时抛错，之后清扫能删掉", async () => {
  const { store, keeper } = await created();
  store.failAlarm = 1;
  store.failClear = 1;
  const at = T0 + SHARE_LIFETIME_MS;
  await assert.rejects(keeper.expire(at));
  assert.ok(store.record);
  assert.equal(await keeper.expire(at + 3600 * 1000), "deleted", "清扫脚本走同一个入口");
  assert.equal(store.record, undefined);
});

test("SS-02：闹钟设置失败时创建失败，不留内容", async () => {
  const store = new MemoryShareStore();
  store.failAlarm = 1;
  const keeper = new ShareKeeper(store);
  await assert.rejects(keeper.create(DOC, T0));
  assert.equal(store.record, undefined);
  assert.equal(keeper.read(T0), null);
});

test("SS-02：闹钟设置失败、删除也失败时，留下的记录读不到，清扫能删掉", async () => {
  const store = new MemoryShareStore();
  store.failAlarm = 1;
  store.failClear = 1;
  const keeper = new ShareKeeper(store);
  await assert.rejects(keeper.create(DOC, T0));
  assert.equal(store.record?.state, "pending");
  assert.equal(keeper.read(T0), null);
  assert.equal(await keeper.expire(T0 + 3600 * 1000), "deleted");
  assert.equal(store.record, undefined);
});

test("SS-01：两个创建请求同时拿到同一个编号，只有一个占用成功，先占的内容完好", async () => {
  const store = new MemoryShareStore();
  let release!: () => void;
  store.alarmGate = new Promise((resolve) => (release = resolve));
  const first = new ShareKeeper(store).create('{"schedule":"first"}', T0);
  const second = new ShareKeeper(store).create('{"schedule":"second"}', T0 + 5);
  release();
  const outcomes = await Promise.all([first, second]);
  assert.deepEqual(
    outcomes.map((o) => o.status),
    ["created", "taken"],
  );
  assert.equal(new ShareKeeper(store).read(T0 + 10), '{"schedule":"first"}');
});

test("SS-01：已有课表的编号，哪怕已经过期，也不覆盖", async () => {
  const { store, keeper } = await created();
  assert.deepEqual(await keeper.create('{"other":1}', T0 + SHARE_LIFETIME_MS + 1), { status: "taken" });
  assert.equal(store.record?.document, DOC);
});

test("SS-09：禁用后立即 404、内容已删；删除失败也是 404，之后补删", async () => {
  const { store, keeper } = await created();
  await keeper.disable(T0 + 1000);
  assert.equal(keeper.read(T0 + 1000), null);
  assert.equal(store.record, undefined);

  const second = await created();
  second.store.failClear = 1;
  await second.keeper.disable(T0 + 1000);
  assert.equal(second.keeper.read(T0 + 1000), null);
  assert.equal(second.store.record?.state, "disabled");
  assert.equal(second.store.alarm, T0 + 1000, "禁用时排了立即执行的闹钟");
  assert.equal(await second.keeper.expire(T0 + 1000), "deleted");
  assert.equal(second.store.record, undefined);
});

test("SS-02/SS-09：到期读取、禁用、闹钟以任意先后发生，内容都不再出现", async () => {
  const at = T0 + SHARE_LIFETIME_MS;
  const steps = {
    read: async (k: ShareKeeper) => assert.equal(k.read(at), null),
    disable: async (k: ShareKeeper) => k.disable(at),
    alarm: async (k: ShareKeeper) => void (await k.expire(at)),
  };
  const orders: (keyof typeof steps)[][] = [
    ["read", "disable", "alarm"],
    ["read", "alarm", "disable"],
    ["disable", "read", "alarm"],
    ["disable", "alarm", "read"],
    ["alarm", "read", "disable"],
    ["alarm", "disable", "read"],
  ];
  for (const order of orders) {
    for (const failingDelete of [false, true]) {
      const { store, keeper } = await created();
      if (failingDelete) store.failClear = 1;
      for (const step of order) await steps[step](keeper);
      assert.equal(keeper.read(at), null, order.join(" → "));
      const leftover = store.record !== undefined;
      assert.equal(await keeper.expire(at + DELETE_RETRY_MS), leftover ? "deleted" : "empty", order.join(" → "));
      assert.equal(store.record, undefined, `${order.join(" → ")} 之后内容已删`);
    }
  }
});
