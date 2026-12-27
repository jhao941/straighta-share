// 拦截词匹配（SS-05）：词表在 blocked-words.ts（不公开，见 README），App 里没有副本。
// 按子串匹配，加词前先把容易撞上的正常写法补进词表文件里的 NORMAL_SAMPLES。

import { BLOCKED_WORDS } from "./blocked-words.ts";

/** 全角转半角、转小写，去掉空白、常见分隔符和看不见的格式字符（零宽字符、软连字符、变体选择符），
 * 只用于匹配，存下和显示的仍是原文。 */
export function normalizeForMatching(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}\p{Cf}_\u034F\uFE00-\uFE0F\u{E0100}-\u{E01EF}]+/gu, "");
}

const NORMALIZED_BLOCKED = BLOCKED_WORDS.map(normalizeForMatching);

export function containsBlockedWord(texts: readonly string[]): boolean {
  return texts.some((text) => {
    const normalized = normalizeForMatching(text);
    return NORMALIZED_BLOCKED.some((word) => normalized.includes(word));
  });
}

export const blockedWordsForTesting = BLOCKED_WORDS;
