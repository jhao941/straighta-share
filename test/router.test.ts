import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { route } from "../src/router.ts";
import { SHARE_LIFETIME_MS } from "../src/share.ts";
import { SOURCE_DAILY_LIMIT, SITE_DAILY_LIMIT } from "../src/quota.ts";
import { deployedSwitches } from "../src/switches.ts";
import { blockedWordsForTesting } from "../src/words.ts";
import { MemoryBackend, objectIDFor } from "./support.ts";

const T0 = Date.UTC(2026, 11, 16, 4, 0, 0);
const ORIGIN = "https://classwith.me";
const SAMPLE = readFileSync(new URL("./fixtures/sample-share.json", import.meta.url), "utf8");
const ADMIN_TOKEN = "test-admin-token";
const ADMIN_DIGEST = createHash("sha256").update(ADMIN_TOKEN).digest("hex");

function post(path: string, body: string, headers: Record<string, string> = {}): Request {
  return new Request(ORIGIN + path, { method: "POST", body, headers: { "cf-connecting-ip": "203.0.113.7", ...headers } });
}
function get(path: string): Request {
  return new Request(ORIGIN + path, { headers: { "cf-connecting-ip": "203.0.113.7" } });
}

async function createSample(backend: MemoryBackend, now = T0): Promise<string> {
  const response = await route(post("/api/v1/shares", SAMPLE), backend, now);
  assert.equal(response.status, 201);
  const body = (await response.json()) as { id: string; expiresAt: number };
  assert.equal(body.expiresAt, Math.floor((now + SHARE_LIFETIME_MS) / 1000));
  return body.id;
}

test("创建后原样取回，响应都带 no-store", async () => {
  const backend = new MemoryBackend();
  const id = await createSample(backend);
  const response = await route(get(`/api/v1/shares/${id}`), backend, T0 + 1000);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), SAMPLE);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal((await route(get("/api/v1/shares/zzzzzzzzzz"), backend, T0)).headers.get("cache-control"), "no-store");
});

test("失败状态码：400、413、422", async () => {
  const backend = new MemoryBackend();
  assert.equal((await route(post("/api/v1/shares", "not json"), backend, T0)).status, 400);
  assert.equal((await route(post("/api/v1/shares", '{"formatIdentifier":1}'), backend, T0)).status, 400);
  const huge = JSON.parse(SAMPLE);
  huge.schedule.name = "课".repeat(90_000);
  assert.equal((await route(post("/api/v1/shares", JSON.stringify(huge)), backend, T0)).status, 413);
  const rude = JSON.parse(SAMPLE);
  rude.schedule.courses[0].teacher = [...blockedWordsForTesting[0]].join(" ");
  assert.equal((await route(post("/api/v1/shares", JSON.stringify(rude)), backend, T0)).status, 422);
  assert.deepEqual(backend.storedIDs(), [], "被拒的请求不写课表");
});

test("SS-06：第二层限流返回 429，不写课表", async () => {
  const backend = new MemoryBackend();
  backend.createAllowed = false;
  assert.equal((await route(post("/api/v1/shares", SAMPLE), backend, T0)).status, 429);
  backend.reportAllowed = false;
  assert.equal((await route(post("/api/v1/shares/a7Kq2ZxP9m/reports", '{"reason":"other"}'), backend, T0)).status, 429);
  assert.deepEqual(backend.storedIDs(), []);
});

test("SS-14：同一来源当天第 201 个返回 429 且不写课表，另一个来源照常", async () => {
  const backend = new MemoryBackend();
  for (let i = 0; i < SOURCE_DAILY_LIMIT; i++) {
    assert.equal((await route(post("/api/v1/shares", SAMPLE), backend, T0)).status, 201);
  }
  const before = backend.storedIDs().length;
  assert.equal((await route(post("/api/v1/shares", SAMPLE), backend, T0)).status, 429);
  assert.equal(backend.storedIDs().length, before);
  const other = post("/api/v1/shares", SAMPLE, { "cf-connecting-ip": "198.51.100.1" });
  assert.equal((await route(other, backend, T0)).status, 201);
});

test("SS-13：全站到上限后创建返回 503 且不写课表，已有链接照常能打开", async () => {
  const backend = new MemoryBackend();
  const id = await createSample(backend);
  backend.quotaKV.put("total", SITE_DAILY_LIMIT);
  const before = backend.storedIDs().length;
  assert.equal((await route(post("/api/v1/shares", SAMPLE, { "cf-connecting-ip": "198.51.100.9" }), backend, T0)).status, 503);
  assert.equal(backend.storedIDs().length, before);
  assert.equal((await route(get(`/api/v1/shares/${id}`), backend, T0)).status, 200);
});

test("创建失败时退回当天名额", async () => {
  const backend = new MemoryBackend();
  backend.failCreate = true;
  const silenced = console.error;
  console.error = () => {};
  try {
    assert.equal((await route(post("/api/v1/shares", SAMPLE), backend, T0)).status, 503);
  } finally {
    console.error = silenced;
  }
  assert.equal(backend.quotaKV.get("total"), 0);
});

test("SS-10：四种开关组合", async () => {
  for (const create of [true, false]) {
    for (const open of [true, false]) {
      const backend = new MemoryBackend();
      const id = await createSample(backend);
      backend.switches = { create, open };
      assert.equal((await route(post("/api/v1/shares", SAMPLE), backend, T0)).status, create ? 201 : 503, `create=${create}`);
      assert.equal((await route(get(`/api/v1/shares/${id}`), backend, T0)).status, open ? 200 : 503, `open=${open}`);
    }
  }
});

test("SS-10：Worker 读到的开关和静态的 status.json 是同一份", () => {
  const file = JSON.parse(readFileSync(new URL("../public/status.json", import.meta.url), "utf8"));
  assert.deepEqual(deployedSwitches, file);
  assert.deepEqual(Object.keys(file).sort(), ["create", "open"]);
});

test("SS-03：已有编号的 PUT、PATCH、POST 都不改变内容；没有列表路由", async () => {
  const backend = new MemoryBackend();
  const id = await createSample(backend);
  for (const method of ["PUT", "PATCH", "POST", "DELETE"]) {
    const response = await route(new Request(`${ORIGIN}/api/v1/shares/${id}`, { method, body: '{"x":1}' }), backend, T0);
    assert.equal(response.status, 405, method);
  }
  assert.equal(await (await route(get(`/api/v1/shares/${id}`), backend, T0)).text(), SAMPLE);
  assert.equal((await route(get("/api/v1/shares"), backend, T0)).status, 405);
  assert.equal((await route(get("/api/v1/shares/"), backend, T0)).status, 404);
});

test("编号格式不对直接 404，不唤醒存储", async () => {
  const backend = new MemoryBackend();
  for (const id of ["a7Kq2ZxP90", "short", "a7Kq2ZxP9mm"]) {
    assert.equal((await route(get(`/api/v1/shares/${id}`), backend, T0)).status, 404);
  }
  assert.equal(backend.stores.size, 0);
});

test("SS-02：到期那一刻 404", async () => {
  const backend = new MemoryBackend();
  const id = await createSample(backend);
  assert.equal((await route(get(`/api/v1/shares/${id}`), backend, T0 + SHARE_LIFETIME_MS - 1)).status, 200);
  assert.equal((await route(get(`/api/v1/shares/${id}`), backend, T0 + SHARE_LIFETIME_MS)).status, 404);
});

test("SS-08：举报不存在、已过期、已禁用的编号返回 404，不写记录；有效编号 204", async () => {
  const backend = new MemoryBackend();
  const id = await createSample(backend);
  const report = (target: string, now = T0, reason = "sexual") =>
    route(post(`/api/v1/shares/${target}/reports`, JSON.stringify({ reason })), backend, now);
  assert.equal((await report("zzzzzzzzzz")).status, 404);
  assert.equal((await report(id, T0 + SHARE_LIFETIME_MS)).status, 404);
  assert.equal((await report(id, T0, "spam")).status, 400);
  assert.deepEqual(await backend.listReports(), []);
  assert.equal((await report(id)).status, 204);
  assert.equal((await backend.listReports()).length, 1);
  await backend.share(id).disable(T0);
  assert.equal((await report(id)).status, 404);
  assert.equal((await backend.listReports())[0]?.entries.length, 1, "禁用后的举报不写");
  assert.equal((await route(get(`/api/v1/shares/${id}`), backend, T0)).status, 404, "禁用后读取 404");
});

test("SS-08：重复举报不改变链接状态", async () => {
  const backend = new MemoryBackend();
  const id = await createSample(backend);
  for (let i = 0; i < 8; i++) {
    assert.equal((await route(post(`/api/v1/shares/${id}/reports`, '{"reason":"abuse"}'), backend, T0)).status, 204);
  }
  assert.equal((await route(get(`/api/v1/shares/${id}`), backend, T0)).status, 200);
  assert.equal((await backend.listReports())[0]?.entries.length, 5);
});

test("SS-09：运维接口没有令牌或令牌不对时和不存在一样 404；公开路由里没有禁用和恢复入口", async () => {
  const backend = new MemoryBackend();
  const id = await createSample(backend);
  const attempts = [
    post(`/api/admin/shares/${id}/disable`, ""),
    post(`/api/admin/shares/${id}/disable`, "", { authorization: `Bearer ${ADMIN_TOKEN}` }),
    post(`/api/v1/shares/${id}/disable`, ""),
    post(`/api/v1/shares/${id}/restore`, ""),
  ];
  for (const request of attempts) assert.equal((await route(request, backend, T0)).status, 404, request.url);
  backend.adminTokenDigest = ADMIN_DIGEST;
  assert.equal((await route(post(`/api/admin/shares/${id}/disable`, "", { authorization: "Bearer wrong" }), backend, T0)).status, 404);
  assert.equal((await route(get(`/api/v1/shares/${id}`), backend, T0)).status, 200, "以上都没有生效");
});

test("运维接口：开关关闭时创建测试链接，不占配额；禁用；按对象 ID 补删；查看举报", async () => {
  const backend = new MemoryBackend();
  backend.adminTokenDigest = ADMIN_DIGEST;
  backend.switches = { create: false, open: true };
  const auth = { authorization: `Bearer ${ADMIN_TOKEN}` };
  const created = await route(post("/api/admin/shares", SAMPLE, auth), backend, T0);
  assert.equal(created.status, 201);
  const { id } = (await created.json()) as { id: string };
  assert.equal(backend.quotaKV.get("total"), undefined);

  await route(post(`/api/v1/shares/${id}/reports`, '{"reason":"privacy"}'), backend, T0);
  const reports = await route(new Request(`${ORIGIN}/api/admin/reports`, { headers: auth }), backend, T0);
  assert.deepEqual(await reports.json(), [{ shareID: id, entries: [{ reason: "privacy", at: T0 }], resolution: null, latestSeq: 1 }]);

  backend.storeFor(id).failClear = 1;
  assert.equal((await route(post(`/api/admin/shares/${id}/disable`, "", auth), backend, T0)).status, 200);
  assert.equal((await route(get(`/api/v1/shares/${id}`), backend, T0)).status, 404);
  assert.deepEqual(backend.storedIDs(), [id], "删除失败，内容还在");
  const swept = await route(post(`/api/admin/objects/${objectIDFor(id)}/expire`, "", auth), backend, T0);
  assert.deepEqual(await swept.json(), { result: "deleted" });
  assert.deepEqual(backend.storedIDs(), []);
});

test("SS-07：出错时日志里不含编号、IP 和任何字段值", async () => {
  const backend = new MemoryBackend();
  const lines: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => void lines.push(args.map(String).join(" "));
  try {
    const id = await createSample(backend);
    backend.failCreate = true;
    await route(post("/api/v1/shares", SAMPLE), backend, T0);
    backend.share = () => {
      throw new Error(`boom ${id}`);
    };
    await route(get(`/api/v1/shares/${id}`), backend, T0);
    await route(post(`/api/v1/shares/${id}/reports`, '{"reason":"other"}'), backend, T0);
    assert.ok(lines.length >= 3, "每种错误都写了日志");
    const sample = JSON.parse(SAMPLE);
    const secrets = [id, "203.0.113.7", sample.schedule.name, sample.schedule.courses[0].name, sample.schedule.courses[0].teacher, "boom"];
    for (const line of lines) {
      for (const secret of secrets) assert.ok(!line.includes(secret), `${line} 含有 ${secret}`);
    }
  } finally {
    console.error = original;
  }
});

async function login(backend: MemoryBackend): Promise<string> {
  backend.adminTokenDigest = ADMIN_DIGEST;
  const response = await route(post("/api/admin/session", "", { authorization: `Bearer ${ADMIN_TOKEN}` }), backend, T0);
  assert.equal(response.status, 204);
  const cookie = response.headers.get("set-cookie") ?? "";
  assert.match(cookie, /^sa_admin=[A-Za-z0-9_-]{43}; Path=\/api\/admin; Max-Age=34560000; Secure; HttpOnly; SameSite=Strict$/);
  return cookie.split(";")[0] as string;
}

function withCookie(cookie: string, path: string, init: RequestInit = {}): Request {
  return new Request(ORIGIN + path, { ...init, headers: { ...(init.headers as Record<string, string>), cookie } });
}

test("SS-17：只有运维令牌能登录；会话不能续出新会话；没有会话时处理接口 404", async () => {
  const backend = new MemoryBackend();
  backend.adminTokenDigest = ADMIN_DIGEST;
  assert.equal((await route(post("/api/admin/session", ""), backend, T0)).status, 404);
  assert.equal((await route(post("/api/admin/session", "", { authorization: "Bearer wrong" }), backend, T0)).status, 404);
  assert.equal((await route(get("/api/admin/review"), backend, T0)).status, 404);
  const cookie = await login(backend);
  assert.equal((await route(withCookie(cookie, "/api/admin/session", { method: "POST" }), backend, T0)).status, 404);
  assert.equal((await route(withCookie("sa_admin=" + "A".repeat(43), "/api/admin/review"), backend, T0)).status, 404);
  assert.equal((await route(withCookie(cookie, "/api/admin/review"), backend, T0)).status, 200);
});

test("SS-16：处理页列出待处理举报和课表内容；不用处理后不再出现", async () => {
  const backend = new MemoryBackend();
  const id = await createSample(backend);
  await route(post(`/api/v1/shares/${id}/reports`, '{"reason":"sexual"}'), backend, T0);
  const cookie = await login(backend);
  const list = (await (await route(withCookie(cookie, "/api/admin/review"), backend, T0)).json()) as any[];
  assert.equal(list.length, 1);
  assert.equal(list[0].shareID, id);
  assert.deepEqual(list[0].document, JSON.parse(SAMPLE));
  const dismiss = withCookie(cookie, `/api/admin/review/${id}`, {
    method: "POST",
    body: JSON.stringify({ action: "dismiss", seenThrough: list[0].latestSeq }),
    headers: { "content-type": "application/json" },
  });
  assert.equal((await route(dismiss, backend, T0)).status, 200);
  assert.deepEqual(await (await route(withCookie(cookie, "/api/admin/review"), backend, T0)).json(), []);
  assert.equal((await route(get(`/api/v1/shares/${id}`), backend, T0)).status, 200, "不用处理不改变链接");
});

test("SS-16：在处理页禁用后链接立即 404，举报不再待处理", async () => {
  const backend = new MemoryBackend();
  const id = await createSample(backend);
  await route(post(`/api/v1/shares/${id}/reports`, '{"reason":"abuse"}'), backend, T0);
  const cookie = await login(backend);
  const request = withCookie(cookie, `/api/admin/review/${id}`, {
    method: "POST",
    body: JSON.stringify({ action: "disable", seenThrough: 1 }),
    headers: { "content-type": "application/json; charset=utf-8" },
  });
  assert.equal((await route(request, backend, T0)).status, 200);
  assert.equal((await route(get(`/api/v1/shares/${id}`), backend, T0)).status, 404);
  assert.deepEqual(await backend.pendingReports(), []);
  assert.equal((await backend.listReports())[0]?.resolution, "disabled");
});

test("SS-16：已失效的课表仍列出，内容为 null", async () => {
  const backend = new MemoryBackend();
  const id = await createSample(backend);
  await route(post(`/api/v1/shares/${id}/reports`, '{"reason":"other"}'), backend, T0);
  const cookie = await login(backend);
  const list = (await (await route(withCookie(cookie, "/api/admin/review"), backend, T0 + SHARE_LIFETIME_MS)).json()) as any[];
  assert.equal(list[0].document, null);
});

test("SS-17：靠 Cookie 的改动请求必须是 JSON：别的网站用表单发不出来", async () => {
  const backend = new MemoryBackend();
  const id = await createSample(backend);
  await route(post(`/api/v1/shares/${id}/reports`, '{"reason":"abuse"}'), backend, T0);
  const cookie = await login(backend);
  for (const contentType of ["application/x-www-form-urlencoded", "text/plain", "multipart/form-data; boundary=x"]) {
    const request = withCookie(cookie, `/api/admin/review/${id}`, {
      method: "POST",
      body: JSON.stringify({ action: "disable", seenThrough: 1 }),
      headers: { "content-type": contentType },
    });
    assert.equal((await route(request, backend, T0)).status, 404, contentType);
  }
  assert.equal((await route(withCookie(cookie, "/api/admin/sessions", { method: "DELETE" }), backend, T0)).status, 404);
  assert.equal((await route(get(`/api/v1/shares/${id}`), backend, T0)).status, 200);
  assert.equal((await backend.pendingReports()).length, 1);
});

test("SS-17：作废全部会话后，旧 Cookie 失效", async () => {
  const backend = new MemoryBackend();
  const cookie = await login(backend);
  const revoke = withCookie(cookie, "/api/admin/sessions", { method: "DELETE", headers: { "content-type": "application/json" } });
  assert.equal((await route(revoke, backend, T0)).status, 204);
  assert.equal((await route(withCookie(cookie, "/api/admin/review"), backend, T0)).status, 404);
});

test("处理接口：动作和序号不对 400；不存在的举报 404", async () => {
  const backend = new MemoryBackend();
  const cookie = await login(backend);
  const send = (path: string, body: string) =>
    route(withCookie(cookie, path, { method: "POST", body, headers: { "content-type": "application/json" } }), backend, T0);
  assert.equal((await send("/api/admin/review/a7Kq2ZxP9m", '{"action":"delete","seenThrough":1}')).status, 400);
  assert.equal((await send("/api/admin/review/a7Kq2ZxP9m", '{"action":"dismiss"}')).status, 400);
  assert.equal((await send("/api/admin/review/a7Kq2ZxP9m", "nope")).status, 400);
  assert.equal((await send("/api/admin/review/a7Kq2ZxP9m", '{"action":"dismiss","seenThrough":1}')).status, 404);
});

test("SS-04、SS-05：存下的是校验过的对象；重复字段不会让读取端看到另一个值", async () => {
  const backend = new MemoryBackend();
  const word = blockedWordsForTesting[0] as string;
  // JSON.parse 取最后一个值并通过检查；原文里前一个值仍是拦截词，别的解析器可能取它。
  const body = SAMPLE.replace('"name":"高等数学A(1)"', `"name":${JSON.stringify(word)},"name":"高等数学A(1)"`);
  assert.notEqual(body, SAMPLE);
  const created = await route(post("/api/v1/shares", body), backend, T0);
  assert.equal(created.status, 201);
  const { id } = (await created.json()) as { id: string };
  const stored = await (await route(get(`/api/v1/shares/${id}`), backend, T0)).text();
  assert.equal(stored, JSON.stringify(JSON.parse(body)));
  assert.ok(!stored.includes(word));
});

test("SS-16：处理页一次只列最早的 20 条，处理掉再显示后面的", async () => {
  const backend = new MemoryBackend();
  const ids: string[] = [];
  for (let i = 0; i < 25; i++) {
    const id = await createSample(backend);
    assert.equal((await route(post(`/api/v1/shares/${id}/reports`, '{"reason":"abuse"}'), backend, T0 + i)).status, 204);
    ids.push(id);
  }
  const cookie = await login(backend);
  const list = (await (await route(withCookie(cookie, "/api/admin/review"), backend, T0)).json()) as any[];
  assert.deepEqual(list.map((item) => item.shareID), ids.slice(0, 20));
});
