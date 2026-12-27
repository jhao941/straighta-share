import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const PUBLIC = new URL("../public/", import.meta.url).pathname;
const read = (path: string) => readFileSync(join(PUBLIC, path), "utf8");
const CHINESE = /[\u4e00-\u9fff]/;

type Localized = ((text: string) => string) & { table: Record<string, string> };

/** 用给定的语言设置加载对照表。 */
function load(languages: string[] | undefined, language = languages?.[0]) {
  const context = { navigator: { languages, language }, window: {} as any };
  runInNewContext(read("hant.js"), context);
  return context.window.localized as Localized;
}

/** 页面上所有给人看的中文：标题、正文、读屏标签，以及脚本里显示的文字。 */
function visibleTexts(page: string): string[] {
  const html = read(page).replace(/<!--[\s\S]*?-->|<style>[\s\S]*?<\/style>/g, "");
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => (match[1] as string).replace(/^\s*\/\/.*$/gm, ""));
  const markup = html.replace(/<script[\s\S]*?<\/script>/g, "");
  return [
    ...markup.split(/<[^>]+>/),
    ...[...markup.matchAll(/aria-label="([^"]*)"/g)].map((match) => match[1] as string),
    ...scripts.flatMap((script) => [...script.matchAll(/"([^"\n]*)"/g)].map((match) => match[1] as string)),
  ].map((text) => text.trim()).filter((text) => CHINESE.test(text));
}

test("网页上每一句中文都有繁体，对照表里也没有用不到的句子", () => {
  const texts = new Set(["index.html", "report.html"].flatMap(visibleTexts));
  const { table } = load(["zh-TW"]);
  assert.deepEqual([...texts].filter((text) => !(text in table)), [], "缺少繁体");
  assert.deepEqual(Object.keys(table).filter((text) => !texts.has(text)), [], "页面上已经没有这句");
});

test("繁体用「」，不混入简体的引号", () => {
  for (const [text, translated] of Object.entries(load(["zh-TW"]).table)) {
    assert.doesNotMatch(translated, /[“”]/, text);
    assert.equal(/“/.test(text), /「/.test(translated), text);
  }
});

test("首选中文是繁体时显示繁体，其余显示简体", () => {
  const traditional = [["zh-TW"], ["zh-HK"], ["zh-MO"], ["zh-Hant"], ["zh-Hant-TW"], ["zh-Hant-HK", "en-HK"], ["yue-Hant-HK"], ["en-US", "zh-TW", "zh-CN"], ["zh-tw"]];
  const simplified = [["zh-CN"], ["zh-Hans-CN"], ["zh-Hans-HK"], ["zh"], ["zh-CN", "zh-TW"], ["en-US"], ["en-HK"], ["ja-JP"], [], ["zh-SG"]];
  for (const languages of traditional) assert.equal(load(languages)("复制链接"), "複製連結", languages.join());
  for (const languages of simplified) assert.equal(load(languages)("复制链接"), "复制链接", languages.join());
  assert.equal(load(undefined, "zh-TW")("复制链接"), "複製連結", "没有 languages 的旧浏览器");
  assert.equal(load(undefined, undefined)("复制链接"), "复制链接");
});

test("对照表里没有的文字原样显示", () => {
  assert.equal(load(["zh-TW"])("https://classwith.me/a7Kq2ZxP9m"), "https://classwith.me/a7Kq2ZxP9m");
});
