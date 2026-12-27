import { WorkerEntrypoint } from "cloudflare:workers";
import type { ShareObject } from "./objects.ts";
import { utcDay } from "./quota.ts";
import type { Backend, ShareHandle } from "./router.ts";
import { barkNotifier, notifyNewReports } from "./notify.ts";
import { logError } from "./log.ts";
import { route } from "./router.ts";
import { deployedSwitches } from "./switches.ts";
import { VIDEO_PATH, serveVideo } from "./video.ts";

export { AdminObject, QuotaObject, ReportInboxObject, ShareObject } from "./objects.ts";

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    if (new URL(request.url).pathname === VIDEO_PATH) return serveVideo(request, () => env.ASSETS.fetch(new URL(VIDEO_PATH, request.url)));
    return route(request, backend(env), Date.now());
  },
  /** 每 15 分钟检查一次新举报（SS-15）。没配 Bark 时什么也不做。 */
  async scheduled(_controller, env): Promise<void> {
    if (!env.BARK_DEVICE_KEY) return;
    const inbox = env.REPORTS.get(env.REPORTS.idFromName("reports"));
    const outcome = await notifyNewReports(
      { unnotified: () => inbox.unnotified(), markNotified: (through) => inbox.markNotified(through) },
      barkNotifier(env.BARK_DEVICE_KEY, env.BARK_ENDPOINT),
    );
    if (outcome === "failed") logError("notify");
  },
} satisfies ExportedHandler<Env>;

/** 给开发者的每日报告用，只经服务绑定调用，没有公开地址。不含编号和内容。 */
export class ShareStats extends WorkerEntrypoint<Env> {
  async stats(nowMs: number): Promise<{ day: string; created: number; pendingReports: number }> {
    const day = utcDay(nowMs - 24 * 3600 * 1000);
    const [created, pending] = await Promise.all([
      this.env.QUOTA.get(this.env.QUOTA.idFromName("quota")).createdOn(day),
      this.env.REPORTS.get(this.env.REPORTS.idFromName("reports")).pending(),
    ]);
    return { day, created, pendingReports: pending.length };
  }
}

function backend(env: Env): Backend {
  const shares = env.SHARES;
  const quota = () => env.QUOTA.get(env.QUOTA.idFromName("quota"));
  const reports = () => env.REPORTS.get(env.REPORTS.idFromName("reports"));
  const adminState = () => env.ADMIN.get(env.ADMIN.idFromName("admin"));
  const handle = (stub: DurableObjectStub<ShareObject>): ShareHandle => ({
    create: (document, nowMs) => stub.create(document, nowMs),
    read: (nowMs) => stub.read(nowMs),
    disable: (nowMs) => stub.disable(nowMs),
    expire: (nowMs) => stub.expire(nowMs),
  });
  return {
    switches: deployedSwitches,
    share: (id) => handle(shares.get(shares.idFromName(id))),
    shareByObjectID: (objectID) => {
      try {
        return handle(shares.get(shares.idFromString(objectID)));
      } catch {
        return null;
      }
    },
    reserve: (source, nowMs) => quota().reserve(source, nowMs),
    release: (ticket) => quota().release(ticket),
    addReport: (id, reason, nowMs) => reports().add(id, reason, nowMs),
    listReports: () => reports().list(),
    pendingReports: () => reports().pending(),
    resolveReport: (id, action, nowMs, seenThrough) => reports().resolve(id, action, nowMs, seenThrough),
    createSession: (nowMs) => adminState().createSession(nowMs),
    verifySession: (token, nowMs) => adminState().verifySession(token, nowMs),
    revokeSessions: () => adminState().revokeSessions(),
    allowCreate: async (source) => (await env.CREATE_LIMITER.limit({ key: source })).success,
    allowReport: async (source) => (await env.REPORT_LIMITER.limit({ key: source })).success,
    adminTokenDigest: env.ADMIN_TOKEN_SHA256,
  };
}
