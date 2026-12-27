import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const PUBLIC = new URL("../public/", import.meta.url).pathname;
const read = (path: string) => readFileSync(join(PUBLIC, path), "utf8");
const examples = JSON.parse(readFileSync(new URL("./fixtures/share-ids.json", import.meta.url), "utf8")) as {
  accept: string[];
  reject: string[];
};

/** 在沙箱里跑落地页的内联脚本，返回判断出的环境、二维码内容，以及点复制按钮写进剪贴板的内容。 */
function runLanding(options: { userAgent: string; touchPoints?: number; pathname: string; figure?: boolean }) {
  const html = read("index.html");
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1] as string);
  const elements = new Map<string, any>();
  const element = (id: string) => {
    if (!elements.has(id)) elements.set(id, { id, style: {}, innerHTML: "", href: "", textContent: "", appendChild() {} });
    return elements.get(id);
  };
  const classes = new Set<string>();
  let heroBottom = 268;
  const listeners: (() => void)[] = [];
  let themeColor: string | null = null;
  const added: string[] = [];
  const levels: string[] = [];
  const copied: string[] = [];
  const context = {
    navigator: {
      userAgent: options.userAgent,
      maxTouchPoints: options.touchPoints ?? 0,
      clipboard: { writeText: async (text: string) => void copied.push(text) },
    },
    location: { pathname: options.pathname },
    document: {
      body: { dataset: {} as Record<string, string>, classList: {
        add: (name: string) => classes.add(name),
        toggle: (name: string, on: boolean) => (on ? classes.add(name) : classes.delete(name)),
      } },
      head: { appendChild: (meta: any) => (themeColor = meta.content) },
      querySelector: () => ({ getBoundingClientRect: () => ({ bottom: heroBottom }) }),
      querySelectorAll: () => [],
      getElementById: element,
      createElement: () => ({ style: {}, remove: () => (themeColor = null) }),
    },
    window: {
      addEventListener: (_name: string, listener: () => void) => listeners.push(listener),
    } as any,
    qrcode: undefined as any,
  };
  runInNewContext(read("vendor/qrcode.js"), context);
  if (options.figure !== false) runInNewContext(read("qr-figure.js"), context);
  const library = context.qrcode;
  context.qrcode = context.window.qrcode = (type: number, level: string) => {
    const qr = library(type, level);
    const addData = qr.addData;
    levels.push(level);
    qr.addData = (text: string) => { added.push(text); addData(text); };
    return qr;
  };
  for (const script of scripts) runInNewContext(script, context);
  element("copy").onclick();
  /** 滚动到头图下沿位于 bottom 之后，状态栏有没有跟着头图上色。 */
  const tintedAt = (bottom: number) => {
    heroBottom = bottom;
    listeners.forEach((listener) => listener());
    return { strip: classes.has("tinted"), themeColor };
  };
  return { env: context.document.body.dataset.env, qr: added, levels, svg: element("qr").innerHTML as string, library,
    copied, hasLink: classes.has("has-link"), report: element("report").href, tintedAt };
}

const UA = {
  iPhoneSafari:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 27_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.3 Mobile/15E148 Safari/604.1",
  iPhoneWeChat:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 27_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 MicroMessenger/8.0.60(0x18003c2f) NetType/WIFI Language/zh_CN",
  iPhoneQQ:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 27_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 QQ/9.1.75.606 V1_IPH_SQ_9.1.75_1_APP_A Pixel/1179 Core/WKWebView",
  iPhoneWeibo:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 27_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Weibo (iPhone18,1__weibo__16.2.0__iphone__os27.3)",
  iPhoneChrome:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 27_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/140.0 Mobile/15E148 Safari/604.1",
  iPadDesktopMode:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.3 Safari/605.1.15",
  macSafari:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.3 Safari/605.1.15",
  macWeChat:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) MacWechat/4.0 MicroMessenger/6.8.0(0x16080000) NetType/WIFI",
  windowsChrome: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36",
  androidChrome: "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Mobile Safari/537.36",
  androidWeChat:
    "Mozilla/5.0 (Linux; Android 15; V2309A) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/130.0 Mobile Safari/537.36 XWEB/1300333 MicroMessenger/8.0.60.2800(0x28003C3D) NetType/WIFI",
};

test("SS-11：按浏览器分流，iPad 的电脑版 UA 按触屏归为 iPad", () => {
  const cases: [keyof typeof UA, number, string][] = [
    ["iPhoneSafari", 5, "safari"],
    ["iPhoneWeChat", 5, "wechat"],
    ["iPhoneQQ", 5, "copy"],
    ["iPhoneWeibo", 5, "copy"],
    ["iPhoneChrome", 5, "copy"],
    ["iPadDesktopMode", 5, "safari"],
    ["macSafari", 0, "desktop"],
    ["macWeChat", 0, "desktop"],
    ["windowsChrome", 0, "desktop"],
    ["androidChrome", 5, "other"],
    ["androidWeChat", 5, "other"],
  ];
  for (const [name, touchPoints, expected] of cases) {
    assert.equal(runLanding({ userAgent: UA[name], touchPoints, pathname: "/a7Kq2ZxP9m" }).env, expected, name);
  }
});

test("SS-11：只有电脑显示二维码，内容只是规范地址", () => {
  const desktop = runLanding({ userAgent: UA.windowsChrome, pathname: "/a7Kq2ZxP9m" });
  assert.deepEqual(desktop.qr, ["https://classwith.me/a7Kq2ZxP9m"]);
  assert.equal(desktop.report, "/report#a7Kq2ZxP9m");
  assert.deepEqual(runLanding({ userAgent: UA.iPhoneSafari, touchPoints: 5, pathname: "/a7Kq2ZxP9m" }).qr, []);
  // location.pathname 本来就不含查询参数和片段；不合法的路径（含根路径）不生成二维码。
  for (const pathname of ["/", "/a7Kq2ZxP90", "/a7Kq2ZxP9m/x", "/report"]) {
    const page = runLanding({ userAgent: UA.windowsChrome, pathname });
    assert.deepEqual(page.qr, [], pathname);
    assert.equal(page.hasLink, false, pathname);
  }
});

test("SS-11：二维码中央的图案只挡住正中一小块，其余格子原样，纠错用最高一档", () => {
  for (const id of ["a7Kq2ZxP9m", "6Y65FtasNR", "ZZZZZZZZZZ", "1111111111"]) {
    const page = runLanding({ userAgent: UA.macSafari, pathname: `/${id}` });
    assert.deepEqual(page.levels, ["H"]);
    const original = page.library(0, "H");
    original.addData(`https://classwith.me/${id}`);
    original.make();
    const size = original.getModuleCount();
    assert.equal(size, 33);
    const drawn = new Set([...page.svg.matchAll(/M(\d+) (\d+)h1v1h-1z/g)].map((match) => `${match[2]},${match[1]}`));
    let cleared = 0;
    for (let row = 0; row < size; row++) {
      for (let column = 0; column < size; column++) {
        const dark = original.isDark(row, column);
        if (drawn.has(`${row},${column}`) === dark) continue;
        assert.ok(dark, `多画了 ${row},${column}`);
        // 图案占正中 8 格，加四周留白一共不超过 11 格。
        assert.ok(Math.abs(row - 16) <= 5 && Math.abs(column - 16) <= 5, `挡住了 ${row},${column}`);
        cleared++;
      }
    }
    assert.ok(cleared > 0);
    assert.match(page.svg, /h\.5v\.5h-\.5z/);
  }
});

test("SS-11：二维码中央的图案没有加载时，二维码仍然完整", () => {
  const page = runLanding({ userAgent: UA.macSafari, pathname: "/a7Kq2ZxP9m", figure: false });
  const original = page.library(0, "H");
  original.addData("https://classwith.me/a7Kq2ZxP9m");
  original.make();
  const size = original.getModuleCount();
  const drawn = new Set([...page.svg.matchAll(/M(\d+) (\d+)h1v1h-1z/g)].map((match) => `${match[2]},${match[1]}`));
  for (let row = 0; row < size; row++) {
    for (let column = 0; column < size; column++) assert.equal(drawn.has(`${row},${column}`), original.isDark(row, column));
  }
});

test("iPhone 的 Safari 状态栏跟着头图上色，头图滚出屏幕时让开", () => {
  const pathname = "/a7Kq2ZxP9m";
  const page = runLanding({ userAgent: UA.iPhoneSafari, touchPoints: 5, pathname });
  const on = { strip: true, themeColor: "#9791f5" };
  const off = { strip: false, themeColor: null };
  assert.deepEqual(page.tintedAt(268), on);
  assert.deepEqual(page.tintedAt(-40), off, "头图滚出屏幕");
  assert.deepEqual(page.tintedAt(268), on, "回到顶部");
  for (const [userAgent, touchPoints] of [[UA.iPhoneWeChat, 5], [UA.iPhoneQQ, 5], [UA.iPadDesktopMode, 5], [UA.macSafari, 0], [UA.androidChrome, 5]] as const) {
    assert.deepEqual(runLanding({ userAgent, touchPoints, pathname }).tintedAt(268), off, userAgent);
  }
});

test("SS-11：复制按钮只复制规范地址，不带说明文字", () => {
  // 剪贴板里混进别的文字，粘贴到 Safari 就会变成搜索。
  for (const userAgent of [UA.iPhoneQQ, UA.iPhoneWeChat, UA.androidChrome]) {
    assert.deepEqual(runLanding({ userAgent, touchPoints: 5, pathname: "/a7Kq2ZxP9m" }).copied, ["https://classwith.me/a7Kq2ZxP9m"]);
  }
});

test("SS-11：落地页带 noindex、no-referrer 和自动弹卡片的 App Clip 标签；举报页不带", () => {
  const landing = read("index.html");
  assert.match(landing, /<meta name="robots" content="noindex">/);
  assert.match(landing, /<meta name="referrer" content="no-referrer">/);
  assert.match(landing, /<meta name="apple-itunes-app" content="[^"]*app-clip-bundle-id=com\.hao941\.StraightA\.Clip[^"]*app-clip-display=card"/);
  assert.doesNotMatch(read("report.html"), /apple-itunes-app/);
  assert.match(read("_headers"), /X-Robots-Tag: noindex/);
  assert.match(read("_headers"), /Referrer-Policy: no-referrer/);
});

test("链接预览的图和视频都在本站，合计不超过苹果规定的 10 MB", () => {
  const landing = read("index.html");
  const file = (property: string) => {
    const url = landing.match(new RegExp(`<meta property="${property}" content="https://classwith\\.me/([^"]+)">`))?.[1];
    assert.ok(url, property);
    return url;
  };
  const files = [file("og:image"), file("og:video"), "icon.png"];
  const bytes = files.reduce((sum, name) => sum + statSync(join(PUBLIC, name)).size, 0);
  assert.ok(bytes < 10_000_000, `${bytes} 字节`);
});

test("SS-11：落地页不出现课表名，也不加载第三方资源", () => {
  for (const page of ["index.html", "report.html", "review.html"]) {
    const html = read(page);
    for (const match of html.matchAll(/(?:src|href)="([^"]+)"/g)) {
      const target = match[1] as string;
      // 「#」开头的是页内图标的引用。
      assert.ok(/^(\/(?!\/)|#)/.test(target) || target.startsWith("https://apps.apple.com/"), `${page}: ${target}`);
    }
    assert.doesNotMatch(html, /fetch\("https?:/, page);
  }
});

test("SS-12：AASA 先排除再匹配 10 个字符的路径，App ID 与工程一致", () => {
  const aasa = JSON.parse(read(".well-known/apple-app-site-association"));
  const detail = aasa.applinks.details[0];
  assert.deepEqual(detail.appIDs, ["A4T4WK979X.com.hao941.StraightA"]);
  assert.deepEqual(aasa.appclips.apps, ["A4T4WK979X.com.hao941.StraightA.Clip"]);
  const components = detail.components as { "/": string; exclude?: boolean }[];
  const match = components.findIndex((component) => component["/"] === "/??????????");
  assert.equal(match, components.length - 1, "匹配项排在最后");
  assert.ok(components.slice(0, match).every((component) => component.exclude === true));
  const excluded = components.filter((c) => c.exclude).map((c) => c["/"]);
  for (const path of ["/api/*", "/report*", "/robots.txt", "/index.html"]) assert.ok(excluded.includes(path), path);
});

test("SS-12：落在 10 个字符规则里的静态文件都被排除了", () => {
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else files.push(`/${relative(PUBLIC, full)}`);
    }
  };
  walk(PUBLIC);
  const aasa = JSON.parse(read(".well-known/apple-app-site-association"));
  const excluded = new Set(
    (aasa.applinks.details[0].components as { "/": string; exclude?: boolean }[]).filter((c) => c.exclude).map((c) => c["/"]),
  );
  const tenCharacters = files.filter((path) => /^\/[^/]{10}$/.test(path));
  assert.ok(tenCharacters.length > 0);
  for (const path of tenCharacters) assert.ok(excluded.has(path), `${path} 会被当成课表链接`);
});

test("SS-12：和 App 共用的编号例子：合法的都匹配；含 0 的 10 位路径也匹配，交给 OL-01 拒绝", () => {
  const pattern = /^\/[^/]{10}$/;
  for (const id of examples.accept) assert.ok(pattern.test(`/${id}`), id);
  assert.ok(pattern.test("/a7Kq2ZxP90"));
});

test("SS-16：处理页只用 textContent 显示课表文字，不出现 innerHTML；不带 App Clip 标签", () => {
  const html = read("review.html");
  assert.doesNotMatch(html, /innerHTML|insertAdjacentHTML|outerHTML|document\.write/);
  assert.doesNotMatch(html, /apple-itunes-app/);
  assert.match(html, /<meta name="robots" content="noindex">/);
});
