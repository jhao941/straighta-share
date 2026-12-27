/**
 * 只在出错时写一行错误类别（SS-07）。调用方不得传入编号、IP 或课表里的任何字段，
 * 只能传操作名、状态码这类类别字段。
 */
export function logError(category: string, fields: Record<string, string | number> = {}): void {
  console.error(JSON.stringify({ error: category, ...fields }));
}
