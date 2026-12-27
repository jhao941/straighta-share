// 测试用的内存存储和内存后端，对应 Durable Object 的 ctx.storage 和线上的 Backend。

import { QuotaKeeper } from "../src/quota.ts";
import { ReportInbox, type Resolution } from "../src/reports.ts";
import { AdminSessions } from "../src/sessions.ts";
import type { Backend, ShareHandle } from "../src/router.ts";
import { ShareKeeper, type ShareRecord, type ShareStore } from "../src/share.ts";
import type { Switches } from "../src/switches.ts";

export class MemoryKV {
  readonly map = new Map<string, unknown>();
  alarm: number | null = null;

  get(key: string): any {
    const value = this.map.get(key);
    return value === undefined ? undefined : structuredClone(value);
  }
  put(key: string, value: unknown): void {
    this.map.set(key, structuredClone(value));
  }
  delete(key: string): void {
    this.map.delete(key);
  }
  keys(): string[] {
    return [...this.map.keys()];
  }
  async getAlarm(): Promise<number | null> {
    return this.alarm;
  }
  async setAlarm(atMs: number): Promise<void> {
    this.alarm = atMs;
  }
}

export class MemoryShareStore implements ShareStore {
  record: ShareRecord | undefined;
  alarm: number | null = null;
  failAlarm = 0;
  failClear = 0;
  /** 设好后，setAlarm 会停在这里，直到测试放行。 */
  alarmGate: Promise<void> | null = null;

  read() {
    return this.record === undefined ? undefined : structuredClone(this.record);
  }
  write(record: ShareRecord) {
    this.record = structuredClone(record);
  }
  async setAlarm(atMs: number) {
    if (this.alarmGate) await this.alarmGate;
    if (this.failAlarm > 0) {
      this.failAlarm--;
      throw new Error("alarm failed");
    }
    this.alarm = atMs;
  }
  async clear() {
    if (this.failClear > 0) {
      this.failClear--;
      throw new Error("delete failed");
    }
    this.record = undefined;
    this.alarm = null;
  }
}

/** 路由测试用的后端：规则都走真实的逻辑类，只把存储和限流换成内存版本。 */
export class MemoryBackend implements Backend {
  switches: Switches = { create: true, open: true };
  readonly stores = new Map<string, MemoryShareStore>();
  readonly quotaKV = new MemoryKV();
  readonly reportKV = new MemoryKV();
  readonly quota = new QuotaKeeper(this.quotaKV);
  readonly inbox = new ReportInbox(this.reportKV);
  readonly sessionKV = new MemoryKV();
  readonly sessions = new AdminSessions(this.sessionKV);
  createAllowed = true;
  reportAllowed = true;
  failCreate = false;
  adminTokenDigest: string | undefined;

  storeFor(id: string): MemoryShareStore {
    let store = this.stores.get(id);
    if (!store) {
      store = new MemoryShareStore();
      this.stores.set(id, store);
    }
    return store;
  }

  share(id: string): ShareHandle {
    const keeper = new ShareKeeper(this.storeFor(id));
    return {
      create: async (document, nowMs) => {
        if (this.failCreate) throw new Error("durable object unavailable");
        return keeper.create(document, nowMs);
      },
      read: async (nowMs) => keeper.read(nowMs),
      disable: (nowMs) => keeper.disable(nowMs),
      expire: (nowMs) => keeper.expire(nowMs),
    };
  }
  shareByObjectID(objectID: string): ShareHandle | null {
    const id = [...this.stores.keys()].find((key) => objectIDFor(key) === objectID);
    return id === undefined ? null : this.share(id);
  }
  reserve(source: string, nowMs: number) {
    return this.quota.reserve(source, nowMs);
  }
  async release(ticket: Parameters<QuotaKeeper["release"]>[0]) {
    this.quota.release(ticket);
  }
  addReport(id: string, reason: Parameters<ReportInbox["add"]>[1], nowMs: number) {
    return this.inbox.add(id, reason, nowMs);
  }
  async listReports() {
    return this.inbox.list();
  }
  async pendingReports() {
    return this.inbox.pending();
  }
  async resolveReport(id: string, action: Resolution, nowMs: number, seenThrough: number) {
    return this.inbox.resolve(id, action, nowMs, seenThrough);
  }
  createSession(nowMs: number) {
    return this.sessions.create(nowMs);
  }
  verifySession(token: string, nowMs: number) {
    return this.sessions.verify(token, nowMs);
  }
  async revokeSessions() {
    this.sessions.revokeAll();
  }
  async allowCreate() {
    return this.createAllowed;
  }
  async allowReport() {
    return this.reportAllowed;
  }

  /** 仍有内容的分享，不管能不能读到。 */
  storedIDs(): string[] {
    return [...this.stores.entries()].filter(([, store]) => store.record !== undefined).map(([id]) => id);
  }
}

/** 测试里用编号的十六进制形式冒充 Durable Object 的对象 ID。 */
export function objectIDFor(id: string): string {
  return [...new TextEncoder().encode(id)].map((byte) => byte.toString(16).padStart(2, "0")).join("").padEnd(64, "0");
}
