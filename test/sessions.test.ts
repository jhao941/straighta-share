import assert from "node:assert/strict";
import { test } from "node:test";
import { AdminSessions, MAX_SESSIONS, SESSION_LIFETIME_MS } from "../src/sessions.ts";
import { MemoryKV } from "./support.ts";

const T0 = Date.UTC(2026, 11, 16, 3, 0, 0);

test("SS-17：会话 400 天有效，服务器只存摘要", async () => {
  const kv = new MemoryKV();
  const sessions = new AdminSessions(kv);
  const { token } = await sessions.create(T0);
  assert.equal(await sessions.verify(token, T0 + SESSION_LIFETIME_MS - 1), true);
  assert.equal(await sessions.verify(token, T0 + SESSION_LIFETIME_MS), false);
  assert.ok(!JSON.stringify([...kv.map]).includes(token), "存储里没有会话原文");
  assert.equal(await sessions.verify("x".repeat(43), T0), false);
  assert.equal(await sessions.verify("", T0), false);
});

test("SS-17：最多保留 5 个，多出的删最早的；全部作废后都失效", async () => {
  const sessions = new AdminSessions(new MemoryKV());
  const tokens: string[] = [];
  for (let i = 0; i <= MAX_SESSIONS; i++) tokens.push((await sessions.create(T0 + i)).token);
  assert.equal(await sessions.verify(tokens[0] as string, T0 + 10), false);
  assert.equal(await sessions.verify(tokens[MAX_SESSIONS] as string, T0 + 10), true);
  sessions.revokeAll();
  for (const token of tokens) assert.equal(await sessions.verify(token, T0 + 10), false);
});
