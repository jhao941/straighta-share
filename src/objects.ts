// Durable Object 外壳：只把平台的存储接到逻辑类上，规则都在 share.ts、quota.ts、reports.ts 里。
import { DurableObject } from "cloudflare:workers";
import { QuotaKeeper, type ReserveOutcome, type Ticket } from "./quota.ts";
import { ReportInbox, type NotificationBatch, type ReportReason, type ReportSummary, type Resolution } from "./reports.ts";
import { AdminSessions } from "./sessions.ts";
import { ShareKeeper, type CreateOutcome, type ShareRecord } from "./share.ts";

export class ShareObject extends DurableObject<Env> {
  private readonly keeper = new ShareKeeper({
    read: () => this.ctx.storage.kv.get<ShareRecord>("share"),
    write: (record) => this.ctx.storage.kv.put("share", record),
    setAlarm: (atMs) => this.ctx.storage.setAlarm(atMs),
    // 兼容日期 2026-02-24 起，deleteAll 连闹钟一起删。
    clear: () => this.ctx.storage.deleteAll(),
  });

  create(document: string, nowMs: number): Promise<CreateOutcome> {
    return this.keeper.create(document, nowMs);
  }
  read(nowMs: number): string | null {
    return this.keeper.read(nowMs);
  }
  disable(nowMs: number): Promise<void> {
    return this.keeper.disable(nowMs);
  }
  expire(nowMs: number): Promise<"kept" | "deleted" | "empty"> {
    return this.keeper.expire(nowMs);
  }
  override async alarm(): Promise<void> {
    await this.keeper.expire(Date.now());
  }
}

export class QuotaObject extends DurableObject<Env> {
  private readonly keeper = new QuotaKeeper({
    get: (key) => this.ctx.storage.kv.get(key),
    put: (key, value) => this.ctx.storage.kv.put(key, value),
    delete: (key) => void this.ctx.storage.kv.delete(key),
    keys: () => [...this.ctx.storage.kv.list()].map(([key]) => key),
    getAlarm: () => this.ctx.storage.getAlarm(),
    setAlarm: (atMs) => this.ctx.storage.setAlarm(atMs),
  });

  reserve(source: string, nowMs: number): Promise<ReserveOutcome> {
    return this.keeper.reserve(source, nowMs);
  }
  release(ticket: Ticket): void {
    this.keeper.release(ticket);
  }
  createdOn(day: string): number {
    return this.keeper.createdOn(day);
  }
  override async alarm(): Promise<void> {
    this.keeper.closeDay(Date.now());
  }
}

export class ReportInboxObject extends DurableObject<Env> {
  private readonly inbox = new ReportInbox({
    get: (key) => this.ctx.storage.kv.get(key),
    put: (key, value) => this.ctx.storage.kv.put(key, value),
    delete: (key) => void this.ctx.storage.kv.delete(key),
    keys: () => [...this.ctx.storage.kv.list()].map(([key]) => key),
    getAlarm: () => this.ctx.storage.getAlarm(),
    setAlarm: (atMs) => this.ctx.storage.setAlarm(atMs),
  });

  add(shareID: string, reason: ReportReason, nowMs: number): Promise<"recorded" | "ignored"> {
    return this.inbox.add(shareID, reason, nowMs);
  }
  list(): ReportSummary[] {
    return this.inbox.list();
  }
  pending(): ReportSummary[] {
    return this.inbox.pending();
  }
  resolve(shareID: string, action: Resolution, nowMs: number, seenThrough: number): boolean {
    return this.inbox.resolve(shareID, action, nowMs, seenThrough);
  }
  unnotified(): NotificationBatch {
    return this.inbox.unnotified();
  }
  markNotified(through: number): void {
    this.inbox.markNotified(through);
  }
  override async alarm(): Promise<void> {
    await this.inbox.cleanUp(Date.now());
  }
}

export class AdminObject extends DurableObject<Env> {
  private readonly sessions = new AdminSessions({
    get: (key) => this.ctx.storage.kv.get(key),
    put: (key, value) => this.ctx.storage.kv.put(key, value),
    delete: (key) => void this.ctx.storage.kv.delete(key),
    keys: () => [...this.ctx.storage.kv.list()].map(([key]) => key),
  });

  createSession(nowMs: number): Promise<{ token: string; expiresAt: number }> {
    return this.sessions.create(nowMs);
  }
  verifySession(token: string, nowMs: number): Promise<boolean> {
    return this.sessions.verify(token, nowMs);
  }
  revokeSessions(): void {
    this.sessions.revokeAll();
  }
}
