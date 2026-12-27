import assert from "node:assert/strict";
import { test } from "node:test";
import { serveVideo } from "../src/video.ts";

const FILE = new Uint8Array(1000).map((_, index) => index % 251);
const load = async () => new Response(FILE, { headers: { etag: '"v1"', "content-type": "video/mp4" } });
const get = (headers: Record<string, string> = {}, method = "GET") =>
  serveVideo(new Request("https://classwith.me/og.mp4", { method, headers }), load);

test("「信息」先要头两个字节，要得到 206", async () => {
  const response = await get({ range: "bytes=0-1" });
  assert.equal(response.status, 206);
  assert.equal(response.headers.get("content-range"), "bytes 0-1/1000");
  assert.equal(response.headers.get("accept-ranges"), "bytes");
  assert.equal(response.headers.get("content-type"), "video/mp4");
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), FILE.slice(0, 2));
});

test("各种分段写法", async () => {
  const cases: [string, string, number, number][] = [
    ["bytes=0-999", "bytes 0-999/1000", 0, 1000],
    ["bytes=990-", "bytes 990-999/1000", 990, 1000],
    ["bytes=-10", "bytes 990-999/1000", 990, 1000],
    ["bytes=-5000", "bytes 0-999/1000", 0, 1000],
    ["bytes=500-5000", "bytes 500-999/1000", 500, 1000],
  ];
  for (const [range, expected, start, end] of cases) {
    const response = await get({ range });
    assert.equal(response.status, 206, range);
    assert.equal(response.headers.get("content-range"), expected, range);
    assert.equal(response.headers.get("content-length"), String(end - start), range);
    assert.deepEqual(new Uint8Array(await response.arrayBuffer()), FILE.slice(start, end), range);
  }
});

test("没有分段、写法不对、要多段，或文件已经换过时发整份", async () => {
  for (const headers of [{}, { range: "bytes=-" }, { range: "bytes=5-2" }, { range: "bytes=0-1,5-6" }, { range: "items=0-1" },
    { range: "bytes=0-1", "if-range": '"old"' }] as Record<string, string>[]) {
    const response = await get(headers);
    assert.equal(response.status, 200, JSON.stringify(headers));
    assert.equal((await response.arrayBuffer()).byteLength, 1000);
  }
  assert.equal((await get({ range: "bytes=0-1", "if-range": '"v1"' })).status, 206);
});

test("超出文件末尾返回 416", async () => {
  for (const range of ["bytes=1000-", "bytes=5000-6000", "bytes=-0"]) {
    const response = await get({ range });
    assert.equal(response.status, 416, range);
    assert.equal(response.headers.get("content-range"), "bytes */1000", range);
  }
});

test("HEAD 只有头，其他方法不接受", async () => {
  const head = await get({}, "HEAD");
  assert.equal(head.status, 200);
  assert.equal(head.headers.get("content-length"), "1000");
  assert.equal((await head.arrayBuffer()).byteLength, 0);
  assert.equal((await get({}, "POST")).status, 405);
});

test("SS-11：视频也不进搜索引擎，不带来源地址", async () => {
  const response = await get();
  assert.equal(response.headers.get("x-robots-tag"), "noindex");
  assert.equal(response.headers.get("referrer-policy"), "no-referrer");
});
