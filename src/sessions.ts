// 处理页的登录（SS-17）：开发者在手机上粘贴一次运维令牌，换一个 400 天的会话 Cookie。
// 只存会话的 SHA-256，最多 5 个，多出的删掉最早的；全部作废后要重新登录。

export const SESSION_LIFETIME_MS = 400 * 24 * 3600 * 1000;
export const MAX_SESSIONS = 5;

export interface SessionStore {
  get(key: string): unknown;
  put(key: string, value: unknown): void;
  delete(key: string): void;
  keys(): string[];
}

interface Session {
  createdAt: number;
  expiresAt: number;
}

export class AdminSessions {
  private readonly store: SessionStore;

  constructor(store: SessionStore) {
    this.store = store;
  }

  /** 返回给浏览器的会话值；服务器只留它的摘要。 */
  async create(nowMs: number): Promise<{ token: string; expiresAt: number }> {
    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    const token = btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    const key = `session:${await sha256Hex(token)}`;
    const expiresAt = nowMs + SESSION_LIFETIME_MS;
    this.store.put(key, { createdAt: nowMs, expiresAt } satisfies Session);
    const live = this.sessions()
      .filter(([sessionKey, session]) => {
        if (session.expiresAt > nowMs) return true;
        this.store.delete(sessionKey);
        return false;
      })
      .sort(([, a], [, b]) => b.createdAt - a.createdAt);
    for (const [sessionKey] of live.slice(MAX_SESSIONS)) this.store.delete(sessionKey);
    return { token, expiresAt };
  }

  async verify(token: string, nowMs: number): Promise<boolean> {
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return false;
    const session = this.store.get(`session:${await sha256Hex(token)}`) as Session | undefined;
    return session !== undefined && session.expiresAt > nowMs;
  }

  revokeAll(): void {
    for (const [key] of this.sessions()) this.store.delete(key);
  }

  private sessions(): [string, Session][] {
    return this.store
      .keys()
      .filter((key) => key.startsWith("session:"))
      .map((key) => [key, this.store.get(key) as Session]);
  }
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
