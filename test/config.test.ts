import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

/** wrangler.jsonc 带注释，去掉整行注释后按 JSON 读。 */
const config = JSON.parse(
  readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8")
    .split("\n")
    .filter((line) => !line.trim().startsWith("//"))
    .join("\n"),
);

test("SS-07：关闭调用日志，平台不记录请求地址和 IP", () => {
  assert.equal(config.observability.logs.invocation_logs, false);
});

test("只走自有域名，不开 workers.dev 和预览地址", () => {
  assert.equal(config.workers_dev, false);
  assert.equal(config.preview_urls, false);
  assert.deepEqual(config.routes, [{ pattern: "classwith.me", custom_domain: true }]);
});

test("SS-11：只有 /api/ 和链接预览的视频进 Worker，其余都是静态文件", () => {
  assert.deepEqual(config.assets.run_worker_first, ["/api/*", "/og.mp4"]);
  assert.equal(config.assets.not_found_handling, "single-page-application");
});

test("SS-06：第二层限流是创建每分钟 20 次、举报每分钟 10 次", () => {
  const limits = Object.fromEntries(config.ratelimits.map((r: any) => [r.name, r.simple]));
  assert.deepEqual(limits, { CREATE_LIMITER: { limit: 20, period: 60 }, REPORT_LIMITER: { limit: 10, period: 60 } });
});

test("SS-15：每 15 分钟检查一次新举报", () => {
  assert.deepEqual(config.triggers.crons, ["*/15 * * * *"]);
});
