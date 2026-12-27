// 每条分享一个 Durable Object，这里是它不依赖平台的逻辑（SS-01、SS-02、SS-09）。
// 占用编号在同步段里完成：读到空位就立刻写入待生效记录，中间不让出执行权，两个创建请求不会同时占到同一个编号。

export const SHARE_LIFETIME_MS = 72 * 3600 * 1000;
/** 删除失败后的重试间隔。闹钟先排下一次再删，不依赖平台的 6 次自动重试（SS-02）。 */
export const DELETE_RETRY_MS = 10 * 60 * 1000;

/** pending：已占编号、闹钟还没设好，对外和不存在一样。disabled：后台禁用，等待删除。 */
export type ShareState = "pending" | "active" | "disabled";

export interface ShareRecord {
  document: string;
  expiresAt: number;
  state: ShareState;
}

export interface ShareStore {
  read(): ShareRecord | undefined;
  write(record: ShareRecord): void;
  setAlarm(atMs: number): Promise<void>;
  /** 删除全部内容和闹钟。 */
  clear(): Promise<void>;
}

export type CreateOutcome = { status: "created"; expiresAt: number } | { status: "taken" };

export class ShareKeeper {
  private readonly store: ShareStore;

  constructor(store: ShareStore) {
    this.store = store;
  }

  /** 已有记录（哪怕已过期或待删除）就返回 taken，绝不覆盖。闹钟设置失败时抛错，不留可读的内容。 */
  async create(document: string, nowMs: number): Promise<CreateOutcome> {
    if (this.store.read() !== undefined) return { status: "taken" };
    const expiresAt = nowMs + SHARE_LIFETIME_MS;
    this.store.write({ document, expiresAt, state: "pending" });
    try {
      await this.store.setAlarm(expiresAt);
    } catch (error) {
      await this.store.clear().catch(() => {});
      throw error;
    }
    this.store.write({ document, expiresAt, state: "active" });
    return { status: "created", expiresAt };
  }

  /** 是否能读到只看记录和时刻，不依赖清理有没有执行（SS-02）。 */
  read(nowMs: number): string | null {
    const record = this.store.read();
    if (record === undefined || record.state !== "active" || nowMs >= record.expiresAt) return null;
    return record.document;
  }

  /** 禁用立即生效；删除失败也没关系，闹钟和清扫会补删（SS-09）。没有恢复的方法。 */
  async disable(nowMs: number): Promise<void> {
    const record = this.store.read();
    if (record === undefined) return;
    this.store.write({ ...record, state: "disabled" });
    await this.store.setAlarm(nowMs).catch(() => {});
    await this.store.clear().catch(() => {});
  }

  /** 闹钟和清扫脚本共用。该删的先排下一次重试再删除，删除失败时抛错，留给下一次。 */
  async expire(nowMs: number): Promise<"kept" | "deleted" | "empty"> {
    const record = this.store.read();
    if (record === undefined) return "empty";
    if (record.state === "active" && nowMs < record.expiresAt) {
      await this.store.setAlarm(record.expiresAt);
      return "kept";
    }
    let rescheduled = true;
    await this.store.setAlarm(nowMs + DELETE_RETRY_MS).catch(() => {
      rescheduled = false;
    });
    try {
      await this.store.clear();
    } catch (error) {
      if (!rescheduled) throw error;
      return "kept";
    }
    return "deleted";
  }
}
