// /api/ 的路由。其余路径是静态文件，不进 Worker（SS-11）；链接预览的视频例外，见 video.ts。
// 不合格的请求在这里拒绝，不唤醒 Durable Object；所有响应都带 Cache-Control: no-store。

import { MAX_DOCUMENT_BYTES, checkShareDocument, userText } from "./document.ts";
import { createShareID, isValidShareID } from "./id.ts";
import { sourceKey } from "./ip.ts";
import { logError } from "./log.ts";
import type { ReserveOutcome, Ticket } from "./quota.ts";
import { isReportReason, type ReportReason, type ReportSummary, type Resolution } from "./reports.ts";
import type { CreateOutcome } from "./share.ts";
import type { Switches } from "./switches.ts";
import { sha256Hex } from "./sessions.ts";
import { containsBlockedWord } from "./words.ts";

export interface ShareHandle {
  create(document: string, nowMs: number): Promise<CreateOutcome>;
  read(nowMs: number): Promise<string | null>;
  disable(nowMs: number): Promise<void>;
  expire(nowMs: number): Promise<"kept" | "deleted" | "empty">;
}

/** 路由只依赖这些能力：线上由 Durable Object 和限流绑定实现，测试里接内存版本。 */
export interface Backend {
  switches: Switches;
  share(id: string): ShareHandle;
  /** 清扫脚本从 Cloudflare 的对象列表拿到的是十六进制的对象 ID，不是编号。 */
  shareByObjectID(objectID: string): ShareHandle | null;
  reserve(source: string, nowMs: number): Promise<ReserveOutcome>;
  release(ticket: Ticket): Promise<void>;
  addReport(id: string, reason: ReportReason, nowMs: number): Promise<"recorded" | "ignored">;
  listReports(): Promise<ReportSummary[]>;
  pendingReports(): Promise<ReportSummary[]>;
  resolveReport(id: string, action: Resolution, nowMs: number, seenThrough: number): Promise<boolean>;
  createSession(nowMs: number): Promise<{ token: string; expiresAt: number }>;
  verifySession(token: string, nowMs: number): Promise<boolean>;
  revokeSessions(): Promise<void>;
  allowCreate(source: string): Promise<boolean>;
  allowReport(source: string): Promise<boolean>;
  /** 运维令牌的 SHA-256；没有配置时运维接口全部关闭。 */
  adminTokenDigest: string | undefined;
}

const CREATE_ATTEMPTS = 5;
const MAX_REPORT_BYTES = 1_024;

const SHARE_PATH = /^\/api\/v1\/shares\/([^/]+)$/;
const REPORT_PATH = /^\/api\/v1\/shares\/([^/]+)\/reports$/;
const ADMIN_DISABLE_PATH = /^\/api\/admin\/shares\/([^/]+)\/disable$/;
const ADMIN_EXPIRE_PATH = /^\/api\/admin\/objects\/([0-9a-f]{64})\/expire$/;
const ADMIN_REVIEW_PATH = /^\/api\/admin\/review\/([^/]+)$/;
const SESSION_COOKIE = "sa_admin";

export async function route(request: Request, backend: Backend, nowMs: number): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  const source = sourceKey(request.headers.get("cf-connecting-ip"));

  if (path === "/api/v1/shares") {
    if (request.method !== "POST") return methodNotAllowed("POST");
    return createShare(request, backend, source, nowMs, { checkSwitch: true, useQuota: true });
  }
  const report = REPORT_PATH.exec(path);
  if (report) {
    if (request.method !== "POST") return methodNotAllowed("POST");
    return reportShare(request, backend, report[1] as string, source, nowMs);
  }
  const share = SHARE_PATH.exec(path);
  if (share) {
    // 没有更新接口：已有编号的 PUT、PATCH、POST 都不改变内容（SS-03）。
    if (request.method !== "GET") return methodNotAllowed("GET");
    return readShare(backend, share[1] as string, nowMs);
  }
  if (path.startsWith("/api/admin/")) return admin(request, backend, path, source, nowMs);
  return error(404, "not found");
}

async function createShare(
  request: Request,
  backend: Backend,
  source: string,
  nowMs: number,
  options: { checkSwitch: boolean; useQuota: boolean },
): Promise<Response> {
  if (options.checkSwitch && !backend.switches.create) return error(503, "sharing is turned off");
  if (options.useQuota && !(await backend.allowCreate(source))) return error(429, "too many requests");

  const body = await readText(request, MAX_DOCUMENT_BYTES);
  if (body === "too-large") return error(413, "document too large");
  if (body === "not-utf8") return error(400, "body must be UTF-8 JSON");
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return error(400, "body must be UTF-8 JSON");
  }
  const checked = checkShareDocument(parsed);
  if (!checked.ok) return error(400, checked.error);
  if (containsBlockedWord(userText(checked.document))) return error(422, "document contains blocked words");
  // 存重新序列化的对象而不是原文：原文里的重复字段，各家解析器取值不同，读取端可能看到没检查过的那个。
  const stored = JSON.stringify(checked.document);

  let ticket: Ticket | null = null;
  if (options.useQuota) {
    const reserved = await backend.reserve(source, nowMs);
    if (reserved.status === "site-full") return error(503, "daily limit reached");
    if (reserved.status === "source-full") return error(429, "daily limit reached for this network");
    ticket = reserved.ticket;
  }

  try {
    for (let attempt = 0; attempt < CREATE_ATTEMPTS; attempt++) {
      const id = createShareID();
      const outcome = await backend.share(id).create(stored, nowMs);
      if (outcome.status === "created") {
        return json({ id, expiresAt: Math.floor(outcome.expiresAt / 1000) }, 201);
      }
    }
    logError("id-exhausted");
  } catch {
    logError("durable-object", { op: "create" });
  }
  if (ticket) await backend.release(ticket).catch(() => logError("durable-object", { op: "release" }));
  return error(503, "try again later");
}

async function readShare(backend: Backend, id: string, nowMs: number): Promise<Response> {
  if (!backend.switches.open) return error(503, "opening shared schedules is turned off");
  if (!isValidShareID(id)) return error(404, "not found");
  let document: string | null;
  try {
    document = await backend.share(id).read(nowMs);
  } catch {
    logError("durable-object", { op: "read" });
    return error(503, "try again later");
  }
  if (document === null) return error(404, "not found");
  return new Response(document, { status: 200, headers: JSON_HEADERS });
}

async function reportShare(
  request: Request,
  backend: Backend,
  id: string,
  source: string,
  nowMs: number,
): Promise<Response> {
  if (!(await backend.allowReport(source))) return error(429, "too many requests");
  const body = await readText(request, MAX_REPORT_BYTES);
  let reason: unknown;
  try {
    if (body === "too-large" || body === "not-utf8") throw new Error();
    const parsed = JSON.parse(body) as unknown;
    if (typeof parsed !== "object" || parsed === null || Object.keys(parsed).join() !== "reason") throw new Error();
    reason = (parsed as { reason: unknown }).reason;
  } catch {
    return error(400, "body must be {\"reason\": …}");
  }
  if (!isReportReason(reason)) return error(400, "unknown reason");
  if (!isValidShareID(id)) return error(404, "not found");
  try {
    // 不存在、已过期或已禁用都返回 404，不写任何记录（SS-08）。
    if ((await backend.share(id).read(nowMs)) === null) return error(404, "not found");
    await backend.addReport(id, reason, nowMs);
  } catch {
    logError("durable-object", { op: "report" });
    return error(503, "try again later");
  }
  return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
}

/** 运维接口：令牌和会话都不对时和不存在的路径一样返回 404（SS-09、SS-17）。 */
async function admin(request: Request, backend: Backend, path: string, source: string, nowMs: number): Promise<Response> {
  const bearer = await hasAdminToken(request, backend.adminTokenDigest);
  // 登录只认令牌本身，不能拿会话续出新会话。
  if (path === "/api/admin/session") {
    if (!bearer || request.method !== "POST") return error(404, "not found");
    const session = await backend.createSession(nowMs);
    const maxAge = Math.floor((session.expiresAt - nowMs) / 1000);
    return new Response(null, {
      status: 204,
      headers: {
        "cache-control": "no-store",
        "set-cookie": `${SESSION_COOKIE}=${session.token}; Path=/api/admin; Max-Age=${maxAge}; Secure; HttpOnly; SameSite=Strict`,
      },
    });
  }
  const viaSession = !bearer && (await hasSession(request, backend, nowMs));
  if (!bearer && !viaSession) return error(404, "not found");
  // 会话靠 Cookie：改动操作要求 JSON 请求体，别的网站的表单发不出这种请求（SS-17）。
  if (viaSession && request.method !== "GET" && !isJSONRequest(request)) return error(404, "not found");
  try {
    if (path === "/api/admin/review" && request.method === "GET") return json(await reviewList(backend, nowMs));
    const review = ADMIN_REVIEW_PATH.exec(path);
    if (review && request.method === "POST") return resolveReport(request, backend, review[1] as string, nowMs);
    if (path === "/api/admin/sessions" && request.method === "DELETE") {
      await backend.revokeSessions();
      return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
    }
    if (path === "/api/admin/shares" && request.method === "POST") {
      // 开关关闭时也能创建测试链接（上线顺序第 2、4 步），照样过结构校验和词表，不占当天配额。
      return createShare(request, backend, source, nowMs, { checkSwitch: false, useQuota: false });
    }
    const disable = ADMIN_DISABLE_PATH.exec(path);
    if (disable && request.method === "POST") {
      const id = disable[1] as string;
      if (!isValidShareID(id)) return error(404, "not found");
      await backend.share(id).disable(nowMs);
      return json({ disabled: id });
    }
    const expire = ADMIN_EXPIRE_PATH.exec(path);
    if (expire && request.method === "POST") {
      const handle = backend.shareByObjectID(expire[1] as string);
      if (!handle) return error(404, "not found");
      return json({ result: await handle.expire(nowMs) });
    }
    if (path === "/api/admin/reports" && request.method === "GET") return json(await backend.listReports());
  } catch {
    logError("durable-object", { op: "admin" });
    return error(503, "try again later");
  }
  return error(404, "not found");
}

/** 处理页一次最多列的条数：积压再多，打开一次也只读这么多份课表。 */
const REVIEW_PAGE_SIZE = 20;

/** 处理页要的数据：最早的一批待处理举报，以及课表现在的内容（已失效的为 null）。 */
async function reviewList(backend: Backend, nowMs: number) {
  const pending = (await backend.pendingReports())
    .sort((a, b) => firstReportAt(a) - firstReportAt(b))
    .slice(0, REVIEW_PAGE_SIZE);
  return Promise.all(
    pending.map(async (item) => {
      const document = await backend.share(item.shareID).read(nowMs);
      return { ...item, document: document === null ? null : (JSON.parse(document) as unknown) };
    }),
  );
}

function firstReportAt(item: ReportSummary): number {
  return Math.min(...item.entries.map((entry) => entry.at));
}

async function resolveReport(request: Request, backend: Backend, id: string, nowMs: number): Promise<Response> {
  let action: unknown;
  let seenThrough: unknown;
  try {
    const body = await readText(request, MAX_REPORT_BYTES);
    if (body === "too-large" || body === "not-utf8") throw new Error();
    ({ action, seenThrough } = JSON.parse(body) as { action: unknown; seenThrough: unknown });
  } catch {
    return error(400, "body must be {\"action\": …, \"seenThrough\": …}");
  }
  if ((action !== "disable" && action !== "dismiss") || !Number.isSafeInteger(seenThrough)) return error(400, "bad action");
  if (!isValidShareID(id)) return error(404, "not found");
  // 先禁用再记处理结果：禁用失败时举报仍然待处理，不会显示成已处理。
  if (action === "disable") await backend.share(id).disable(nowMs);
  const found = await backend.resolveReport(id, action === "disable" ? "disabled" : "dismissed", nowMs, seenThrough as number);
  return found ? json({ resolved: id }) : error(404, "not found");
}

function isJSONRequest(request: Request): boolean {
  return (request.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase() === "application/json";
}

async function hasSession(request: Request, backend: Backend, nowMs: number): Promise<boolean> {
  const cookies = request.headers.get("cookie") ?? "";
  for (const part of cookies.split(";")) {
    const [name, ...value] = part.trim().split("=");
    if (name === SESSION_COOKIE) return backend.verifySession(value.join("="), nowMs);
  }
  return false;
}

async function hasAdminToken(request: Request, expectedDigest: string | undefined): Promise<boolean> {
  if (!expectedDigest) return false;
  const header = request.headers.get("authorization") ?? "";
  if (!header.startsWith("Bearer ")) return false;
  const actual = await sha256Hex(header.slice(7));
  // 逐字节比较全部长度，耗时不随第一个不同的位置变化。
  let difference = actual.length ^ expectedDigest.length;
  for (let i = 0; i < actual.length; i++) difference |= actual.charCodeAt(i) ^ (expectedDigest.charCodeAt(i) || 0);
  return difference === 0;
}

/** 边读边数字节，超过上限立即停止，不把超大的请求体整个读进内存。 */
async function readText(request: Request, maxBytes: number): Promise<string | "too-large" | "not-utf8"> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > maxBytes) return "too-large";
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      return "too-large";
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    return "not-utf8";
  }
}

const JSON_HEADERS = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });
}

function error(status: number, message: string): Response {
  return json({ error: message }, status);
}

function methodNotAllowed(allow: string): Response {
  return new Response(null, { status: 405, headers: { allow, "cache-control": "no-store" } });
}
