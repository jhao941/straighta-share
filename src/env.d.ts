// wrangler types 只生成 wrangler.jsonc 里声明过的绑定；secret 在这里补上。
interface Env {
  /** 运维令牌的 SHA-256（十六进制）。令牌本身不进服务器和仓库，摘要用 wrangler secret put 写入。 */
  ADMIN_TOKEN_SHA256?: string;
  /** Bark App 给的设备密钥，新举报推送给开发者（SS-15）。 */
  BARK_DEVICE_KEY?: string;
  /** 只在本地联调时设置，指向假的 Bark；线上不设，用 Bark 的公共服务器。 */
  BARK_ENDPOINT?: string;
}
