// 本地端到端：真的 Worker、静态文件、Durable Object 和限流绑定（wrangler dev）。
// 单元测试用内存存储模拟 Durable Object；这里确认真实运行时里的路由、静态文件规则和 RPC 都对。
// 两个开关在线上默认关闭，这里在临时副本里把它们打开再跑。
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const repoDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const PORT = 18811;
const BASE = `http://127.0.0.1:${PORT}`;
const ADMIN_TOKEN = "local-e2e-admin-token";
const work = mkdtempSync(join(tmpdir(), "straighta-share-e2e-"));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// 词表和图片可能是指向仓库外的相对软链接，复制时要展开，否则在临时目录里指向空处。
for (const entry of ["src", "public", "scripts", "wrangler.jsonc", "package.json", "tsconfig.json", "worker-configuration.d.ts"]) {
  cpSync(join(repoDir, entry), join(work, entry), { recursive: true, dereference: true });
}
writeFileSync(join(work, "public/status.json"), '{"create":true,"open":true}\n');
// 假 Bark：记下收到的推送。
const MOCK_PORT = 18812;
const pushes = [];
const mock = createServer((req, res) => {
  let body = "";
  req.on("data", (chunk) => (body += chunk));
  req.on("end", () => {
    pushes.push(JSON.parse(body));
    res.writeHead(200, { "content-type": "application/json" });
    res.end('{"code":200}');
  });
});
await new Promise((resolve) => mock.listen(MOCK_PORT, "127.0.0.1", resolve));
writeFileSync(
  join(work, ".dev.vars"),
  [
    `ADMIN_TOKEN_SHA256=${createHash("sha256").update(ADMIN_TOKEN).digest("hex")}`,
    "BARK_DEVICE_KEY=local-device-key",
    `BARK_ENDPOINT=http://127.0.0.1:${MOCK_PORT}/push`,
  ].join("\n") + "\n",
);

let output = "";
const worker = spawn(
  join(repoDir, "node_modules/.bin/wrangler"),
  ["dev", "--local", "--port", String(PORT), "--inspector-port", String(PORT + 100), "--persist-to", join(work, "state"),
   "--show-interactive-dev-session=false"],
  { cwd: work, env: { ...process.env, WRANGLER_SEND_METRICS: "false", CI: "1" } },
);
worker.stdout.on("data", (d) => (output += d));
worker.stderr.on("data", (d) => (output += d));

const results = [];
async function check(name, body) {
  try {
    await body();
    results.push(`✔ ${name}`);
  } catch (error) {
    results.push(`✖ ${name}\n    ${String(error.message).split("\n").join("\n    ")}`);
  }
}

const sample = readFileSync(join(repoDir, "test/fixtures/sample-share.json"), "utf8");
const json = { "content-type": "application/json", "cf-connecting-ip": "203.0.113.7" };

try {
  let ready = false;
  for (let i = 0; i < 120 && !ready; i++) {
    try {
      await fetch(`${BASE}/status.json`);
      ready = true;
    } catch {
      await sleep(500);
    }
  }
  if (!ready) throw new Error(`wrangler dev did not start:\n${output}`);

  const indexHTML = readFileSync(join(repoDir, "public/index.html"), "utf8");
  let createdID = "";

  await check("创建、原样取回", async () => {
    const created = await fetch(`${BASE}/api/v1/shares`, { method: "POST", body: sample, headers: json });
    assert.equal(created.status, 201, await created.clone().text());
    assert.equal(created.headers.get("cache-control"), "no-store");
    const body = await created.json();
    createdID = body.id;
    assert.match(createdID, /^[1-9A-HJ-NP-Za-km-z]{10}$/);
    const read = await fetch(`${BASE}/api/v1/shares/${createdID}`);
    assert.equal(read.status, 200);
    assert.equal(await read.text(), sample);
  });

  await check("SS-11：存在、不存在的编号和根路径，不论带不带 Sec-Fetch-Mode，都是同一份落地页，不进 Worker", async () => {
    const bodies = [];
    for (const path of [`/${createdID}`, "/zzzzzzzzzz", "/", "/a7Kq2ZxP90"]) {
      for (const headers of [{}, { "sec-fetch-mode": "navigate", accept: "text/html" }, { "user-agent": "WhatsApp/2.0" }]) {
        const response = await fetch(BASE + path, { headers });
        assert.equal(response.status, 200, `${path} ${JSON.stringify(headers)}`);
        assert.notEqual(response.headers.get("cache-control"), "no-store", "Worker 的响应才带 no-store");
        bodies.push(await response.text());
      }
    }
    for (const body of bodies) assert.equal(body, indexHTML);
  });

  await check("SS-11：_headers 对兜底的落地页也生效", async () => {
    for (const path of [`/${createdID}`, "/", "/report"]) {
      const response = await fetch(BASE + path);
      assert.equal(response.headers.get("x-robots-tag"), "noindex", path);
      assert.equal(response.headers.get("referrer-policy"), "no-referrer", path);
    }
  });

  await check("SS-12：AASA 以 JSON 返回", async () => {
    const response = await fetch(`${BASE}/.well-known/apple-app-site-association`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type") ?? "", /^application\/json/);
    assert.ok((await response.json()).appclips);
  });

  await check("SS-10：status.json 静态返回", async () => {
    const response = await fetch(`${BASE}/status.json`);
    assert.deepEqual(await response.json(), { create: true, open: true });
    assert.match(response.headers.get("cache-control") ?? "", /max-age=60/);
  });

  await check("链接预览的视频能分段下载", async () => {
    const file = readFileSync(join(repoDir, "public/og.mp4"));
    const probe = await fetch(`${BASE}/og.mp4`, { headers: { range: "bytes=0-1" } });
    assert.equal(probe.status, 206);
    assert.equal(probe.headers.get("content-range"), `bytes 0-1/${file.length}`);
    assert.deepEqual(Buffer.from(await probe.arrayBuffer()), file.subarray(0, 2));
    const whole = await fetch(`${BASE}/og.mp4`);
    assert.equal(whole.status, 200);
    assert.equal(whole.headers.get("content-type"), "video/mp4");
    assert.deepEqual(Buffer.from(await whole.arrayBuffer()), file);
  });

  await check("举报页能打开，不带 App Clip 标签", async () => {
    const response = await fetch(`${BASE}/report`);
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.match(html, /举报这份课表/);
    assert.doesNotMatch(html, /apple-itunes-app/);
  });

  await check("SS-08：举报存在的编号 204，不存在的 404", async () => {
    const ok = await fetch(`${BASE}/api/v1/shares/${createdID}/reports`, { method: "POST", body: '{"reason":"abuse"}', headers: json });
    assert.equal(ok.status, 204);
    const missing = await fetch(`${BASE}/api/v1/shares/zzzzzzzzzz/reports`, { method: "POST", body: '{"reason":"abuse"}', headers: json });
    assert.equal(missing.status, 404);
    const reports = await fetch(`${BASE}/api/admin/reports`, { headers: { authorization: `Bearer ${ADMIN_TOKEN}` } });
    const list = await reports.json();
    assert.equal(list.length, 1);
    assert.equal(list[0].shareID, createdID);
  });

  await check("SS-15：定时任务把新举报推送一次，不含编号；没有新举报不推送", async () => {
    // 静态文件会接走 /__scheduled，改用 wrangler 的本地接口触发定时任务。
    const trigger = () =>
      fetch(`${BASE}/cdn-cgi/local/explorer/api/local/scheduled?worker=straighta-share`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ cron: "*/15 * * * *" }),
      });
    assert.equal((await trigger()).status, 200);
    assert.equal(pushes.length, 1, JSON.stringify(pushes));
    assert.equal(pushes[0].device_key, "local-device-key");
    assert.equal(pushes[0].url, "https://classwith.me/review");
    assert.match(pushes[0].body, /^1 条：辱骂或骚扰 1。/);
    assert.ok(!JSON.stringify(pushes).includes(createdID));
    await trigger();
    assert.equal(pushes.length, 1, "同一批不重复推送");
  });

  await check("SS-16、SS-17：令牌登录换 Cookie，处理页列出课表内容，不用处理后清空", async () => {
    const login = await fetch(`${BASE}/api/admin/session`, { method: "POST", headers: { authorization: `Bearer ${ADMIN_TOKEN}` } });
    assert.equal(login.status, 204);
    const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];
    assert.match(cookie, /^sa_admin=/);
    const list = await (await fetch(`${BASE}/api/admin/review`, { headers: { cookie } })).json();
    assert.equal(list.length, 1);
    assert.equal(list[0].document.schedule.name, JSON.parse(sample).schedule.name);
    const form = await fetch(`${BASE}/api/admin/review/${createdID}`, {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: JSON.stringify({ action: "dismiss", seenThrough: list[0].latestSeq }),
    });
    assert.equal(form.status, 404, "表单类型的请求被拒");
    const dismissed = await fetch(`${BASE}/api/admin/review/${createdID}`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ action: "dismiss", seenThrough: list[0].latestSeq }),
    });
    assert.equal(dismissed.status, 200);
    assert.deepEqual(await (await fetch(`${BASE}/api/admin/review`, { headers: { cookie } })).json(), []);
    assert.equal((await fetch(`${BASE}/review`)).status, 200);
  });

  await check("SS-09：运维禁用后立即 404；没有令牌时运维接口 404", async () => {
    const anonymous = await fetch(`${BASE}/api/admin/shares/${createdID}/disable`, { method: "POST" });
    assert.equal(anonymous.status, 404);
    assert.equal((await fetch(`${BASE}/api/v1/shares/${createdID}`)).status, 200);
    const disabled = await fetch(`${BASE}/api/admin/shares/${createdID}/disable`, {
      method: "POST",
      headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
    });
    assert.equal(disabled.status, 200);
    assert.equal((await fetch(`${BASE}/api/v1/shares/${createdID}`)).status, 404);
  });

  await check("SS-06：同一来源每分钟第 21 次创建返回 429", async () => {
    const statuses = [];
    for (let i = 0; i < 22; i++) {
      const response = await fetch(`${BASE}/api/v1/shares`, { method: "POST", body: sample, headers: { ...json, "cf-connecting-ip": "198.51.100.77" } });
      statuses.push(response.status);
    }
    assert.ok(statuses.includes(429), statuses.join(","));
    assert.equal(statuses.filter((s) => s === 201).length, 20, statuses.join(","));
  });

  await check("SS-02：清扫脚本列出还有数据的对象，没到期的一份都不删", async () => {
    const run = (...args) =>
      promisify(execFile)(process.execPath, [join(repoDir, "scripts/sweep.mjs"), ...args], {
        env: {
          ...process.env,
          CLOUDFLARE_API_TOKEN: "local",
          ADMIN_TOKEN,
          SWEEP_ACCOUNT_API: `${BASE}/cdn-cgi/local/explorer/api`,
          SWEEP_ORIGIN: BASE,
        },
      });
    // 限流测试留下 20 份没到期的。本地列表把空对象也标成有数据，所以多出禁用后删空的和举报时查过的不存在的编号。
    assert.match((await run()).stdout, /还有数据的课表：22 份/);
    assert.match((await run("--run")).stdout, /删除 0 份，保留 20 份，已经是空的 2 份，失败 0 份/);
  });

  await check("SS-07：Worker 自己没有写任何日志", async () => {
    const lines = output.split("\n").filter((line) => line.trim().startsWith("{") && line.includes('"error"'));
    assert.deepEqual(lines, []);
  });
} finally {
  mock.close();
  worker.kill("SIGINT");
  await sleep(500);
  rmSync(work, { recursive: true, force: true });
}

console.log(results.join("\n"));
if (results.some((line) => line.startsWith("✖"))) {
  console.log(`\n--- wrangler output ---\n${output}`);
  process.exitCode = 1;
}
