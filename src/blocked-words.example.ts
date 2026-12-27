// 示例词表，只用来让公开仓库能跑起来、能跑测试。线上用的词表不公开，见 README「拦截词表」。
// 自己部署时复制成 src/blocked-words.ts 再改。

export const BLOCKED_WORDS: readonly string[] = ["示例不当词", "exampleword"];

/** 正常课名、教室和教师姓名，测试确认一个都不误伤。 */
export const NORMAL_SAMPLES: readonly string[] = ["高等数学A(1)", "大学英语III", "体育（羽毛球）", "理教A101", "陈明远"];
