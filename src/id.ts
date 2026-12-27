// 分享编号（SS-01）。App 那边有同一套规则（OL-01），两边用 test/fixtures/share-ids.json 里同一组例子测试。

/** 去掉 0、O、I、l 的数字和大小写字母，共 58 个，区分大小写。 */
export const ID_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
export const ID_LENGTH = 10;

const ID_PATTERN = new RegExp(`^[${ID_ALPHABET}]{${ID_LENGTH}}$`);

/** 232 = 58 × 4：大于等于它的字节直接丢弃，取模后每个字符的概率才相等。 */
const ACCEPT_BELOW = Math.floor(256 / ID_ALPHABET.length) * ID_ALPHABET.length;

export type RandomFill = (bytes: Uint8Array) => void;

const secureRandom: RandomFill = (bytes) => {
  crypto.getRandomValues(bytes);
};

export function createShareID(fill: RandomFill = secureRandom): string {
  let id = "";
  const buffer = new Uint8Array(32);
  while (id.length < ID_LENGTH) {
    fill(buffer);
    for (const byte of buffer) {
      if (byte >= ACCEPT_BELOW) continue;
      id += ID_ALPHABET[byte % ID_ALPHABET.length];
      if (id.length === ID_LENGTH) break;
    }
  }
  return id;
}

export function isValidShareID(value: string): boolean {
  return ID_PATTERN.test(value);
}
