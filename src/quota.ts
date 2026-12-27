// 全站每日创建上限（SS-13）和每个来源每日上限（SS-14），一个 Durable Object 管全站。
// 来源只存带密钥的摘要，密钥每个 UTC 日新生成，换日时连同计数一起删除，之后无法还原出 IP。
// 删除由零点的闹钟触发，不等下一个创建请求：关掉创建后也按时删。

export const SITE_DAILY_LIMIT = 5_000;
export const SOURCE_DAILY_LIMIT = 200;

/** 同步的键值存储：检查和计数之间不让出执行权，并发到达上限时不会超发。 */
export interface QuotaStore {
  get(key: string): unknown;
  put(key: string, value: unknown): void;
  delete(key: string): void;
  keys(): string[];
  getAlarm(): Promise<number | null>;
  setAlarm(atMs: number): Promise<void>;
}

export type Ticket = { day: string; digest: string };
export type ReserveOutcome = { status: "ok"; ticket: Ticket } | { status: "site-full" } | { status: "source-full" };

export class QuotaKeeper {
  private readonly store: QuotaStore;

  constructor(store: QuotaStore) {
    this.store = store;
  }

  async reserve(source: string, nowMs: number): Promise<ReserveOutcome> {
    for (;;) {
      const day = this.today(nowMs);
      const secret = this.startDay(day);
      const digest = await keyedDigest(secret, source);
      // 算摘要时让出了执行权，期间可能换了日：重新来过，不能用旧密钥的摘要记到新的一天。
      if (this.store.get("day") !== day) continue;
      const total = (this.store.get("total") as number | undefined) ?? 0;
      if (total >= SITE_DAILY_LIMIT) return { status: "site-full" };
      const sourceCount = (this.store.get(`source:${digest}`) as number | undefined) ?? 0;
      if (sourceCount >= SOURCE_DAILY_LIMIT) return { status: "source-full" };
      this.store.put("total", total + 1);
      this.store.put(`source:${digest}`, sourceCount + 1);
      const alarm = await this.store.getAlarm();
      if (alarm === null || alarm <= nowMs) await this.store.setAlarm(Date.parse(`${day}T00:00:00Z`) + DAY_MS);
      return { status: "ok", ticket: { day, digest } };
    }
  }

  /** 创建失败时退回名额，只有创建成功才算数。跨日后的退回直接忽略。 */
  release(ticket: Ticket): void {
    if (this.store.get("day") !== ticket.day) return;
    const total = (this.store.get("total") as number | undefined) ?? 0;
    const sourceCount = (this.store.get(`source:${ticket.digest}`) as number | undefined) ?? 0;
    this.store.put("total", Math.max(total - 1, 0));
    if (sourceCount <= 1) this.store.delete(`source:${ticket.digest}`);
    else this.store.put(`source:${ticket.digest}`, sourceCount - 1);
  }

  /** 某个 UTC 日成功创建了多少个链接，给每日报告用；只记得当天和前一天。 */
  createdOn(day: string): number {
    if (this.store.get("day") === day) return (this.store.get("total") as number | undefined) ?? 0;
    const previous = this.store.get("previous") as { day: string; total: number } | undefined;
    return previous?.day === day ? previous.total : 0;
  }

  /** 零点的闹钟调用：存的还是前一天，就删掉它的密钥和计数。 */
  closeDay(nowMs: number): void {
    const stored = this.store.get("day");
    if (typeof stored === "string" && stored < utcDay(nowMs)) this.forgetDay();
  }

  /** 日期只往前走：零点前进来、零点后才轮到的请求算进新的一天，不把新一天的计数清零。 */
  private today(nowMs: number): string {
    const stored = this.store.get("day");
    const day = utcDay(nowMs);
    return typeof stored === "string" && stored > day ? stored : day;
  }

  /** 删掉当天的密钥和全部计数，只留总数给每日报告。 */
  private forgetDay(): void {
    const day = this.store.get("day");
    const previous =
      typeof day === "string" ? { day, total: (this.store.get("total") as number | undefined) ?? 0 } : this.store.get("previous");
    for (const key of this.store.keys()) this.store.delete(key);
    if (previous !== undefined) this.store.put("previous", previous);
  }

  private startDay(day: string): string {
    if (this.store.get("day") !== day) {
      this.forgetDay();
      const secret = new Uint8Array(32);
      crypto.getRandomValues(secret);
      this.store.put("day", day);
      this.store.put("secret", toHex(secret));
    }
    return this.store.get("secret") as string;
  }
}

const DAY_MS = 24 * 3600 * 1000;

export function utcDay(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

async function keyedDigest(secretHex: string, source: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", fromHex(secretHex), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(source));
  return toHex(new Uint8Array(signature));
}

function toHex(bytes: Uint8Array): string {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function fromHex(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}
