// 链接预览里的视频。「信息」先要头两个字节，得到 206 才会继续下载；静态文件只会整份返回 200，视频会被放弃。

export const VIDEO_PATH = "/og.mp4";

/** `load` 取回整份静态文件。 */
export async function serveVideo(request: Request, load: () => Promise<Response>): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response(null, { status: 405, headers: { allow: "GET, HEAD", "cache-control": "no-store" } });
  }
  const file = await load();
  if (file.status !== 200) return file;
  const bytes = await file.arrayBuffer();
  const headers = new Headers({
    "accept-ranges": "bytes",
    "cache-control": "public, max-age=3600",
    "content-type": "video/mp4",
    // Worker 的响应不套用 _headers，这几项要自己带上（SS-11）。
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
    "x-robots-tag": "noindex",
  });
  const etag = file.headers.get("etag");
  if (etag) headers.set("etag", etag);

  const send = (status: number, start: number, end: number) => {
    headers.set("content-length", String(end - start));
    return new Response(request.method === "HEAD" ? null : bytes.slice(start, end), { status, headers });
  };
  const ifRange = request.headers.get("if-range");
  const range = ifRange !== null && ifRange !== etag ? null : parseRange(request.headers.get("range"), bytes.byteLength);
  if (range === null) return send(200, 0, bytes.byteLength);
  if (range === "unsatisfiable") {
    headers.set("content-range", `bytes */${bytes.byteLength}`);
    return new Response(null, { status: 416, headers });
  }
  headers.set("content-range", `bytes ${range.start}-${range.end - 1}/${bytes.byteLength}`);
  return send(206, range.start, range.end);
}

/** 只支持一段；写法不对或要多段时返回 null，按规范改发整份。`end` 不含在内。 */
function parseRange(header: string | null, size: number): { start: number; end: number } | "unsatisfiable" | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header ?? "");
  if (!match || (match[1] === "" && match[2] === "")) return null;
  if (match[1] === "") {
    const count = Math.min(Number(match[2]), size);
    return count === 0 ? "unsatisfiable" : { start: size - count, end: size };
  }
  const start = Number(match[1]);
  const last = match[2] === "" ? size - 1 : Number(match[2]);
  if (last < start && match[2] !== "") return null;
  return start >= size ? "unsatisfiable" : { start, end: Math.min(last, size - 1) + 1 };
}
