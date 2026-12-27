// 新举报推送给开发者（SS-15）。通知里只有条数和原因，不含编号和课表内容：
// Bark 的公共转发服务器能看到通知文字。内容只在点开后的处理页里，由本服务器直接返回。

import type { NotificationBatch, ReportReason } from "./reports.ts";

export const REVIEW_URL = "https://classwith.me/review";

const REASON_LABELS: Record<ReportReason, string> = {
  abuse: "辱骂或骚扰",
  sexual: "色情低俗",
  privacy: "泄露他人隐私",
  other: "其他",
};

export interface Notification {
  title: string;
  body: string;
  url?: string;
}

/** 发出返回 true；失败返回 false，不抛错。 */
export type Notifier = (notification: Notification) => Promise<boolean>;

export interface NotificationSource {
  unnotified(): Promise<NotificationBatch>;
  markNotified(through: number): Promise<void>;
}

export async function notifyNewReports(source: NotificationSource, notify: Notifier): Promise<"none" | "sent" | "failed"> {
  const batch = await source.unnotified();
  if (batch.count === 0) return "none";
  const reasons = (Object.entries(batch.reasons) as [ReportReason, number][])
    .map(([reason, count]) => `${REASON_LABELS[reason]} ${count}`)
    .join("、");
  const sent = await notify({ title: "分享课表有新举报", body: `${batch.count} 条：${reasons}。点开处理。`, url: REVIEW_URL });
  // 没发出去就不标记，下一轮连同新到的一起再发。
  if (!sent) return "failed";
  await source.markNotified(batch.through);
  return "sent";
}

/** Bark 的推送接口；deviceKey 是 Bark App 给的那串，存成 secret。 */
export function barkNotifier(deviceKey: string, endpoint = "https://api.day.app/push", fetcher: typeof fetch = fetch): Notifier {
  return async (notification) => {
    try {
      const response = await fetcher(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json; charset=utf-8" },
        body: JSON.stringify({ device_key: deviceKey, group: "满绩课表", ...notification }),
      });
      return response.ok;
    } catch {
      return false;
    }
  };
}
