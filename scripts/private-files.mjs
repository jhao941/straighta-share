// 线上用的拦截词表和插图不在公开仓库里（见 README「不公开的文件」）。测试、本地运行和部署前检查它们在不在，
// 缺了就中止；部署时还要求它们不是示例或占位图，否则线上会在没有任何提示的情况下用错。
import { constants, copyFileSync, existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

/** 不公开的文件 → 仓库里代替它的示例或占位图。 */
export const PRIVATE_FILES = {
  "src/blocked-words.ts": "src/blocked-words.example.ts",
  "public/card.jpg": "placeholders/card.jpg",
  "public/cat.svg": "placeholders/cat.svg",
  "public/icon.png": "placeholders/icon.png",
  "public/og.mp4": "placeholders/og.mp4",
  "public/qr-figure.js": "placeholders/qr-figure.js",
};

export function findProblems(root, { deploying }) {
  const files = Object.entries(PRIVATE_FILES);
  const missing = files.filter(([file]) => !existsSync(join(root, file))).map(([file]) => file);
  const placeholders = deploying
    ? files.filter(([file, example]) => !missing.includes(file)
        && readFileSync(join(root, file)).equals(readFileSync(join(root, example)))).map(([file]) => file)
    : [];
  return { missing, placeholders };
}

/** 只补缺少的文件，已有的一律不动。 */
export function usePlaceholders(root) {
  const { missing } = findProblems(root, { deploying: false });
  for (const file of missing) copyFileSync(join(root, PRIVATE_FILES[file]), join(root, file), constants.COPYFILE_EXCL);
  return missing;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL("..", import.meta.url));
  if (process.argv[2] === "--use-placeholders") {
    const copied = usePlaceholders(root);
    console.log(copied.length ? `已补上：${copied.join("、")}` : "没有缺少的文件。");
  } else {
    // wrangler 运行构建命令时用 WRANGLER_COMMAND 说明自己在做什么；只有本地运行是 dev。
    const command = process.env.WRANGLER_COMMAND;
    const { missing, placeholders } = findProblems(root, { deploying: command !== undefined && command !== "dev" });
    if (missing.length) {
      console.error(`缺少 ${missing.join("、")}，已中止。\n只是在本地运行时，执行 npm run placeholders 补上示例词表和占位图。`);
    }
    if (placeholders.length) console.error(`${placeholders.join("、")} 仍是示例或占位图，已中止部署。`);
    if (missing.length || placeholders.length) process.exit(1);
  }
}
