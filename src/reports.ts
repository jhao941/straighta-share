// 举报收件箱（SS-08）：全站一个 Durable Object，和课表内容分开存放，课表删除后记录仍在。
// 只记编号、原因、时间，30 天后删除；同一个编号最多留 5 条，之后照常接受但不再写。
// 每条记录带递增序号，推送进度和处理结果都按序号记（SS-15、SS-16）。

export const REPORT_REASONS = ["abuse", "sexual", "privacy", "other"] as const;
export type ReportReason = (typeof REPORT_REASONS)[number];
export type Resolution = "disabled" | "dismissed";
export const MAX_REPORTS_PER_SHARE = 5;
export const REPORT_RETENTION_MS = 30 * 24 * 3600 * 1000;
const CLEANUP_INTERVAL_MS = 24 * 3600 * 1000;

export interface ReportEntry {
  reason: ReportReason;
  at: number;
  seq: number;
}

interface ReportRecord {
  entries: ReportEntry[];
  resolution?: { action: Resolution; at: number; seq: number };
}

export interface ReportSummary {
  shareID: string;
  entries: { reason: ReportReason; at: number }[];
  /** 处理过、之后没有新举报时才有；有新举报就重新算作待处理。 */
  resolution: Resolution | null;
  /** 这个编号最新一条举报的序号。处理页把它原样交回 resolve，表示看到了哪一条为止。 */
  latestSeq: number;
}

export interface NotificationBatch {
  count: number;
  reasons: Partial<Record<ReportReason, number>>;
  /** 这一批里最大的序号，推送成功后交给 markNotified。 */
  through: number;
}

export interface ReportStore {
  get(key: string): unknown;
  put(key: string, value: unknown): void;
  delete(key: string): void;
  keys(): string[];
  getAlarm(): Promise<number | null>;
  setAlarm(atMs: number): Promise<void>;
}

export function isReportReason(value: unknown): value is ReportReason {
  return typeof value === "string" && (REPORT_REASONS as readonly string[]).includes(value);
}

export class ReportInbox {
  private readonly store: ReportStore;

  constructor(store: ReportStore) {
    this.store = store;
  }

  async add(shareID: string, reason: ReportReason, nowMs: number): Promise<"recorded" | "ignored"> {
    const key = `report:${shareID}`;
    const record = (this.store.get(key) as ReportRecord | undefined) ?? { entries: [] };
    if (record.entries.length >= MAX_REPORTS_PER_SHARE) return "ignored";
    const seq = this.counter("seq") + 1;
    this.store.put("seq", seq);
    this.store.put(key, { ...record, entries: [...record.entries, { reason, at: nowMs, seq }] });
    if ((await this.store.getAlarm()) === null) await this.store.setAlarm(nowMs + CLEANUP_INTERVAL_MS);
    return "recorded";
  }

  list(): ReportSummary[] {
    return this.records().map(([shareID, record]) => ({
      shareID,
      entries: record.entries.map(({ reason, at }) => ({ reason, at })),
      resolution: isPending(record) ? null : (record.resolution?.action ?? null),
      latestSeq: Math.max(0, ...record.entries.map((entry) => entry.seq)),
    }));
  }

  /** 没有处理过，或处理之后又有新举报的。 */
  pending(): ReportSummary[] {
    return this.list().filter((item) => item.resolution === null);
  }

  /** `seenThrough` 是处理页显示时的 latestSeq：之后才到的举报仍然待处理（SS-16）。 */
  resolve(shareID: string, action: Resolution, nowMs: number, seenThrough: number): boolean {
    const key = `report:${shareID}`;
    const record = this.store.get(key) as ReportRecord | undefined;
    if (!record) return false;
    this.store.put(key, { ...record, resolution: { action, at: nowMs, seq: seenThrough } });
    return true;
  }

  /** 还没推送过的举报。按序号而不是时间判断：同一毫秒到达的举报也不会被漏掉（SS-15）。 */
  unnotified(): NotificationBatch {
    const notified = this.counter("notified");
    const batch: NotificationBatch = { count: 0, reasons: {}, through: notified };
    // 每 15 分钟检查一次，多数时候没有新举报：先比序号，不翻 30 天内的全部记录。
    if (this.counter("seq") <= notified) return batch;
    for (const [, record] of this.records()) {
      for (const entry of record.entries) {
        if (entry.seq <= notified) continue;
        batch.count++;
        batch.reasons[entry.reason] = (batch.reasons[entry.reason] ?? 0) + 1;
        batch.through = Math.max(batch.through, entry.seq);
      }
    }
    return batch;
  }

  markNotified(through: number): void {
    this.store.put("notified", Math.max(this.counter("notified"), through));
  }

  /** 每天清一次，删掉 30 天前的记录；还有记录就排下一次。 */
  async cleanUp(nowMs: number): Promise<void> {
    let remaining = 0;
    for (const [shareID, record] of this.records()) {
      const kept = record.entries.filter((entry) => nowMs - entry.at < REPORT_RETENTION_MS);
      if (kept.length === 0) this.store.delete(`report:${shareID}`);
      else if (kept.length < record.entries.length) this.store.put(`report:${shareID}`, { ...record, entries: kept });
      remaining += kept.length;
    }
    if (remaining > 0) await this.store.setAlarm(nowMs + CLEANUP_INTERVAL_MS);
  }

  private records(): [string, ReportRecord][] {
    return this.store
      .keys()
      .filter((key) => key.startsWith("report:"))
      .map((key) => [key.slice("report:".length), this.store.get(key) as ReportRecord]);
  }

  private counter(key: "seq" | "notified"): number {
    return (this.store.get(key) as number | undefined) ?? 0;
  }
}

function isPending(record: ReportRecord): boolean {
  const resolved = record.resolution;
  return !resolved || record.entries.some((entry) => entry.seq > resolved.seq);
}
