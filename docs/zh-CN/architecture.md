# 架构

`dsh-exchange-mail` 是一个 DSH 组合包，在同一套账号列表之上提供三个入口：

1. 侧边栏面板（同源页面）。
2. `/dsh-exchange-mail/api/*` JSON 接口。
3. 终端与 Agent 使用的 CLI（`scripts/mail.mjs`）。

Exchange 账号走 EWS + NTLMv2；其他服务商走 IMAP/SMTP。三个入口共用同一份账号列表与当前账号；界面只显示当前邮箱，不做聚合。

## 模块

| 文件 | 作用 |
| --- | --- |
| `lib/index.js` | 宿主入口：路由前缀、登录态检查、Agent 提示、`DSH_EXCHANGE_MAIL_CLI`。 |
| `lib/api.js` | HTTP 层：面板资源、账号/设置/邮件接口、未读缓存、CSP。 |
| `lib/config.js` | 多账号存储：`config.json`（0600）、旧 Exchange 配置迁移、`EXCHANGE_MAIL_*` 覆盖。 |
| `lib/providers.js` | 服务商预设：Exchange（EWS）与 IMAP/SMTP 主机、端口、域名。 |
| `lib/mail.js` | 统一分发：按账号类型选择 EWS 或 IMAP/SMTP。 |
| `lib/ews.js` | EWS SOAP 调用与 NTLM 握手，并给 EWS 邮件 ID 加账号包装。 |
| `lib/imap.js` | IMAP 读取、SMTP 发送、MIME 解析、附件与绑定 UIDVALIDITY 的邮件 ID。 |
| `lib/ntlm.js` / `lib/md4.js` | NTLMv2 Type 1/2/3 与 NT 哈希用的 MD4。 |
| `lib/xml.js` | 极简、忽略命名空间前缀的 XML 解析器。 |
| `lib/errors.js` | 稳定错误码、HTTP 状态映射、协议/网络/TLS 错误归类。 |
| `lib/cli-i18n.js` | CLI 字典与语言检测。 |
| `lib/client.js` | 浏览器侧栏入口：面板 iframe、主题/语言桥接、未读角标。 |
| `public/` | 面板 HTML/CSS/运行时：账号下拉、服务商选择与初始化向导。 |

## 账号模型与迁移

`config.json` 结构为 `{configVersion: 2, activeId, accounts: [...]}`。账号类型：

- `provider: "exchange"`：`endpoint`、`username`、`domain`、`password`、`insecureTls`；
- IMAP 服务商（`gmail`、`qq`、`163`、`126`、`yeah`、`outlook`、`icloud`、`yahoo`、`custom`）：`imapHost`、`imapPort`、`imapSecure`、`smtpHost`、`smtpPort`、`smtpSecure`、`password`、`insecureTls`。

旧版单 Exchange 配置（endpoint/username/password/domain）在首次读取时会被识别，转换成单个 Exchange 账号并以版本 2 写回。`EXCHANGE_MAIL_*` 环境变量在内存里覆盖当前 Exchange 账号，不写回文件。接口只返回 `hasPassword` 与脱敏值，不返回密码。

按 id（IMAP 也可按邮箱+服务商）更新账号；新密码为空时沿用旧密码。新建或保存的账号会成为当前账号；删除当前账号后回落到第一个剩余账号。

## EWS 路径

NTLM 认证的是 TCP/TLS 连接，因此 EWS 客户端固定单 socket keep-alive（`maxSockets: 1`）、强制 HTTP/1.1，在同一 socket 上完成 Type 1 → Type 2 → Type 3 后再发送 SOAP 正文。每次逻辑调用创建并销毁 agent。EWS 邮件 ID 会包装为 `ews:<base64url({a: accountId, i: rawId})>`，使用前校验账号。

## IMAP/SMTP 路径

- `imapflow` 在 993 用隐式 TLS，其他端口强制 STARTTLS；`nodemailer` 在 465 用隐式 TLS，其他端口强制 STARTTLS。
- 文件夹优先 special-use 标记，再按常见名称（Sent/已发送、Drafts/草稿、Trash/已删除……）回退。
- 搜索与未读/附件筛选在服务端完成；附件筛选读取 BODYSTRUCTURE。
- 邮件 ID 编码 `{accountId, folder, uid, uidValidity}`；账号不匹配或 UIDVALIDITY 变化时拒绝操作。
- 完整邮件上限 50 MB，由 `mailparser` 解析 MIME；附件在内存缓存十分钟（总量 32 MB，按账号隔离）。
- SMTP 支持纯文本或 HTML 与抄送。插件不手工 APPEND「已发送」，因为 Gmail 等会自动保存，重复写入反而更糟。
- 每个账号复用一条已认证 IMAP 连接五分钟；同一账号的操作串行执行。空闲计时器会登出连接，只读操作在 socket 掉线后重试一次。配置变更、插件卸载和 CLI 退出时会调用 `closeConnections()`。
- 接口按账号缓存列表页 30 秒；之后最多五分钟内先返回旧列表并在后台刷新。已读状态会就地更新缓存；删除、发信、配置变更和 `refresh=1` 会使缓存失效或跳过缓存。缓存同时以加密磁盘条目保存五分钟。
- 接口在内存中缓存完整正文解析结果 30 分钟，总量上限 32 MB（单封 8 MB），并以加密方式在磁盘保存 30 天（每个账号最多 128 MB）。标记已读会更新缓存里的 `isRead`；删除邮件或修改配置会同时清除内存与磁盘缓存。`lib/cache.js` 在邮箱配置目录下保存 gzip + AES-256-GCM 记录，自动生成本地 `cache.key`，文件和目录权限为 0600/0700。IMAP 文件夹解析结果在复用连接上缓存五分钟，INBOX 不再请求文件夹列表。

## HTTP 边界

所有 `/dsh-exchange-mail/api/*` 请求都先经过 `ctx.connection.requestRejection`；面板 HTML 公开。接口不发 CORS 头，统一 `cache-control: no-store` 与 `x-content-type-options: nosniff`，HTML 带严格 CSP。账号切换使用 `POST /api/accounts/select`；之后的邮件接口都解析当前账号。

侧栏未读角标轮询 `/api/unread`，按账号缓存 45 秒并复用 in-flight 请求；读信、删除、保存/清除账号会使缓存失效。面板读信/删除后还会把当前未读数直接回推给宿主。新的 status 响应会记录每个账号的邮箱计数，列表缓存也记录抓取时的计数；总数变化或未读数增加会让旧列表失效。角标增加时宿主会通知常驻 iframe，切回邮件面板时再检查一次 status，只有计数真的变化才刷新列表。

`main` 槽只渲染当前激活的 key，因此把 iframe 放在 `main` 会在每次切换侧栏时销毁它。客户端只在 `main` 里放一个空的几何占位组件，把 iframe 一次性挂到始终存在的 `shell.bottom` 槽；iframe 用 `position: fixed` 覆盖测量出的中间区域，非激活时隐藏，且从不移动 DOM 节点，从而保留页面状态而不重新加载。由于它位于 overlay 层之下，宿主侧栏和弹窗仍然可以使用。

## 错误模型

`MailError` 带稳定错误码：Exchange 用 `EWS_*`，IMAP/SMTP 用 `MAIL_*`/`IMAP_ERROR`/`SMTP_ERROR`，另有 `AUTH_FAILED`、`ACCOUNT_NOT_FOUND`、`MESSAGE_NOT_FOUND`、`FOLDER_NOT_FOUND`、`NOT_CONFIGURED`、`MAIL_INVALID`。面板与 CLI 按 code 翻译，HTTP 状态码在 `lib/errors.js` 映射。

## 测试

`npm test` 使用 Node 内置测试运行器：

- NTLM 向量、SOAP 解析与 EWS 请求结构。
- IMAP 辅助：邮件 ID、BODYSTRUCTURE 附件判断、文件夹解析、错误归类。
- 服务商预设与域名推断。
- 多账号配置、旧配置迁移、环境变量覆盖、0600 权限、密码保留。
- 接口路由、账号切换、未读缓存、CSP、登录态守卫与错误响应。
- 面板字典键一致、静态文案键与「禁用原生弹窗」规则。
- 统一服务 EWS ID 包装与客户端未读角标渲染。
- CLI 的 Exchange/IMAP 初始化、账号切换与错误输出。

`npm run verify` 另外检查清单、语言包、服务商提示、依赖、详情、图标、截图与仓库卫生。
