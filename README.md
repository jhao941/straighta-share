# straighta-share

满绩课表“分享课表”的服务器，运行在 [classwith.me](https://classwith.me)。

在 App 中选择“分享课表”后，App 会上传所选的一份课表，并生成形如 `https://classwith.me/{编号}` 的链接。取得链接的任何人均可在 72 小时内通过 App Clip 或 App 查看和导入该课表，到期后课表自动删除。服务器代码在此公开，供任何人核对；线上使用的拦截词表和插图除外，详见[不公开的文件](#不公开的文件)。

**In English:** This is the server behind schedule sharing in StraightA. It stores one schedule per link for 72 hours, readable by anyone who has the link, then deletes it. Uploads carry no account, device identifier, or app version. The server never logs schedule contents, link IDs, or IP addresses.

## 上传的内容

每次分享仅上传用户所选的一份课表，包括：

- **课表：** 名称、学期开始日期、总周数、作息时间。
- **课程：** 名称、上课地点、教师、星期、节次、周次、颜色、周日课程的归属，以及调课和停课记录。
- **导出时间：** 课表文件的生成时刻。

上传内容不包括其他课表、App 版本、设备名称、设备标识、Apple 账号、购买状态或学校账号。服务器拒绝含有其他字段的上传，字段清单见 `src/document.ts`。

课表上传后不可修改。服务器不提供列出或搜索分享内容的公开接口。

## 保存期限

| 数据 | 保存期限 |
|---|---|
| 课表 | 自服务器收到时起 72 小时，到期后立即无法读取，内容通常在 1 小时内删除；如存储发生故障，将在恢复后补充删除 |
| 已停用的课表 | 停用后立即无法读取，内容随即删除 |
| 举报 | 30 天。仅包含编号、原因、时间和处理结果，不含课表内容 |
| 各来源当日的分享次数 | 至每日协调世界时零点。仅保存 IP 地址的带密钥摘要；密钥每日更换并一同删除，删除后无法还原 IP 地址 |

## 举报

取得链接的任何人均可通过 App Clip 或网页举报课表。举报不会自动停用链接，由开发者查看课表内容后决定是否停用。服务器不会向分享者透露举报者的身份。

收到新举报后，服务器通过 [Bark](https://github.com/Finb/Bark) 通知开发者。通知仅包含举报数量和原因，不含编号和课表内容。

## 日志

服务器仅在出错时记录错误类别，例如 `{"error":"durable-object","op":"read"}`。日志不含课表内容、编号或 IP 地址。Cloudflare 的调用日志保持关闭。

Cloudflare 自身的安全功能会记录请求路径和 IP 地址，用于安全防护和限制异常请求，最长保留 31 天。这些记录不由本仓库的代码控制，详见 App 的隐私政策。

## 接口

| 请求 | 回应 |
|---|---|
| `POST /api/v1/shares` | `201` 返回编号和失效时间 · `400` 格式不正确 · `413` 超过 256 KB · `422` 含有不当词语 · `429` 请求过于频繁，或同一网络已达当日上限 · `503` 分享功能已关闭、全站已达当日上限或服务器暂时无法处理 |
| `GET /api/v1/shares/{编号}` | `200` 返回课表 · `404` 不存在、已失效或已停用，三种情况不作区分 · `503` 查看功能已关闭或服务器暂时无法处理 |
| `POST /api/v1/shares/{编号}/reports` | `204` 已收到 · `400` 举报原因不正确 · `404` 不存在、已失效或已停用 · `429` 请求过于频繁 · `503` 服务器暂时无法处理 |

`/api/admin/` 下的接口仅供开发者停用链接和处理举报。未提供有效凭据时，这些接口与不存在的路径一样返回 `404`。

链接预览中的视频 `/og.mp4` 由服务器代码分段返回，否则“信息”App 无法播放；它与编号无关。其余路径均为静态文件，不经过服务器代码，包括落地页、举报页、开发者使用的举报处理页、说明分享和查看功能是否开放的 `status.json`，以及供系统识别 App 和 App Clip 的 `apple-app-site-association`。落地页对所有编号返回相同的内容，不会透露某个编号是否存在。

## 限制

- 同一网络每分钟最多创建 20 个链接、提交 10 次举报。
- 同一网络每日最多创建 200 个链接，全站每日最多创建 5,000 个链接。
- IPv4 按单个地址计算，IPv6 按 /64 网段计算。

## 承诺与测试

下表列出服务器的每项承诺和对应的测试。标有编号的，指该文件中名称以此编号开头的测试；仅列出文件名的，指整个文件。代码和测试中以 `SL`、`OL` 开头的编号对应 App 的承诺，不在本仓库的范围内。

| 编号 | 承诺 | 测试 | 状态 |
|---|---|---|---|
| SS-01 | 编号由密码学随机源生成，共 10 位，不含时间、内容和顺序信息；不会覆盖已被占用的编号 | `test/id.test.ts`；`test/share.test.ts` 中的 `SS-01` | 已测试 |
| SS-02 | 满 72 小时后立即无法读取，不受清理是否已执行的影响；删除失败时自动重试，仍未删除的内容由清理脚本补充删除 | `test/share.test.ts`、`test/sweep.test.ts` 中的 `SS-02`；端到端测试 | 已测试 |
| SS-03 | 课表上传后不可修改，不提供列出或搜索的公开接口 | `test/router.test.ts` 中的 `SS-03` | 已测试 |
| SS-04 | 仅接受格式正确的课表，含有未知字段时同样拒绝；保存校验后重新生成的内容，不保存原文 | `test/document.test.ts`；`test/router.test.ts` 中的 `SS-04` | 已测试 |
| SS-05 | 拦截含有不当词语的课表，不误伤正常课程名；缺少词表时无法部署 | `test/words.test.ts`；`test/private-files.test.ts` 中的 `SS-05`；`test/router.test.ts` 中的 `SS-04、SS-05` | 已测试 |
| SS-06 | 按来源限制创建和举报的频率，超出限制的请求会被拒绝，内容不会保存 | `test/router.test.ts` 中的 `SS-06`；端到端测试 | 已测试 |
| SS-07 | 日志仅记录错误类别，不记录课表内容、编号和 IP 地址 | `test/router.test.ts`、`test/config.test.ts` 中的 `SS-07`；端到端测试 | 已测试 |
| SS-08 | 举报仅记录编号、原因和时间，30 天后删除；举报不会自动停用链接 | `test/reports.test.ts`、`test/router.test.ts` 中的 `SS-08`；端到端测试 | 已测试 |
| SS-09 | 停用后立即无法读取，内容随即删除，不提供恢复接口；停用操作需要开发者凭据 | `test/share.test.ts`、`test/router.test.ts` 中的 `SS-09`；端到端测试 | 已测试 |
| SS-10 | 分享和查看功能可分别关闭；`status.json` 与服务器读取同一份设置 | `test/router.test.ts` 中的 `SS-10`；端到端测试 | 已测试 |
| SS-11 | 落地页对所有编号返回相同的内容，不显示课表名称，不加载第三方资源，不允许搜索引擎收录 | `test/static.test.ts` 中的 `SS-11`；端到端测试 | 已测试 |
| SS-12 | 仅分享链接由 App 打开，举报页等其他页面仍在浏览器中打开 | `test/static.test.ts` 中的 `SS-12`；端到端测试 | 已测试 |
| SS-13 | 全站每日最多创建 5,000 个链接；达到上限后，已有链接仍可正常使用 | `test/quota.test.ts`、`test/router.test.ts` 中的 `SS-13` | 已测试 |
| SS-14 | 同一网络每日最多创建 200 个链接；统计仅保存带密钥的 IP 地址摘要，于每日协调世界时零点删除 | `test/quota.test.ts`、`test/router.test.ts` 中的 `SS-14` | 已测试 |
| SS-15 | 收到新举报后 15 分钟内通知开发者；通知不含编号和课表内容 | `test/notify.test.ts`、`test/reports.test.ts` 中的 `SS-15`；端到端测试 | 已测试 |
| SS-16 | 处理举报期间收到的新举报，不会一并标记为已处理 | `test/reports.test.ts`、`test/router.test.ts` 中的 `SS-16`；端到端测试 | 已测试 |
| SS-17 | 举报处理页需要登录；服务器仅保存登录凭据的摘要，并可将其全部作废 | `test/sessions.test.ts`、`test/router.test.ts` 中的 `SS-17`；端到端测试 | 已测试 |

## 不公开的文件

以下两类文件不包含在本仓库中，仓库以示例代替：

- **拦截词表：** 上传时，服务器会检查课表是否包含不当词语；如包含，则拒绝上传。词表以不误伤正常的课程名称、教室和教师姓名为前提，未被拦截的不当内容通过举报处理。为防止有人刻意规避，线上使用的词表及其收录范围不予公开，示例词表为 `src/blocked-words.example.ts`。
- **插图和 App 图标：** 落地页的插图、链接预览中的视频、二维码中央的图案和 App 图标保留所有权利。`placeholders/` 中为占位图，不影响页面功能。

## 开发

需要 Node.js 22.18 或更高版本。

```bash
npm ci
npm run placeholders   # 使用示例词表和占位图
npm test               # 单元测试，使用内存存储，几秒内完成
npm run typecheck
npm run e2e            # 在本机运行真实的 Worker、静态文件和 Durable Object
```

如缺少词表或图片，测试、本地运行和部署均会中止；如仍为示例词表或占位图，部署同样会中止，以免在未察觉的情况下用于线上。

| 文件 | 内容 |
|---|---|
| `src/document.ts` | 课表格式和校验（SS-04） |
| `src/share.ts` | 课表的保存、失效和停用（SS-01、SS-02、SS-09） |
| `src/quota.ts` | 每日上限（SS-13、SS-14） |
| `src/reports.ts` | 举报记录（SS-08、SS-15、SS-16） |
| `src/sessions.ts` | 举报处理页的登录（SS-17） |
| `src/notify.ts` | 新举报通知（SS-15） |
| `src/router.ts` | 请求路由（SS-03、SS-06、SS-10） |
| `src/video.ts` | 分段返回链接预览中的视频 |
| `src/objects.ts` | Durable Object，连接存储 |
| `scripts/sweep.mjs` | 补充删除到期后未删除的课表（SS-02） |
| `scripts/private-files.mjs` | 检查不公开的文件，补充示例词表和占位图 |
| `public/` | 落地页、举报页等静态文件（SS-11、SS-12） |

## 许可

本项目以 [MIT 许可证](LICENSE)发布，二维码生成库的来源和许可见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。本项目仅用于运行满绩课表的分享服务，不提供部署支持；你可以按照许可证自行修改和使用。
