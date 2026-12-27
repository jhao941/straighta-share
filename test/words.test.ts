import assert from "node:assert/strict";
import { test } from "node:test";
import { NORMAL_SAMPLES } from "../src/blocked-words.ts";
import { blockedWordsForTesting, containsBlockedWord } from "../src/words.ts";

test("SS-05：正常课名样例零误伤", () => {
  assert.ok(NORMAL_SAMPLES.length > 0);
  for (const text of NORMAL_SAMPLES) assert.equal(containsBlockedWord([text]), false, text);
});

test("SS-05：词表每一项都能拦住，夹空格、全角和标点也能拦住", () => {
  for (const word of blockedWordsForTesting) {
    assert.equal(containsBlockedWord([word]), true, word);
    assert.equal(containsBlockedWord([`课程${[...word].join(" ")}二`]), true, `spaced ${word}`);
    const fullwidth = [...word].map((c) => (/[!-~]/.test(c) ? String.fromCodePoint(c.codePointAt(0)! + 0xfee0) : c));
    assert.equal(containsBlockedWord([fullwidth.join(".")]), true, `fullwidth ${word}`);
  }
});

test("SS-05：夹零宽字符、连接符、变体选择符、软连字符也能拦住", () => {
  for (const word of blockedWordsForTesting) {
    for (const invisible of ["\u200B", "\u200C", "\u200D", "\u2060", "\uFEFF", "\u00AD", "\uFE0F", "\u034F"]) {
      assert.equal(containsBlockedWord([[...word].join(invisible)]), true, `${word} U+${invisible.codePointAt(0)?.toString(16)}`);
    }
  }
});
