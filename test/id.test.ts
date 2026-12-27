import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { ID_ALPHABET, ID_LENGTH, createShareID, isValidShareID } from "../src/id.ts";

const examples = JSON.parse(readFileSync(new URL("./fixtures/share-ids.json", import.meta.url), "utf8")) as {
  accept: string[];
  reject: string[];
};

test("字符集是 58 个、去掉了 0 O I l", () => {
  assert.equal(ID_ALPHABET.length, 58);
  assert.equal(new Set(ID_ALPHABET).size, 58);
  for (const excluded of "0OIl") assert.ok(!ID_ALPHABET.includes(excluded));
});

test("生成的编号长度和字符集都合法", () => {
  for (let i = 0; i < 1000; i++) {
    const id = createShareID();
    assert.equal(id.length, ID_LENGTH);
    assert.ok(isValidShareID(id), id);
  }
});

test("接受与拒绝的例子和 App 共用", () => {
  for (const id of examples.accept) assert.ok(isValidShareID(id), id);
  for (const id of examples.reject) assert.ok(!isValidShareID(id), id);
});

test("232 及以上的字节被丢弃，取模不偏向前面的字符", () => {
  // 先给一轮全是 255 的字节，应该全部丢掉；之后按 0..231 循环，每个字符出现次数相同。
  let round = 0;
  let next = 0;
  const fill = (bytes: Uint8Array) => {
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = round === 0 ? 255 : next++ % 232;
    }
    round++;
  };
  const counts = new Map<string, number>();
  for (let i = 0; i < 2320; i++) {
    for (const char of createShareID(fill)) counts.set(char, (counts.get(char) ?? 0) + 1);
  }
  assert.equal(counts.size, 58);
  const values = [...counts.values()];
  assert.equal(Math.min(...values), Math.max(...values));
});

test("真随机源取样大致均匀", () => {
  const counts = new Map<string, number>();
  const samples = 20_000;
  for (let i = 0; i < samples; i++) {
    for (const char of createShareID()) counts.set(char, (counts.get(char) ?? 0) + 1);
  }
  const expected = (samples * ID_LENGTH) / 58;
  // 每格期望约 3448，标准差约 58；放宽到 ±8 个标准差，正常不会误报。
  for (const [char, count] of counts) assert.ok(Math.abs(count - expected) < 8 * 58, `${char}: ${count}`);
});
