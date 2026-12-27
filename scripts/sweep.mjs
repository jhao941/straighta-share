// 清扫：补删到期后没删掉的课表（SS-02）。平时由每条分享自己的闹钟删除，额度用尽或存储故障之后才需要运行。
//   npm run sweep            只统计还有数据的对象，不改动任何内容
//   npm run sweep -- --run   逐个触发到期检查：到期或已禁用的删除，没到期的原样保留
// 列对象用本机 wrangler 的登录；--run 还要运维令牌，先读环境变量 ADMIN_TOKEN，没有再读钥匙串。
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const WORKER = "straighta-share";
const CLASS = "ShareObject";
const PAGE_SIZE = 1000;
/** 边缘限流是同一 IP 10 秒 50 次（SS-06），按 10 秒 40 次走。 */
const SPACING_MS = 250;
const RETRY_WAIT_MS = 10_000;
const ATTEMPTS = 3;

/** 找出存放课表的命名空间。必须恰好一个，配额、举报和会话的对象不能混进来。 */
export async function findNamespace(getPage) {
  const matches = [];
  for (let page = 1; ; page++) {
    const body = await getPage(`/workers/durable_objects/namespaces?page=${page}&per_page=100`);
    matches.push(...body.result.filter((item) => item.script === WORKER && item.class === CLASS));
    if (page >= (body.result_info?.total_pages ?? 1)) break;
  }
  if (matches.length !== 1) throw new Error(`应当只有一个 ${CLASS} 命名空间，实际找到 ${matches.length} 个。`);
  return matches[0].id;
}

/** 还有数据的对象 ID。删空的对象也会留在列表里，按 hasStoredData 去掉。 */
export async function listStoredObjects(getPage, namespace) {
  const ids = new Set();
  let cursor = "";
  for (;;) {
    const query = new URLSearchParams({ limit: String(PAGE_SIZE), ...(cursor && { cursor }) });
    const body = await getPage(`/workers/durable_objects/namespaces/${namespace}/objects?${query}`);
    for (const item of body.result) if (item.hasStoredData) ids.add(item.id);
    const next = body.result_info?.cursor;
    if (!next || next === cursor || body.result.length === 0) return [...ids];
    cursor = next;
  }
}

/**
 * 逐个触发到期检查，到没到期由服务器判断。`expire` 返回 `{ status, result }`，网络错误时抛错。
 * 中途停下再运行也没关系：没到期的不会被删，删过的不会再出现。
 */
export async function sweep(ids, expire, { sleep = wait, progress = () => {} } = {}) {
  const summary = { deleted: 0, kept: 0, empty: 0, failed: 0 };
  for (const [index, id] of ids.entries()) {
    if (index > 0) await sleep(SPACING_MS);
    const outcome = await expireWithRetry(id, expire, sleep);
    summary[outcome]++;
    progress(index + 1, summary);
  }
  return summary;
}

async function expireWithRetry(id, expire, sleep) {
  for (let attempt = 1; ; attempt++) {
    const { status, result } = await expire(id).catch(() => ({ status: 0 }));
    if (status === 200 && ["deleted", "kept", "empty"].includes(result)) return result;
    // 令牌不对时运维接口和不存在的路径一样返回 404（SS-09），继续下去只会全部失败。
    if (status === 404) throw new Error("服务器不接受运维令牌，已停止。");
    if (attempt === ATTEMPTS) return "failed";
    await sleep(RETRY_WAIT_MS);
  }
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function run(command, args) {
  return execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
}

function cloudflareToken() {
  const wrangler = fileURLToPath(new URL("../node_modules/.bin/wrangler", import.meta.url));
  try {
    const { token } = JSON.parse(run(wrangler, ["auth", "token", "--json"]));
    if (token) return token;
  } catch {}
  throw new Error("没有可用的 Cloudflare 登录，先运行 npx wrangler login。");
}

function adminToken() {
  if (process.env.ADMIN_TOKEN) return process.env.ADMIN_TOKEN;
  try {
    return run("/usr/bin/security", ["find-generic-password", "-s", "straighta-share-admin", "-w"]);
  } catch {
    throw new Error("没有运维令牌：设置环境变量 ADMIN_TOKEN，或把它存进钥匙串的 straighta-share-admin。");
  }
}

async function main() {
  const args = process.argv.slice(2);
  if (args.some((arg) => arg !== "--run")) throw new Error("用法：npm run sweep [-- --run]");
  const headers = { authorization: `Bearer ${cloudflareToken()}` };
  const get = async (url) => {
    const response = await fetch(url, { headers });
    const body = await response.json().catch(() => null);
    if (!response.ok || !Array.isArray(body?.result)) throw new Error(`Cloudflare 接口返回 ${response.status}。`);
    return body;
  };

  // 端到端测试把两个地址指向本机。
  const origin = process.env.SWEEP_ORIGIN ?? "https://classwith.me";
  let api = process.env.SWEEP_ACCOUNT_API;
  if (!api) {
    const root = "https://api.cloudflare.com/client/v4/accounts";
    let account = process.env.CLOUDFLARE_ACCOUNT_ID;
    if (!account) {
      const accounts = (await get(root)).result;
      if (accounts.length !== 1) throw new Error("登录了多个 Cloudflare 账号，用 CLOUDFLARE_ACCOUNT_ID 指定一个。");
      account = accounts[0].id;
    }
    api = `${root}/${account}`;
  }

  const getPage = (path) => get(api + path);
  const ids = await listStoredObjects(getPage, await findNamespace(getPage));
  console.log(`还有数据的课表：${ids.length} 份，包括没到期的。`);
  if (!args.includes("--run")) {
    if (ids.length > 0) console.log("要删除其中到期的，运行 npm run sweep -- --run。");
    return;
  }
  if (ids.length === 0) return;

  const token = adminToken();
  console.log(`逐个检查，约需 ${Math.max(1, Math.ceil((ids.length * SPACING_MS) / 60_000))} 分钟，可以随时停止后重新运行。`);
  const summary = await sweep(
    ids,
    async (id) => {
      const response = await fetch(`${origin}/api/admin/objects/${id}/expire`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}` },
      });
      return { status: response.status, result: (await response.json().catch(() => null))?.result };
    },
    { progress: (done) => void (done % 100 === 0 && console.log(`已检查 ${done} / ${ids.length}`)) },
  );
  console.log(`删除 ${summary.deleted} 份，保留 ${summary.kept} 份，已经是空的 ${summary.empty} 份，失败 ${summary.failed} 份。`);
  if (summary.failed > 0) {
    console.log("失败的稍后重新运行即可。");
    process.exitCode = 1;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
