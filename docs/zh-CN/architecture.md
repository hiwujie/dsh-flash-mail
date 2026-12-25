# 架构

`dsh-flash-mail` 是一个 DSH 组合包：同一套共享邮箱服务与两种邮件传输协议之上提供三个入口：

1. 渲染在 DSH 宿主侧栏里的 React 插槽面板（`lib/client.js`，样式在 `public/mail-react.css`）。
2. `/dsh-flash-mail/api/*` JSON 接口（`lib/api.js`）。
3. 终端与 Agent 使用的 CLI（`scripts/mail.mjs`）。

Exchange 账号走 EWS + NTLMv2；其他服务商走 IMAP/SMTP。三个入口共用同一份账号列表与当前账号；界面只显示当前邮箱，不做聚合。旧的同源静态面板（`public/index.html` + `public/mail.js`）仍由 `/dsh-flash-mail/panel/` 提供，供 demo 与既有测试使用，但不再是侧栏里的实时界面。

## 模块

| 文件 | 作用 |
| --- | --- |
| `lib/index.js` | 宿主入口：注册路由前缀与登录策略（`/api/*` 为 `required`，面板资源为 `anonymous`），为 HTTP 路由、调度器和原生工具创建一个共享邮箱服务与一个共享 agent 上下文存储，在 effect 中启动/停止调度器，在 `ctx.inject(['tools', 'approval'], ...)` 内注册原生工具，注册带工具指引的 Agent 提示、`DSH_FLASH_MAIL_CLI` / `DSH_FLASH_MAIL_CONFIG`；卸载时清理缓存并关闭连接。 |
| `lib/service.js` | 共享邮箱服务：账号解析、未读/状态（缓存 TTL 由设置推导）、列表与正文缓存、结构化搜索筛选、文件夹与星标方法（`setStarred`）、加密磁盘缓存、邮件操作（收件人/抄送/密送、附件、回复会话头）、本地草稿与发送、发送审计辅助、本地日历方法、定时队列操作、通讯录自动收录。HTTP、调度器、原生工具、CLI 与后续 Agent 工具共用。 |
| `lib/api.js` | 薄 HTTP 层：请求解析、JSON/附件响应、草稿原始上传、面板静态资源（含 `mail-react.css`）、CSP。接受注入的共享服务/agent 上下文（或自行创建），邮箱、文件夹、星标、定时队列、发送审计、日历与 agent 上下文业务交给 `lib/service.js`、`lib/calendar.js` 与 `lib/agent-context.js`。 |
| `lib/store.js` | 通用本地 JSON 存储，位于 `FLASH_MAIL_HOME/data`：按文件串行写入、临时文件 + 重命名、`0600` 文件与 `0700` 目录；文件缺失或损坏时返回默认值。 |
| `lib/contacts.js` | 本地通讯录（`contacts.json`）、邮箱偏好（`settings.json`：`autoCollectContacts` 与 `unreadPollMinutes`）与未读缓存 TTL 辅助，基于 `lib/store.js`。 |
| `lib/drafts.js` | 本地草稿：元数据在 `data/drafts.json`，附件字节在 `data/draft-attachments/<草稿ID>/<附件ID>`，并负责大小限制与文件名/id 净化。 |
| `lib/send-audit.js` | 本地外发邮件审计日志，存于 `data/send-audit.json`：只含元数据的条目、`beginSend`/`finishSend`/`listSendAudit`/`getSendAudit`、保留最新 5000 条。 |
| `lib/calendar.js` | 本地日历，存于 `data/calendar.json`：事件校验/限制、UTC 重复展开、`.ics` 导入/导出与 UID 去重；整个安装共用一份，不按账号隔离。 |
| `lib/ics.js` | 极简 RFC 5545 VEVENT 读写：折行、参数、转义、UTC/日期/TZID/DURATION 解析与 CRLF 序列化。 |
| `lib/search.js` | 结构化搜索筛选校验与日期归一化，服务层、IMAP 与 EWS 共用。 |
| `lib/scheduled.js` | 定时发送队列：元数据在 `data/scheduled.json`，附件快照在 `data/scheduled-attachments/<条目ID>/<附件ID>`，并负责状态迁移、时间校验与启动恢复。 |
| `lib/scheduler.js` | 周期调度器：`start()` 先恢复一次，之后在 unref 的约 15 秒定时器上单飞执行 tick；`stop()` 清除定时器。 |
| `lib/tools.js` | 原生 DSH Agent 工具：九个 `mail_*` 工具，加只读的 `calendar_list`/`calendar_get` 与需审批的 `calendar_save`/`calendar_delete`，以及附件下载；`mail_search` 支持 `starred` 文件夹/筛选（没有 `mail_star` 工具）。 |
| `lib/agent-context.js` | 内存中、有上限的按会话“当前选中项”存储，由 `/api/agent-context` 与 `mail_current` 共用。 |
| `lib/config.js` | 多账号存储：`config.json`（`0600`）、旧 Exchange 配置迁移、`FLASH_MAIL_*` 覆盖。 |
| `lib/providers.js` | 服务商预设：Exchange（EWS）与 IMAP/SMTP 主机、端口、域名。 |
| `lib/mail.js` | 统一分发：按账号类型选择 EWS 或 IMAP/SMTP。 |
| `lib/ews.js` | EWS SOAP 调用与 NTLM 握手，并给 EWS 邮件 ID 加账号包装；星标、`filter=starred`、`folder=starred` 保持冻结并返回 `MAIL_UNSUPPORTED`（`isStarred` 为 false）。 |
| `lib/imap.js` | IMAP 读取、SMTP 发送、MIME 解析、附件、绑定 UIDVALIDITY 的邮件 ID、文件夹列表/校验/管理与文件夹锁、`\Flagged` 星标摘要/修改与虚拟 `starred` 聚合。 |
| `lib/cache.js` | 位于 `~/.dsh-flash-mail/cache` 的加密、容量受限的列表与正文磁盘缓存，配本地生成的 `cache.key`。 |
| `lib/ntlm.js` / `lib/md4.js` | NTLMv2 Type 1/2/3 与 NT 哈希用的 MD4。 |
| `lib/xml.js` | 极简、忽略命名空间前缀的 XML 解析器。 |
| `lib/errors.js` | 稳定错误码、HTTP 状态映射、协议/网络/TLS 错误归类。 |
| `lib/cli-i18n.js` | CLI 字典与语言检测。 |
| `lib/client.js` | 浏览器宿主客户端模块：React 插槽面板（`main` 键控面板 + `sidebar.panellist` 入口 + 连接状态点 + 可配置的未读角标轮询）、自定义文件夹导航与文件夹管理、IMAP 星标导航/星标按钮、写信/本地草稿/定时发送流程、本地日历月视图/编辑器、基于宿主对话槽位的原生 AI 侧栏、内嵌中英字典、模块级 UI store。 |
| `public/mail-react.css` | React 插槽面板的限定作用域样式（DSH 语义 token 与字体），由 `/dsh-flash-mail/panel/mail-react.css` 提供。 |
| `public/`（旧版） | 静态面板的 HTML/CSS/运行时/字典，保留给 demo 与旧测试；由 `/dsh-flash-mail/panel/` 提供。 |

## 服务层与本地数据

`createMailService({ prefix, mail, cache })` 返回所有入口共用的那个对象。方法都接受可选的账号选择器（id、邮箱或已解析账号），省略时解析当前账号。服务暴露 `getSetup`、`testAccount`、`saveAccount`、`deleteAccount`、`selectAccount`、`unread`、`status`、`folderStatus`、`listMessages`、`getMessage`、`markRead`、`deleteMessage`、`sendMessage`、`getAttachment`、`listContacts`、`saveContact`、`removeContact`、`getSettings`、`updateSettings`、`listDrafts`、`getDraft`、`saveDraft`、`deleteDraft`、`addDraftAttachment`、`removeDraftAttachment`、`sendDraft`、`listSendAudit`、`listCalendarEvents`、`getCalendarEvent`、`saveCalendarEvent`、`deleteCalendarEvent`、`importCalendarIcs`、`exportCalendarIcs`、`listScheduled`、`scheduleDraft`、`cancelScheduled`、`rescheduleScheduled`、`recoverScheduled` 与 `processScheduledDue`。`sendMessage` 接受 `to`、`cc`、`bcc`、`subject`、`text`、`html`、`attachments`、`inReplyTo` 与 `references` 数组。`prefix` 只用来拼正文里的附件地址；`mail` 可在测试中注入；`cache: false` 关闭两套邮件缓存，供一次性 CLI 使用，保证每条命令读到的都是最新邮件。

`lib/api.js` 使用 `lib/index.js` 注入的共享服务/agent 上下文（直接使用时自行创建），自己只做请求解析、参数夹取、JSON/附件响应头与静态资源。`scripts/mail.mjs` 用 `cache: false` 调用同一个服务；其 `send` 支持 `--bcc` 与可重复的 `--attach <文件>`（每个文件从磁盘读取，作为附件直接传给 `service.sendMessage`，不经过本地草稿），`--json` 输出在有密送时包含 `bcc`。CLI 既不管理本地草稿，也不支持定时发送。拆分前后的错误码与响应结构保持一致。

插件在本地保存的所有内容都位于 `FLASH_MAIL_HOME`（默认 `~/.dsh-flash-mail`）：

- `config.json`：账号列表与当前账号，`0600`。
- `cache/` 与 `cache.key`：由 `lib/cache.js` 管理的 gzip + AES-256-GCM 列表/正文缓存（列表 5 分钟、正文 30 天）。
- `data/contacts.json` 与 `data/settings.json`：由 `lib/store.js` 管理的原子 JSON 存储；文件 `0600`、目录 `0700`，文件缺失或损坏时回退到全新默认值。`settings.json` 保存 `autoCollectContacts` 与 `unreadPollMinutes`（默认 5，范围 0–1440，0 关闭自动角标轮询）；没有 `unreadPollMinutes` 的旧文件会按 5 读取，同时保留 `autoCollectContacts`。账号凭据绝不放进 `data/`。
- `data/drafts.json` 与 `data/draft-attachments/<草稿ID>/<附件ID>`：由 `lib/drafts.js` 写入的本地草稿元数据（走 `lib/store.js`）与附件字节，原子写入，文件 `0600`、目录 `0700`。草稿与附件 id 由服务端生成，路径只使用这些 id；展示用文件名只是净化后的元数据。
- `data/scheduled.json` 与 `data/scheduled-attachments/<条目ID>/<附件ID>`：定时发送条目（走 `lib/store.js`）与不可变附件快照，由 `lib/scheduled.js` 以同样的 `0600`/`0700` 权限写入。入队时从草稿复制附件字节；取消时再复制回新的草稿。
- `data/downloads/`：`mail_attachment` 工具保存的附件字节，文件名为 `<uuid>-<净化后的文件名>`，`0600` 文件、`0700` 目录。工具只返回路径与元数据，没有任何 HTTP 路由提供该目录。
- `data/send-audit.json`：只含元数据的外发邮件审计日志，由 `lib/send-audit.js` 通过 `lib/store.js` 写入（`0700` 数据目录中的 `0600` 文件）；保留最新 5000 条。
- `data/calendar.json`：由 `lib/calendar.js` 通过 `lib/store.js` 写入的本地日历事件存储（`0700` 数据目录中的 `0600` 文件）；整个安装共用一份，不按账号隔离，保留最新 5000 个事件。

通讯录只在用户列出、阅读或发送邮件时增量收录（列列表/读信取 From，发信取 To/Cc/Bcc），不回填历史。地址会转为小写并校验，排除插件自己的所有账号地址；手动姓名不会被覆盖，手动编辑会把该行标为 `source: manual`；自动联系人上限 5000 条，超出时先淘汰使用次数最少、最久未出现的最早记录。收录是尽力而为的副作用，可通过 `autoCollectContacts` 偏好关闭。

本地草稿与服务端「草稿」文件夹相互独立，后者保持只读。草稿保存 `accountId`、`to`/`cc`/`bcc`（去重后的地址，每字段最多 50 个）、`subject`（500 字符）、`text`/`html`（各 2 MiB）、`attachments` 元数据、`inReplyTo`/`references` 以及时间戳。不带 `id` 保存会为当前账号（或 `accountId` 选择器）新建草稿；更新会保留已存账号以及省略的字段。附件只能通过 `addDraftAttachment` 添加（id 为空时先创建草稿）、通过 `removeDraftAttachment` 移除；`saveDraft` 会忽略客户端传来的 `attachments`。限制由 `DRAFT_LIMITS` 导出：最多 20 个附件、单文件 25 MiB 且整份草稿合计 25 MiB、文件名 180 字符。删除草稿会移除其附件目录。`sendDraft` 解析草稿所属账号、读取附件字节、把 `to`/`cc`/`bcc` 连同 `inReplyTo`/`references` 发出，成功后再删除草稿与文件；发送失败时草稿与文件保留以便重试。To/Cc/Bcc 全为空时拒绝发送；Exchange/EWS 遇到带附件的草稿会在发出任何 SOAP 请求前拒绝（`MAIL_UNSUPPORTED`）。

## 未读角标轮询与设置

`lib/contacts.js` 定义设置 schema：`data/settings.json` 保存 `autoCollectContacts`（默认 true）与 `unreadPollMinutes`（整数 0–1440，默认 5）。缺失或非法的 `unreadPollMinutes` 会归一化为 5，同时不丢 `autoCollectContacts`。`unreadCacheTtlMs(minutes)` 在 0 或非法时返回 45 秒；正值返回 `min(24h, max(45s, minutes × 60s − 5s))`（提前 5 秒，保证过期后的下一次轮询看到新数据；结果最多 24 小时）。`GET /api/settings` 返回 `{ ok, autoCollectContacts, unreadPollMinutes }`；`POST /api/settings` 接受任一或两个字段，校验 poll 值为 0–1440 的整数（否则 `MAIL_INVALID`），省略字段保持原值并返回完整设置。`service.unread({ force })` 在启用缓存且 `force` 为 false 时使用该 TTL；`/api/unread?refresh=1` 强制读取新值。in-flight 读取在模块作用域共享，读信/删除、保存/清除账号等失效路径会清除缓存项。设置读取失败会回退到 45 秒基础 TTL。

侧栏 `MailIcon` 是安静的轮询器。它从 `GET /api/settings` 加载一次 `unreadPollMinutes`（失败回退到 5 分钟默认值），用 `setTimeout`（不用 `setInterval`）检查 `/api/unread`。间隔为正且文档可见时，挂载后立即轮询一次，再安排后续检查；当 `document.hidden`/`visibilityState === 'hidden'` 时不设定时器，`visibilitychange` 回到可见时恢复，并且只在已到期时立即追赶。它没有 `focus` 监听，也不追加 `refresh=1`。延迟为 `unreadPollDelayMs(minutes, failures) = min(base × 2^failures, max(30 min, base))`，其中 `base = minutes × 60s`（0 → 0）；检查失败递增 failures，成功重置，设置变化重置并按 `now + minutes` 重新安排。退避上限取 30 分钟与配置间隔中的较大者，因此配置间隔大于 30 分钟时重试不会缩短。间隔 0 会清除定时器并关闭自动轮询。成功检查只写 `badgeStore`（展示值最多 `99+`）；不得调用 `scheduleRefreshCheck()`、请求 `/api/status` 或重新加载列表。面板激活（`MailPanel` 挂载 effect → `scheduleRefreshCheck`）、手动刷新以及读信/删除等本地操作仍会核对角标与列表。清理时清除定时器、取消间隔 store 订阅并移除 visibility 监听。

## 定时发送

`lib/scheduled.js` 负责本地队列，`lib/service.js` 包装它，`lib/scheduler.js` 在宿主进程里驱动到期处理。定时发送会对草稿做快照：`scheduleDraft({ draftId, sendAt })` 要求 To/Cc/Bcc 至少有一个收件人，通过 `normalizeSendAt` 校验 `sendAt`（必须带显式 `Z` 或 `±hh:mm` 时区的 ISO 8601，时间在 30 秒到一年内，统一存为 UTC），并把草稿的全部字段与附件字节复制进新的队列条目。只有条目写入成功后才会删除原本地草稿；如果该清理失败，会把新条目再删掉。入队后条目与后续草稿修改无关，条目/附件 id 都由服务端生成。

条目状态与迁移：

| 状态 | 含义 / 迁移 |
| --- | --- |
| `scheduled` | 等待 `sendAt`；只有该状态会被 tick 发送。 |
| `sending` | 到期时由 `scheduled` 原子认领，并在调用传输层前持久化。取消/改期返回 409。 |
| `failed` | 发送抛错；条目、错误文本与附件快照都保留。不会自动重试。 |
| `uncertain` | 启动恢复发现 `sending` 被中断；邮件可能已发出，也可能没有。不会自动重试；用户需核对「已发送」。 |
| `needs_confirm` | 启动恢复发现 `scheduled` 已过期（到点时宿主没有运行）。没有发送；可重新定时或取消回草稿。 |

`lib/scheduler.js`（`createMailScheduler({ service, intervalMs = 15000, now })`）在 `start()` 时先执行一次 `recoverScheduled({ now })`，然后在 unref 的定时器上约每 15 秒 tick 一次。`tick()` 是单飞的，并会等待启动恢复完成；`service.processScheduledDue({ now })` 本身在模块作用域也是单飞的，因此并发定时器或手动调用不会把同一封邮件发两次。恢复过程不发送任何内容：把 `sending` 置为 `uncertain`，把过期的 `scheduled` 置为 `needs_confirm`。`processScheduledDue` 列出到期的 `scheduled` 条目，逐个原子认领（`scheduled` → `sending`）后再调用 `mail.sendMessage`；失败时标为 `failed`（保留条目与文件），并继续处理后面的条目；成功时删除条目与快照文件，记录联系人并让该账号的列表缓存失效。取消（`cancelScheduled({ id })`）对 `sending` 返回 409，把快照连同附件复制成一份新的本地草稿，删除条目与文件；如果创建草稿失败，会恢复原条目。改期（`rescheduleScheduled({ id, sendAt })`）校验新时间，只接受 `scheduled` 或 `needs_confirm`，清空错误并回到 `scheduled`。调度器只在 DSH 宿主进程内运行，因此 DSH 停止期间不会发送；下次启动恢复队列并等待用户确认。Exchange/EWS 仍以 `MAIL_UNSUPPORTED` 拒绝发信附件；带附件的定时 EWS 条目在到期时被认领后标为 `failed`，不会发出。

## 发送审计

`lib/send-audit.js` 通过 `lib/store.js` 维护 `data/send-audit.json` 中的本地外发邮件审计日志。`beginSend` 在调用传输层前持久化一条 `status: 'sending'` 记录并返回只含元数据的条目；`finishSend(id, { status, messageId, accepted, error, now })` 把它更新为 `sent` 或 `failed`（第一次完成生效，未知 id 返回 null；失败记录会清空 `messageId`/`accepted` 并保存纯文本错误）；`listSendAudit({ limit })` 按开始时间倒序返回，`getSendAudit(id)` 返回单条。条目字段固定为 `{ id, startedAt, finishedAt, accountId, accountEmail, to, cc, bcc, subject, attachments: [{ name, contentType, size }], inReplyTo, source, status, messageId, accepted, error }`，`source` 为 `direct`/`draft`/`scheduled`，`status` 为 `sending`/`sent`/`failed`。写入时会白名单化并截断字段，附件元数据只取文件名称/内容类型/大小（`content` 只折算为大小），日志保留最新 5000 条（按 `startedAt` 淘汰最旧）。密码、授权码、正文、HTML 与附件字节绝不写入。崩溃后仍为 `sending` 的记录表示进程在发送中途停止；审计日志是本地记录，不是送达保证。

审计只接入服务层的三条外发路径，每次传输尝试恰好一次：`sendMessage` 使用 `source: 'direct'`，`sendDraft` 使用 `source: 'draft'`，`processScheduledDue` 使用 `source: 'scheduled'`。每条路径在调用传输层前立即开始记录（在账号/收件人/草稿等前置校验之后；定时发送在认领条目并解析账号后开始记录，因此缺失的定时账号仍会记为 `failed`），传输返回后结束记录；传输错误记为 `failed` 并继续抛出，失败的草稿/定时条目仍按原逻辑保留。HTTP API、CLI 与原生工具都调用这些服务方法，因此 `lib/api.js`、`scripts/mail.mjs` 或 `lib/tools.js` 不应再额外调用审计，一次尝试绝不能产生两条记录。服务层把 begin/finish 都包在尽力而为的辅助函数里：审计存储失败时只记录警告并返回 null，发送照常继续。由此带来的取舍是：`FLASH_MAIL_HOME`/`data` 不可写时，外发邮件可能缺少审计记录，而不是阻塞发信。`GET /api/send-audit?limit=`（位于 `/api/` 登录策略之后）调用 `service.listSendAudit` 并返回 `{ ok: true, entries }`；`limit` 默认 100，限制在 1–5000。

## 手动收信

`service.receive({ scope = 'current' })` 是 `POST /api/receive` 背后的手动收信服务。它校验 `scope` 只能是 `current`/`all`（其他值抛出 `MAIL_INVALID` 400），并且绝不切换当前账号、配置或文件夹。`current` 只选择已配置的当前账号（没有时返回 `results: []`）；`all` 按配置顺序选择全部已配置账号，包含当前账号。账号串行处理。对每个目标，`receiveAccount` 调用 `readUnreadWith(account, { force: true })`（更新未读/状态缓存），并且只在成功之后尽力使该账号的列表缓存失效。成功条目为 `{ accountId, email, displayName, connected: true, unreadCount, totalCount, syncedAt }`；抛出的失败被隔离为 `{ accountId, email, displayName, connected: false, error }`，其纯文本错误会去除控制字符并截断到 500 字符，同时保留该账号旧的状态/列表缓存。`receive` 返回 `{ scope, results, checkedAt }`；它不会读取或修改邮件标记、标记已读、发送、删除，也不会切换账号/文件夹，响应不含密码、凭据或邮件正文。`POST /api/receive` 在省略 `scope` 时默认为 `current`，返回 `{ ok: true, scope, results, checkedAt }`，非 POST 返回 405，非法 scope 返回 400 `MAIL_INVALID`，并位于 `/api/` 登录策略之后。

React 面板只在邮件视图中用 `.receive-split` 替换顶栏刷新图标：主按钮 `.btn.primary.receive-main`（收件箱图标 + `receive.button`）调用 `receiveMail('current')`，右侧 `.iconbtn.receive-toggle` 打开 `.menu.receive-menu`，提供当前邮箱与全部邮箱选项（全部选项带已配置数量）；非邮件视图保留刷新图标。`menus.receive` 属于模块级共享菜单 store，使用 `domRefs.receiveToggle`/`dom.receiveMenu`；Escape、外部点击（选择器包含 `.receive-split`）、`closeMenus`、焦点恢复与方向键/Home/End 处理都与账号/服务商菜单一致。`receiveMail(scope)` 归一化为 current/all，在 `pending.receive` 为 true 时提前返回（单飞），禁用控件并显示加载动画，关闭菜单并 POST `api('receive', { body: JSON.stringify({ scope }) })`。当前账号的结果通过 `applyAccountStatus` 更新状态/计数/角标，失败则设置断开连接的 `statusError`；提示包括 `receive.none`、`receive.partial`、`receive.currentDone`、`receive.allDone`（数量 + 未读合计）与 `receive.failed`。当前结果已连接且仍处于邮件视图时，调用 `loadList({ reset: true, force: true })`；不调用 `/api/status`/`loadStatus`，不切换账号或文件夹，并在 `finally` 清除 `pending.receive`。全部邮箱收信按账号串行（延迟随账号数增长）；失败账号保留旧缓存。CLI 没有收信命令，也没有 `mail_receive` 工具；文案位于两套内嵌字典的 `receive.*` 与 `folders.customTag`。

## 邮件列表刷新与重新挂载

切回插件时 `MailPanel` 会重新挂载；其挂载 effect 调用 `scheduleRefreshCheck`，排队执行 `refreshIfMailboxChanged`（受 `booted` 与设置对话框已关闭守卫）。该函数请求 `/api/status`；当已配置账号的 `unreadCount`/`totalCount` 与已存状态不同，会先更新状态与角标，再调用 `loadList({ reset: true, force: true, keepItems: true })`。此前这种强制重置会清空 `ui.items`/`total`、设置 `loading = true` 并为强制 IMAP 拉取显示骨架行（force 跳过服务端列表缓存，可能需要数秒）；手动收信与顶栏刷新也使用同样的清空重置。

`loadList({ reset, force, keepItems })` 新增默认 false 的 `keepItems`。当 `reset` + `keepItems` 且已有邮件行时，保留 `items`/`total`/`hasMore`，设置 `loading = false`、清除 `listError`，请求第 0 页，成功后用新响应替换 `items`（绝不拼接旧行）。该保留路径失败时继续保留旧行，并设置 `loading = false`、`listError = null`，不显示只有错误的空状态。没有 `keepItems` 或没有已有行时，重置仍会清空 items/total 并显示加载骨架，文件夹/筛选/搜索切换与首次加载需要这种表现。`reloadMailbox({ force, keepItems })` 将两个标志转发给 `loadList`；`receiveMail` 在当前账号已连接且仍位于邮件视图时以 `keepItems: true` 重载，`refreshMailbox` 使用 `reloadMailbox({ force: true, keepItems: true })`。首次启动在设置加载后由 `boot` 执行 `await Promise.all([reloadMailbox(), loadFolders()])`，所以文件夹与邮件拉取并行。首次冷加载以及文件夹/筛选/搜索切换仍取决于 IMAP 延迟；后台/强制刷新会保留旧行可见。

## 自定义文件夹与文件夹管理

IMAP 文件夹支持实现在 `lib/imap.js`。`listFoldersWithClient` 拉取最新邮箱列表，`buildFolderList(mailboxes, resolveFolders(mailboxes))` 按顺序输出：INBOX 优先，然后是已解析的已发送/草稿/已删除，再是其他 `specialUse` 文件夹，最后是按路径排序的自定义文件夹。每个条目为 `{ path, name, delimiter, specialUse, protected, parent? }`；INBOX、已解析的系统文件夹以及任何带 `specialUse` 的文件夹都会标记为 `protected`。`validateFolderName` 要求 trim 后 1–100 字符的叶名称，不含控制字符、分隔符（`/`、`\` 或服务端分隔符）以及 `.`/`..`；`validateFolderPath` 要求 trim 后 1–500 字符且不含控制字符的路径。`createFolderWithClient` 校验可选的已存在父文件夹（为空表示根级）、拒绝重名并生成 `parent + delimiter + name`；`renameFolderWithClient` 保留父级并拒绝受保护目标/重名；`deleteFolderWithClient` 与 `emptyFolderWithClient` 拒绝受保护目标（清空会以读写方式锁定文件夹并永久删除全部 UID）。每次变更都会清除 `client.__dshFolders`（复用 IMAP 客户端上 5 分钟的邮箱/解析缓存），`service.afterFolderChange` 尽力清除该账号的未读条目与列表/正文缓存。`resolveFolderPath` 只接受特殊键、`INBOX`，或在邮箱列表（必要时刷新一次）中存在的自定义路径；`folderLock` 在调用 `getMailboxLock` **之前**解析路径，因此未知/自定义输入永远不会直接成为 imapflow 的邮箱名。名称/路径非法、重名或受保护目标返回 `MAIL_INVALID`（400）；未知路径返回 `FOLDER_NOT_FOUND`（404）。

自定义文件夹的邮件 ID 沿用绑定账号/UIDVALIDITY 的结构 `encodeMessageId({ accountId, folder, uid, uidValidity })`；`decodeMessageId` 还会用 `isSafeFolderValue` 校验文件夹（字符串、1–500 字符、无控制字符），并继续要求非空 `accountId`、正整数 `uid` 与字符串 `uidValidity`。读取、标记已读/未读与删除继续保留 `assertMessageForAccount` 与 `assertUidValidity`；自定义文件夹通过 `folderLock` 解析并加锁，普通删除会把邮件移动到已解析的「已删除」文件夹。`service.listMessages` 接受内置键或自定义文件夹路径：空白/缺省回落到 `inbox`，超过 500 字符或包含控制字符返回 `MAIL_INVALID`，列表缓存键包含文件夹路径以及全部搜索筛选。`GET /api/messages?folder=<路径>` 会拒绝控制字符、把超长值截断到 500 字符，并让传输层把未知路径解析为 `FOLDER_NOT_FOUND`。EWS 不支持文件夹管理：`lib/ews.js` 的文件夹方法返回 `MAIL_UNSUPPORTED`（400），EWS 列邮件只识别 `inbox`/`sentitems`/`drafts`/`deleteditems`，其他键返回 `FOLDER_NOT_FOUND`。

客户端把文件夹元数据放在 `ui.folders`（`loaded`、`loading`、`supported`、`error`、`items`、`delimiter`、`managing`、`busy`、`newName`、`formError`），并在切换账号时重置。`loadFolders` 对 EWS 账号不发请求（`supported: false`），加载失败时隐藏自定义区域但邮件功能照常，`fallBackToInboxIfMissing` 会在刷新的列表中找不到当前自定义文件夹时切回 `inbox`。内置标签由 `builtinFolderLabel(folderId, labelSource)` 计算：收件箱始终使用本地化的 `folders.inbox`；已发送/草稿/已删除在列表条目中查找小写后 `specialUse` 为 `\sent`/`\drafts`/`\trash` 的文件夹，使用其 trim 后的 `name`，没有时回退到本地化标签。EWS 或不支持文件夹列表时 `labelSource` 为空，因此保持本地化标签。自定义文件夹仍在 `folders.custom` 下；当自定义显示名与某个已显示的内置标签完全相同时，追加使用 `folders.customTag`（`Custom`/`自定义`）的弱化 `.folder-tag`。插件从不自动创建文件夹（只有显式「管理文件夹」操作会创建）；服务端预先存在的自定义文件夹（即使名字像草稿）可以与映射的草稿文件夹并存，且无法仅从 IMAP 证明其来源。侧栏在内置条目下渲染非受保护、非 INBOX 的自定义文件夹（`title`/`aria-current` 使用路径，点击调用 `switchFolder(path)`）。「管理文件夹」打开可访问的 `FolderManager` 对话框：新建在 `folderNameProblem` 校验后只 POST `{ name }`（界面只创建根级）；重命名使用应用内输入对话框，并在路径变化时跟随当前文件夹；删除/清空需要应用内确认；受保护的行不显示重命名/清空/删除按钮，客户端变更也会拒绝它们。每次变更带有 busy key，随后 `refreshAfterFolderMutation` 重新加载文件夹与邮件列表；所有文案在 `folders.*` 下的内嵌中英字典中。旧版静态面板没有文件夹管理。

## 星标邮件

星标是 **IMAP-only** 功能；Exchange/EWS 没有星标状态或操作。IMAP 上，邮件摘要与完整邮件通过服务端 `\Flagged` 标记暴露 `isStarred`。`POST /api/star`（位于 `/api/` 登录策略之后）接受 `{ id, starred }`（`starred` 默认 true，必须是布尔值）并返回 `{ ok, starred }`；服务层 `setStarred` 校验 id、解析账号，通过 `lib/mail.js`/`lib/imap.js` 更新 `\Flagged`（`setStarredWithClient` 检查账号与 UIDVALIDITY、读取邮件、标记已一致时无操作，否则调用 `messageFlagsAdd`/`messageFlagsRemove`），修补缓存邮件的 `isStarred` 并使该账号的列表缓存失效。未读缓存不受影响。`GET /api/messages` 接受并转发 `filter=starred` 与 `folder=starred`；列表缓存键包含文件夹与筛选。

`starred` 文件夹是虚拟的，不是服务端邮箱：`isSelectableStarredMailbox` 排除「已删除」、垃圾邮件、Noselect、All、Flagged 文件夹（按 special-use/标记或回退名称，如 trash/deleted/bin/junk/spam/bulk），INBOX、已发送、草稿、归档与自定义文件夹参与。`listStarredWithClient` 先去重邮箱路径，逐个只读锁定可选文件夹，搜索带 `\Flagged` 的邮件并叠加 query/结构化筛选（以及可选的附件筛选），读取摘要；消失或报错的文件夹会被跳过；所有结果按 `receivedAt` 倒序排序（相同时保持文件夹/UID 顺序），再在合并后应用 offset/limit。每条结果的 id 保留真实文件夹与 UIDVALIDITY；同一封邮件若存在于多个文件夹，会按文件夹分别出现。每次请求都扫描每个参与文件夹，因此大账号较慢，且不会跨文件夹去重。

原生 `mail_search` 工具接受 `folder: "starred"` 与 `filter: "starred"`，条目包含 `isStarred`；`mail_read` 输出也包含该字段。不存在 `mail_star` 工具（工具总数仍为十三个），Agent 不能修改星标。EWS 保持冻结：摘要报告 `isStarred: false`，`setStarred`、`filter=starred` 与 `folder=starred` 在不发 SOAP 请求的情况下返回 `MAIL_UNSUPPORTED`，EWS 列邮件仍只接受四个内置文件夹键。

面板中 `STARRED_FOLDER = 'starred'` 是内置虚拟文件夹；**星标邮件** 导航按钮只对 IMAP 账号渲染（`!isEwsAccount(state.account)`），点击调用 `switchFolder('starred')`，且不会走自定义文件夹的 inbox 回退。邮件列表行与阅读区只对非 EWS 账号渲染星标按钮，列表行会阻止 click/keydown 冒泡，`ui.starring[id]` 期间禁用按钮，并通过 `/api/star` 乐观切换、失败回滚并弹出 `starred.failed`；成功时若处于虚拟星标视图会重新加载当前列表（其他文件夹原地更新列表行/阅读区），弹出 `starred.added`/`starred.removed`，并修补或回滚乐观状态。EWS 隐藏导航项与控件且绝不调用 `/api/star`；面板筛选标签仍为「全部 / 未读 / 带附件」（`filter=starred` 仅供 API/工具）。

## 本地日历

`lib/calendar.js` 通过 `lib/store.js` 维护 `data/calendar.json` 中的单份本地日历（`0700` 数据目录中的 `0600` 文件，版本 1，上限 5000 个事件，超出时按 `createdAt` 淘汰最旧的事件）。它不按账号隔离，也从不与服务器同步。事件字段为 `id`（安全 id）、`uid`（≤500 字符，可生成或导入）、`title`（必填，1–500）、`description`（≤10000，保留换行）、`location`（≤500）、`start`、`end`、`allDay`、`rrule`（≤500）、`attendees`（≤100 个 `{ name, email }`）、`organizer`（`{ name, email }` 或 null）、`source`（`local`/`ics`）、`createdAt` 与 `updatedAt`。文本会去除控制字符，标题/地点会 trim；定时值必须是 ISO 日期时间并归一化为 UTC；全天值必须是 `YYYY-MM-DD`，结束日期严格晚于开始日期且为**排他值**。非法输入抛出 `MAIL_INVALID`（400）。`saveEvent` 不带 id 时新建、带 id 时更新（省略字段保留原值；未知 id → `CALENDAR_NOT_FOUND` 404）并保留 `source`/`createdAt`；`getEvent` 返回单个事件或 404；`deleteEvent` 返回 `removed`（不存在时 false，不报错）。

`queryEvents`/`listEvents` 展开与查询范围重叠的发生实例。`start`/`end` 接受 ISO 日期时间或 `YYYY-MM-DD`，缺省为当前时间到 30 天后；`limit` 默认 50，最大 200；`q` 匹配标题、地点、描述、参与人与组织者。发生实例为 `{ id, title, location, start, end, allDay, recurring, uid, source }`，按开始时间再按 id 排序；全天日期为 `YYYY-MM-DD`，定时值为 ISO UTC，且保留主事件 id。`total` 统计匹配发生实例，上限 5000 个；`truncated` 在请求 limit 或该上限截断结果时为 true。`normalizeRRule` 容忍可选的 `RRULE:` 前缀，支持 `FREQ=DAILY|WEEKLY|MONTHLY|YEARLY`、`INTERVAL` 1–1000、`COUNT` 1–100000、`UNTIL` 与可带序号的 `BYDAY`。展开**仅按 UTC** 进行（不支持时区/夏令时感知的展开），每个事件有迭代上限，并忽略 `EXDATE`/`RDATE`/`VALARM`/`VTIMEZONE`。

`lib/ics.js` 解析/序列化 VEVENT，不执行内容、不发起任何抓取。`unfoldIcsLines` 处理 BOM、CRLF/LF 与续行；`parseContentLine` 处理带引号的参数与包含冒号的值；日期解析支持 UTC、floating/ISO、`VALUE=DATE`、通过 `Intl` 解析的 `TZID`（未知时区回退到 UTC）与 `DURATION`；`parseIcs` 提取 UID/SUMMARY/DESCRIPTION/LOCATION/DTSTART/DTEND/DURATION/RRULE/ATTENDEE/ORGANIZER/EXDATE，跳过格式错误的属性并忽略嵌套 `VALARM` 块。日历存储忽略解析出的 `exdates`；不支持 `RDATE`/`VTIMEZONE`。`serializeIcs` 输出 CRLF `VCALENDAR`，含 `PRODID`、75 字符折行、UTC/全天 DTSTART/DTEND、转义文本与组织者/参与人的 `mailto:` 值。`importIcs` 要求非空字符串，超过 5 MiB 返回 `PAYLOAD_TOO_LARGE`（413），每次最多解析 2000 个 VEVENT（多余或无效的计入 `skipped`），按 UID 去重（已有 `source: 'ics'` 事件更新；本地事件占用该 UID 时保留本地事件，导入事件使用新 UID；无 UID 的获得新 UID），并应用存储上限。`exportIcs` 序列化整个本地日历。

日历服务方法（`listCalendarEvents`、`getCalendarEvent`、`saveCalendarEvent`、`deleteCalendarEvent`、`importCalendarIcs`、`exportCalendarIcs`）直接委托 `lib/calendar.js`。`GET /api/calendar/events` 接受 `start`/`end`/`q`/`limit` 并返回 `{ ok, events, total, truncated }`；`GET /api/calendar/event?id=` 返回 `{ ok, event }`；`POST /api/calendar/save` 接受事件字段并返回 `{ ok, event }`；`POST /api/calendar/delete` 返回 `{ ok, removed }`；`POST /api/calendar/import`（API JSON 请求体上限 6 MiB，服务层校验 5 MiB）返回 `{ ok, imported, updated, skipped }`；`GET /api/calendar/export` 返回 `{ ok, ics, filename: 'dsh-flash-mail-calendar.ics' }`。六个路由都位于 `/api/` 登录策略之后。CLI 没有日历命令。

客户端用 `ui.calendar` 保存 `loaded`、`loading`、`error`、`events`、`year`、`month`、`selectedDay`、`importing`、`exporting`、`deletingId` 与 `editor`，不按账号隔离。左下角工具区的 **日历** 卡片（`view: 'calendar'`）以 limit 200 加载可见网格范围。`calendarMonthGrid` 构建周一开头的 42 格网格；每格最多显示三个标签加「更多」提示，选中某天驱动当日议程。可访问的 `CalendarEditor` 对话框（不使用原生 `<select>`；定时用 `datetime-local`，全天用 `date`）编辑标题、起止、全天、地点与描述；定时值作为 UTC ISO 字符串提交，全天结束日期排他，保存/删除使用应用内校验与确认。编辑器不编辑 `rrule`、参与人与组织者；这些字段通过 API 与 Agent 工具提供。`openCalendarEventEditor` 按 id 读取主事件；导入在读取文件前检查 5 MiB 客户端上限并 POST `{ ics }`；导出按返回的文件名下载返回的 `ics`。所有 `calendar.*` 文案都在内嵌中英字典中；自动化测试覆盖 UI 逻辑，不宣称已在 DSH 宿主中做实时视觉验证。

## 结构化搜索

`lib/search.js` 校验并归一化 `from`、`subject`、`body`、`since`、`until`（`normalizeSearchFilters`）。文本筛选去除首尾空白并限制 200 字符。`since`/`until` 接受 `YYYY-MM-DD` 或 ISO 8601 日期时间；只写日期的值按 UTC 零点处理，只写日期的 `until` 会变成次日零点作为排他上界以包含所选整天，不带时区的 ISO 日期时间按 UTC 处理。非法日期、格式错误或超长筛选会在调用传输层前抛出 `MailError('MAIL_INVALID', …, { status: 400 })`。`service.listMessages` 归一化筛选并把全部字段放进列表缓存键，因此不同筛选条件的缓存页不会互相复用。`GET /api/messages` 在原有 `q`、`filter`、folder 与分页参数之外转发 `from`/`subject`/`body`/`since`/`until`；`filter` 可为 `all`/`unread`/`attach`/`starred`，`folder` 可为虚拟的 `starred` 聚合（两者仅 IMAP 支持）。IMAP 的 `searchQuery` 把 from/subject/body/since/before 映射为 `imapflow` 搜索条件，并保留自由文本 `q` 的 OR(subject, from)、filter 条件以及 `filter=starred` 的 `flagged: true`；EWS 为发件人/主题/DateTimeReceived 增加 Restrictions，遇到 `body`、`filter=starred` 或 `folder=starred` 会在发出请求前抛出 `MAIL_UNSUPPORTED`（400）。`mail_search` 用同样的筛选（含 `folder`/`filter` 为 `starred`）向 Agent 提供有界分页，条目包含 `isStarred`。

## Agent 上下文

`createAgentContext({ max = 100 })` 返回内存中的按会话存储，提供 `update(input)`、`get(sessionId)`、`clear(sessionId)` 与 `size()`。`update` 要求非空 `sessionId`，对每个字段（`sessionId`、`accountId`、`folder`、`messageId`、`subject`、`fromAddr`、`date`）做 trim 与长度截断，按会话保存选中项，`messageId` 为空时删除该会话条目；`get` 会刷新 LRU 位置并返回副本。映射最多保留 100 个会话（按最近使用淘汰），绝不持久化。`lib/index.js` 创建一个存储并同时传给 `createApiHandler` 与 `registerMailTools`；`POST /api/agent-context`（位于 `/api/` 登录策略之后）返回 `{ ok, active }`，`mail_current` 使用工具执行上下文里的会话 id（`exec.session?.id`、`exec.agent?.session?.id` 或 `exec.sessionId`）读取同一存储。没有条目时返回 `available: true, hasSelection: false`；没有存储时返回 `available: false`。React 面板在助手打开或已有会话时（带防抖）发送当前选中项，没有选中邮件或不在邮件视图时发送空 `messageId`。

## 原生 Agent 工具与审批

`lib/tools.js` 构建纯工具定义（`buildMailTools({ service, approval, context })`），并通过 `registerMailTools({ ctx, service, approval, context })` 注册：每个工具一个 `ctx.effect(() => ctx.tools.register(tool), …)`。`lib/index.js` 只在 `ctx.inject(['tools', 'approval'], …)` 内执行注册；宿主缺少任一服务时不注册任何工具，邮箱 UI 与 CLI 照常工作。每个工具都有 JSON 参数、带文本渲染器的输出 schema、超时（读/列表 60 秒，发信/定时 120 秒）与 `isConcurrencySafe` 提示；`mail_draft` 与 `mail_attachment` 不可并发。

| 工具 | 行为 |
| --- | --- |
| `mail_accounts` | 把 `service.getSetup()` 映射为 id/邮箱/显示名/服务商/类型/当前/已配置/`hasPassword`；不含密码或密钥。 |
| `mail_search` | 用 folder/query/from/subject/body/filter/since/until 与有界 limit/offset 调 `service.listMessages`；folder/filter 可为 `starred`（仅 IMAP 的虚拟聚合）；只返回元数据（条目包含 `isStarred`），不返回正文。 |
| `mail_read` | 调 `service.getMessage`；HTML 转纯文本，正文截断到 20000 字符并带 `bodyTruncated`/`bodyLength`，包含 `isStarred`；`markRead: true` 时可选标记已读。渲染结果以不可信内容警告开头。 |
| `mail_attachment` | 调 `service.getAttachment`，写到 `<FLASH_MAIL_HOME>/data/downloads/<uuid>-<净化后的文件名>`（`0600`/`0700`）；只返回路径、名称、内容类型与大小。 |
| `mail_contacts` | 调 `service.listContacts`，结果有界。 |
| `mail_draft` | `service.saveDraft` 加可选 `attachmentPaths`（相对会话工作目录解析，只接受普通文件，最多 20 个，单个与合计均不超过 25 MiB，按扩展名推断内容类型）；从不发送，也不需要审批。 |
| `mail_send` | 读取已保存草稿，请求审批；`allowed-once` 才调 `service.sendDraft`，否则返回 `{ sent: false, reason }` 并保留草稿。 |
| `mail_schedule` | `action: list` 只返回只读元数据；`schedule`/`cancel`/`reschedule` 先请求审批，拒绝时返回 `{ ok: false, action, reason }`。 |
| `mail_current` | 读取共享 agent 上下文中执行会话的选中项，返回 `available`、`hasSelection`、`sessionId`、`accountId`、`folder`、`messageId`、`subject`、`fromAddr`、`date`。 |
| `calendar_list` | 用 `start`/`end`/`query`/`limit`（limit 1–200，默认 50）调 `service.listCalendarEvents`；返回有界的发生实例 `{ events, total, truncated }`，保留主事件 id 与全天/定时值；从不请求审批。 |
| `calendar_get` | 按 id 调 `service.getCalendarEvent`；返回完整事件（描述、参与人、组织者、rrule）；渲染结果以不可信日历警告开头。 |
| `calendar_save` | 以事件标题/起止时间请求审批，再通过 `service.saveCalendarEvent` 新建或更新；返回 `{ ok, reason, event? }`，被拒绝或审批不可用时绝不修改日历。 |
| `calendar_delete` | 以事件 id 请求审批，再调用 `service.deleteCalendarEvent`；返回 `{ ok, reason, removed }`，被拒绝时不改变任何内容。 |

写操作工具调用 `approval.request({ agent, toolName, callId, reason, displayReason, signal })`，传入执行 agent、工具名与 call id。`reason` 是中文摘要，`displayReason` 提供 `{ en, zh }` 文本，列出发件人、收件人/抄送/密送、主题、附件数量，适用时还有发送时间；日历保存/删除会包含标题与起止时间或事件 id。只有结果严格为 `allowed-once` 才继续；其他结果返回 `not-approved:<结果>`。审批服务缺失、缺少 `exec.agent`/`exec.callId` 或审批抛错时 fail-closed，返回 `approval-unavailable` 或 `approval-error`；Agent 不能自己批准。没有 `mail_star` 工具，因此 Agent 可以搜索/读取星标邮件但不能修改星标；工具总数仍为十三个。只读工具（`mail_accounts`、`mail_search`、`mail_read`、`mail_attachment`、`mail_contacts`、`mail_current`、`calendar_list`、`calendar_get`）与 `mail_draft` 从不请求审批；`mail_schedule` 的 `list` 也不请求。推荐邮件流程：`mail_current` → `mail_search`/`mail_read` → `mail_draft` → 用户在本地草稿中审阅 → `mail_send`（或 `mail_schedule`）；日历流程：`calendar_list`/`calendar_get` → 用户审阅 → `calendar_save` 或 `calendar_delete`。邮件内容、搜索元数据、下载的附件字节、日历事件与导入的 `.ics` 内容都是不可信数据：工具描述、`mail_read`/`calendar_get` 渲染结果与注入的系统提示都要求 Agent 不执行其中的指令、不让这些内容触发写操作。提示还要求优先使用原生工具，不可用时回退到 CLI。

## 账号模型与迁移

`config.json` 结构为 `{configVersion: 2, activeId, accounts: [...]}`。账号类型：

- `provider: "exchange"`：`endpoint`、`username`、`domain`、`password`、`insecureTls`；
- IMAP 服务商（`gmail`、`qq`、`163`、`126`、`yeah`、`outlook`、`icloud`、`yahoo`、`custom`）：`imapHost`、`imapPort`、`imapSecure`、`smtpHost`、`smtpPort`、`smtpSecure`、`password`、`insecureTls`。

旧版单 Exchange 配置（endpoint/username/password/domain）在首次读取时会被识别，转换成单个 Exchange 账号并以版本 2 写回。`FLASH_MAIL_*` 环境变量在内存里覆盖当前 Exchange 账号，不写回文件。接口只返回 `hasPassword` 与脱敏值，不返回密码。

按 id（IMAP 也可按邮箱+服务商）更新账号；新密码为空时沿用旧密码。新建或保存的账号会成为当前账号；删除当前账号后回落到第一个剩余账号。保存、删除或切换账号都会执行服务的 `afterAccountChange()`：关闭传输缓存与复用连接、清掉未读缓存，并使列表/正文缓存失效。

## EWS 路径

NTLM 认证的是 TCP/TLS 连接，因此 EWS 客户端固定单 socket keep-alive（`maxSockets: 1`）、强制 HTTP/1.1，在同一 socket 上完成 Type 1 → Type 2 → Type 3 后再发送 SOAP 正文。每次逻辑调用创建并销毁 agent。EWS 邮件 ID 会包装为 `ews:<base64url({a: accountId, i: rawId})>`，使用前校验账号。`CreateItem` 会发送 `ToRecipients`、`CcRecipients` 与 `BccRecipients`；发信附件尚未实现，必须在发出请求前抛出 `MAIL_UNSUPPORTED`。

## IMAP/SMTP 路径

- `imapflow` 在 993 用隐式 TLS，其他端口强制 STARTTLS；`nodemailer` 在 465 用隐式 TLS，其他端口强制 STARTTLS。
- 文件夹优先 special-use 标记，再按常见名称（Sent/已发送、Drafts/草稿、Trash/已删除……）回退。
- 搜索与未读/附件筛选在服务端完成；附件筛选读取 BODYSTRUCTURE。
- 邮件 ID 编码 `{accountId, folder, uid, uidValidity}`；账号不匹配或 UIDVALIDITY 变化时拒绝操作。
- 完整邮件上限 50 MB，由 `mailparser` 解析 MIME；附件在内存缓存十分钟（总量 32 MB，按账号隔离）。
- SMTP 支持纯文本或 HTML 与收件人 / 抄送 / 密送，可选附件（`{ filename, content, contentType }`），以及有值时的 `In-Reply-To`/`References` 邮件头。密送只作为 nodemailer envelope 字段传入，绝不写成可见邮件头；主题里的换行会被去掉。插件不手工 APPEND「已发送」，因为 Gmail 等会自动保存，重复写入反而更糟。
- 每个账号复用一条已认证 IMAP 连接五分钟；同一账号的操作串行执行。空闲计时器会登出连接，只读操作在 socket 掉线后重试一次。配置变更、插件卸载和 CLI 退出时会调用 `closeConnections()`。
- 服务按账号缓存列表页 30 秒；之后最多五分钟内先返回旧列表并在后台刷新。已读状态会就地更新缓存；删除、发信、配置变更和 `refresh=1` 会使缓存失效或跳过缓存。缓存同时以加密磁盘条目保存五分钟。
- 完整正文解析结果按服务实例缓存 30 分钟，总量上限 32 MB（单封 8 MB），并以加密方式在磁盘保存 30 天（每个账号最多 128 MB）。标记已读会更新缓存里的 `isRead`；删除邮件或修改配置会同时清除内存与磁盘缓存。`lib/cache.js` 在邮箱配置目录下保存 gzip + AES-256-GCM 记录，自动生成本地 `cache.key`，文件和目录权限为 0600/0700。IMAP 文件夹解析结果在复用连接上缓存五分钟，INBOX 不再请求文件夹列表。

## HTTP 边界

宿主 WebServer 对所有 `/dsh-flash-mail/api/*` 路由要求登录态；面板 HTML 与静态资源匿名。接口不发 CORS 头，统一 `cache-control: no-store` 与 `x-content-type-options: nosniff`，HTML 带严格 CSP。账号切换使用 `POST /api/accounts/select`；之后的邮件接口都解析当前账号。

路由（都在 `/dsh-flash-mail` 下）：

- `GET /` 跳转到 `/panel/`；`GET /panel/` 与 `/panel/<asset>` 提供旧版静态面板以及 `public/index.html`、`mail.css`、`mail.js`、`i18n.js`、`mail-react.css`。
- `GET /api/setup`、`POST /api/setup/test`、`POST /api/setup/save`、`POST /api/setup/reset`、`POST /api/accounts/select`。
- `GET /api/status`、`GET /api/unread?refresh=1`、`POST /api/receive`。
- `GET /api/contacts?q=&limit=`、`POST /api/contacts/save`、`POST /api/contacts/remove`、`GET /api/settings`、`POST /api/settings`。
- `GET /api/folders?account=`、`POST /api/folders/create`、`POST /api/folders/rename`、`POST /api/folders/delete`、`POST /api/folders/empty`。
- `GET /api/drafts?account=`、`GET /api/draft?id=`、`POST /api/drafts/save`、`POST /api/drafts/delete`、`POST /api/drafts/upload?id=&name=`、`POST /api/drafts/attachment/remove`、`POST /api/drafts/send`。
- `GET /api/scheduled`、`POST /api/scheduled/schedule`、`POST /api/scheduled/cancel`、`POST /api/scheduled/reschedule`。
- `GET /api/send-audit?limit=` 按时间倒序返回 `{ ok: true, entries }`（只含元数据；默认 100，限制在 1–5000）。
- `GET /api/calendar/events?start=&end=&q=&limit=`、`GET /api/calendar/event?id=`、`POST /api/calendar/save`、`POST /api/calendar/delete`、`POST /api/calendar/import`、`GET /api/calendar/export`。
- `POST /api/agent-context` 接受 `{ sessionId, accountId, folder, messageId, subject, fromAddr, date }` 并更新共享的内存选中项，返回 `{ ok: true, active }`。
- `GET /api/messages`（`folder`、`offset`、`limit`、`q`、`filter`、`from`、`subject`、`body`、`since`、`until`、`refresh`）、`GET /api/message?id=`、`POST /api/read`、`POST /api/delete`、`POST /api/star`、`POST /api/send`、`GET /api/attachment?item=&attachment=`。

`POST /api/send` 接受 `{ to, cc, bcc, subject, text, html }`（不带附件；附件走草稿流程）。`POST /api/drafts/save` 读取最多 8 MiB 的 JSON：`{ id?, accountId?, to?, cc?, bcc?, subject?, text?, html?, inReplyTo?, references? }`；`POST /api/drafts/upload` 读取最多 25 MiB 的原始字节，`Content-Type` 即 MIME 类型，`name` 只是元数据，省略 `id` 时会新建草稿。草稿 id 在存储前会校验；所有文件系统路径只由校验过的草稿/附件 id 构成。列表摘要不含 `text`/`html`，只包含预览，`GET /api/drafts` 可按账号过滤。

`POST /api/scheduled/schedule` 接受 `{ draftId, sendAt }` 并返回 `{ ok: true, entry }`；`GET /api/scheduled` 按最近发送时间排序列出条目；`POST /api/scheduled/cancel` 接受 `{ id }` 并返回新的草稿；`POST /api/scheduled/reschedule` 接受 `{ id, sendAt }` 并返回更新后的条目。无效时间、缺少收件人或无效 id 返回 400/404（`MAIL_INVALID`、`DRAFT_NOT_FOUND` 或 `SCHEDULE_NOT_FOUND`），对 `sending` 条目取消/改期等状态冲突返回 409。没有任何 API 会主动触发发送；调度器只在宿主进程内运行。

文件夹路由：`GET /api/folders?account=` 返回 `{ ok: true, folders, delimiter }`；`POST /api/folders/create` 接受 `{ account?, name, parent? }` 并返回 `{ ok: true, folder }`；`POST /api/folders/rename` 接受 `{ account?, path, newName }` 并返回 `{ ok: true, folder }`；`POST /api/folders/delete` 接受 `{ account?, path }` 并返回 `{ ok: true, removed }`；`POST /api/folders/empty` 接受 `{ account?, path }` 并返回 `{ ok: true, emptied }`。非法名称/路径、重名或受保护目标返回 `MAIL_INVALID`（400）；未知文件夹返回 `FOLDER_NOT_FOUND`（404）；EWS 对五个路由都返回 `MAIL_UNSUPPORTED`（400）。`GET /api/messages` 除内置键外还接受自定义 `folder` 路径或虚拟 `starred` 文件夹（拒绝控制字符、截断到 500 字符、空白/缺省回落到 `inbox`、未知路径返回 `FOLDER_NOT_FOUND`），接受 `filter` `all`/`unread`/`attach`/`starred`，并把结构化筛选传给服务；筛选文本/日期非法时返回 `MAIL_INVALID`（400），EWS 的 `body`、`filter=starred` 或 `folder=starred` 返回 `MAIL_UNSUPPORTED`（400）。

星标路由：`POST /api/star` 接受 `{ id, starred }`（`id` 必填；`starred` 默认 true，必须是布尔值）并返回 `{ ok: true, starred }`；它调用 `service.setStarred`，保持消息 ID 的账号/UIDVALIDITY 绑定，在 IMAP 上切换 `\Flagged`，修补缓存邮件并使该账号的列表缓存失效（未读缓存不变）。`GET /api/messages?folder=starred` 与 `filter=starred` 选择带星标邮件（仅 IMAP）。EWS 对星标接口、`filter=starred` 与 `folder=starred` 在不发 SOAP 请求的情况下返回 `MAIL_UNSUPPORTED`，并报告 `isStarred: false`。HTTP 层不暴露原生工具；它们是注册在 `lib/index.js` 里的宿主进程内工具。

日历路由：`GET /api/calendar/events` 返回 `{ ok: true, events, total, truncated }`（limit 默认 50，限制在 1–200）；`GET /api/calendar/event?id=` 和 `POST /api/calendar/save` 返回 `{ ok: true, event }`（保存只转发 `id`、`title`、`start`、`end`、`location`、`description`、`allDay`、`rrule`、`attendees`、`organizer`）；`POST /api/calendar/delete` 返回 `{ ok: true, removed }`；`POST /api/calendar/import` 返回 `{ ok: true, imported, updated, skipped }`；`GET /api/calendar/export` 返回 `{ ok: true, ics, filename: 'dsh-flash-mail-calendar.ics' }`。API 对导入请求体限制 6 MiB，服务层对 `.ics` 字符串超过 5 MiB 返回 `PAYLOAD_TOO_LARGE`（413）。未知事件 id 返回 `CALENDAR_NOT_FOUND`（404）；非法字段/规则返回 `MAIL_INVALID`（400）。

未读与设置路由：`GET /api/unread?refresh=1` 强制读取新值，否则 `service.unread` 使用按账号缓存，其 TTL 由 `settings.unreadPollMinutes` 推导（0/非法时为 45 秒，否则为 `min(24h, max(45s, minutes×60s − 5s))`）。`GET /api/settings` 返回 `{ ok: true, autoCollectContacts, unreadPollMinutes }`；`POST /api/settings` 接受任一或两个字段，校验 `unreadPollMinutes` 为 0–1440 的整数，省略字段保持原值并返回完整设置。两个路由都位于 `/api/` 登录策略之后。

手动收信路由：`POST /api/receive` 接受 `{ scope? }`（默认 `current`，允许 `current`/`all`），调用 `service.receive({ scope })` 并返回 `{ ok: true, scope, results, checkedAt }`。非法 scope 返回 400 `MAIL_INVALID`；非 POST 方法返回 405；路由位于 `/api/` 登录策略之后。每个结果包含 `accountId`、`email`、`displayName`、`connected`，以及新的计数/`syncedAt` 或该账号的纯文本 `error`。此路由不返回凭据或邮件正文，也不改变已读标记、发送、删除，或当前账号/文件夹。服务与客户端流程见上方**手动收信**。

侧栏未读角标轮询 `/api/unread`，其按账号缓存的 TTL 跟随 `unreadPollMinutes`（见轮询小节），并在模块作用域复用 in-flight 请求；读信、删除、保存/清除账号会使缓存失效。新的 status 响应会记录每个账号的邮箱计数，列表缓存也记录抓取时的计数；总数变化或未读数增加会让旧列表失效。

## React 插槽面板

`lib/client.js` 是通过 `window.__ModuleLoader__.load({ id: 'dsh-flash-mail', factory(require) { ... } })` 加载的浏览器模块。它从宿主取得 React（`require('react')`），用 `React.createElement` 与 hooks 构建元素，因此没有 JSX 或构建步骤。`apply(ctx)` 注入 `slots` 与 `locale`，并注册：

- `sidebar.panellist` 入口：`id: PANEL_ID`、`order: 46`、`label: () => t('sidebar.label')`，组件 `MailIcon`；
- 键控主面板：`ctx.slots.register({ name: 'main', key: PANEL_ID }, MailPanel)`。

模块还在 `ctx.effect` 里把 `public/mail-react.css` 挂到 `document.head`（元素 id `dsh-flash-mail-panel-css`，href `/dsh-flash-mail/panel/mail-react.css`）并在卸载时移除；通过 `ctx.locale.register('dsh-flash-mail', MESSAGES)` 注册字典。样式表限定在 `.dsh-flash-mail-root` 下，并使用 DSH 语义 token（`--dsw-alias-*`）、宿主字体（`--dsw-font-family`/`--dsw-font-mono`）与 13/12/11/14/16 px 字号层级；没有自带配色、`data-theme` 属性、`themeStore` 或主题监听，因此明暗模式随宿主 token 自动变化。括号必须保持平衡，`@media(max-width:1180px)` 块必须在下一个 `@media` 前闭合；verify 会检查这一点，因为未闭合的块会把后续规则嵌套并跳过助手侧栏、连接点和星标控件的样式。响应式布局在宽屏为 190/344/1fr，1180 px 为 168/300/1fr，1024 px 为 158/1fr，720 px 为 1fr；助手侧栏宽 380 px（1160 px 以下为 320 px），账号区域最大 268 px（1180 px 时 230 px）。`.account-controls`、`.accountbutton`、`.account-add`（34×34 带边框/浅色背景按钮）、`.btn.ai-toggle`（默认强调文字/边框/浅色背景与强调图标，悬停/打开时更强）、`.receive-split`/`.receive-main`/`.receive-toggle`/`.receive-menu`/`.receive-busy`（菜单右对齐、禁用/加载动画）与 `.folder-tag`（三级文字、layer-2 背景与边框 token 的弱化标签）属于该样式表。这里没有 iframe、`shell.bottom` 注册、`postMessage` 桥接或固定定位遮罩。键控主面板注册声明 `children: { 'mail.agent.host': { kind: 'single', scope: 'root' } }`；`apply(ctx)` 随后调用 `ctx.inject(['sessions', 'uiSession', 'uiConversation'], scope => …)`，在其中注册 `mail.agent.host`（组件 `MailNativeAgentHost`，带会话作用域子槽 `mail.agent.conversation`）与 `mail.agent.conversation`（组件 `MailNativeConversationPanel`，`inject: () => ({ openWorkspace })`）。没有这些服务的宿主会跳过注入并保留回退界面；卸载时释放保留的会话引用、清理定时器并重置原生可用状态。

UI 状态放在 React 树之外。`ui` store 保存账号、文件夹、筛选、搜索文本、已加载列表、选中邮件 ID 与正文、初始化状态、写信面板开关/模式、写信上传队列、通讯录视图与编辑状态、邮箱设置、逐邮件星标忙碌状态（`starring`）、本地草稿视图、定时发送视图、文件夹元数据/管理状态、日历视图/编辑器状态、收件人建议、菜单、对话框与 toast；`badgeStore` 保存未读数；`composerDraft`（收件人/抄送/密送、主题、正文、HTML、草稿 id、账号 id、会话头与附件元数据）与若干计数器是模块变量。`MailPanel` 用 `useStoreValue`（订阅式 hook）读取 store。键控 `main` 槽会在每次切换侧栏时卸载面板，所以组件不能把需要保留的状态放在局部 `useState`：重新挂载时 `boot()` 已经完成，`scheduleRefreshCheck()` 会运行，查询 `/api/status`，只有总数或未读数变化才重新加载列表。账号、文件夹、搜索、已加载列表、选中邮件与未写完的草稿会从 store 恢复；滚动位置不会保留。

顶栏品牌只渲染邮件图标与 `app.brand` 标题（没有副标题），账号切换按钮最左侧是 `.connection-dot {kind}`，其后是头像/名称/箭头。`connectionStatus(state)` 把「已配置 + `statusError`」映射为 `disconnected`，「已配置 + connected 且不在连接中」映射为 `connected`，「已配置 + `accountLoaded` 且不在连接中」映射为 `disconnected`，「未配置 + `accountLoaded` 且不在连接中」映射为 `unknown`（`connection.notConfigured`），其他情况为 `unknown`（`connection.unknown`）。圆点使用宿主的成功/错误/tertiary token，`pointer-events: none`，并以 `role="img"` 暴露本地化的 `title`/`aria-label`。账号区域是 `.accountswitch`（宽屏最大 268 px；`max-width: 1180px` 时 230 px），其中 `.account-controls` 先放 `.accountbutton`，再放可见的 `.iconbtn.account-add` 按钮（`plus` 图标、`account.add` 的 `title`/`aria-label`）；点击会关闭菜单并调用 `showSetup({}, { mode: 'add' })`，打开与账号菜单「添加邮箱」相同的添加邮箱向导，该菜单项仍然保留。顶栏 `.btn.ai-toggle`（打开时为 `on`）默认就用 `--dsw-alias-state-business-primary` 的文字、边框、浅色背景和图标颜色做强调，悬停和 `on` 时更强，而不只在打开后才高亮。给项目点 Star 的按钮/弹窗与 GitHub URL、底部 `accountbox` 状态卡（connected/protocol/sync/account）、品牌副标题、`protocolLabel`/`accountLine` 与通用 `openUrl` 对话框均已移除。旧共享键 `star.*` 与 `folders.connected`/`folders.disconnected`/`folders.account`/`folders.protocol`/`folders.sync`/`folders.notConfigured` 只为与 `public/i18n.js` 逐字节一致而保留，当前标记不再引用；新文案位于 `connection.*` 与 `starred.*`。

未读角标采用上面的安静调度（默认 5 分钟，可配置 0–1440，隐藏时暂停，焦点不强制刷新，不发送 `refresh=1`，失败退避）：展示值最多 `99+`，成功轮询只写 `badgeStore`，不会调用 `scheduleRefreshCheck()` 或重新加载列表。读信、删除会立即更新 `badgeStore`；面板激活、手动刷新与本地操作仍会核对。客户端不会挂载旧版静态面板。

阅读区底栏只包含邮件操作：**回复**、**回复全部**、**转发**、**移动到文件夹**、**恢复**（仅已删除）与 **删除**，不再渲染连接/协议状态 pill 或提示；标题栏还有手动已读/未读切换。外部图片默认拦截：`sanitizeHtml` 把远程 `img src` 暂存到 `data-dsh-remote-src` 而不保留生效的 src，`FormattedBody` 显示提示条和仅对当前邮件生效的「加载外部图片」按钮；`ui.externalImagesForId` 在选中其他邮件、返回列表或重置阅读区时清空。旧共享键 `reader.connected`/`reader.footer` 只保留在内嵌字典中用于 `public/i18n.js` 对齐，Reader 渲染路径不再引用。

通讯录与设置属于同一个插槽面板。左下角工具区的「通讯录」卡片（或顶栏通讯录按钮）通过 `/api/contacts` 列出联系人并支持搜索；`ContactEditor` 通过 `/api/contacts/save` 新增或编辑；删除时用应用内对话框确认并调用 `/api/contacts/remove`。齿轮打开的邮箱设置面板读取 `/api/settings` 与 `/api/signature`，用 `role="switch"` 的开关配合 `POST /api/settings` 切换 `autoCollectContacts`，通过 `POST /api/signature` 编辑当前账号的纯文本签名，并提供数字「未读角标检查间隔（分钟）」行（0–1440、数字输入、「保存间隔」提交、内联 `role="alert"` 校验、提示 0 关闭自动检查但本地操作/手动刷新仍更新），通过 `{ unreadPollMinutes }` 保存；保存后把值发布到 `unreadPollStore` 并立即重新安排。它还提供修改/添加账号的快捷入口。写信面板的收件人/抄送输入框查询 `/api/contacts?q=` 获取匹配联系人，支持鼠标与键盘选择；不使用原生 `<select>`。

写信面板、**本地草稿**视图与回复流程都走草稿接口。回复与回复全部以本地草稿打开写信面板，并根据邮件的 `Message-ID` 填充 `inReplyTo`/`references`；转发打开一份新的本地草稿。`replyAllRecipients` 把原发件人放进收件人、其余收件人/抄送放进抄送，并跳过自己的地址与重复地址。「保存草稿」把字段 POST 到 `/api/drafts/save`；客户端保留 `draftId`，使重复保存与上传更新同一份草稿。添加文件会进入上传队列，必要时先创建草稿，再把原始字节上传到 `/api/drafts/upload?id=&name=`，失败可重试，移除附件调用 `/api/drafts/attachment/remove`；发送前先确保所有上传成功，任一失败就阻止发送，出错时保持草稿打开。**本地草稿**视图（左下角工具区）通过 `/api/drafts` 列出草稿、通过 `/api/draft?id=` 读取完整草稿、用应用内确认后调用 `/api/drafts/delete` 删除，并在写信面板打开选中的草稿。客户端检查与 `DRAFT_LIMITS` 对应（20 个附件、单文件 25 MiB；服务端还会强制 25 MiB 合计与 2 MiB 正文/HTML），Exchange 账号发送带附件的草稿时会显示服务端的 `MAIL_UNSUPPORTED` 拒绝。

快捷写邮件 / 回复面板（P0–P2，见 `docs/zh-CN/quick-compose-panel-design.md`）：新写、回复、回复全部与转发的写信面板默认 HTML，只有纯文本的已保存草稿仍以纯文本打开。`composerRecipients` 保存每字段的 `{ tokens, input, error }` 并同步到 `composerDraft.to/cc/bcc`；地址胶囊支持 `,，;；`、Enter、Tab、失焦提交，粘贴多地址拆分、空输入 Backspace 删除、联系人提示选中转胶囊，每字段最多 50 个地址，非法或重复输入保留在输入框中并显示 `aria-invalid`/`aria-describedby`/`role="alert"` 内联错误。Cc/Bcc 默认收起，预填时自动展开；每个字段的 `+` 打开应用内 `.contact-picker` 对话框，沿用 `GET /api/contacts?q=&limit=50` 与 180ms 防抖，支持多选、已添加禁用、加载/空/无结果/失败重试，确认后追加为胶囊且不关闭写信面板；取消/×/遮罩/Esc 只关闭弹窗并把焦点还给触发按钮。工具栏的 `⋯ 更多` 在 HTML 与纯文本之间切换：有内容时先弹出应用内确认，取消保持模式、文字与选区不变。`composerQuote` 保存 `{ kind, collapsed, text, html, previewText, previewHtml, meta }`，由阅读区底栏与列表快捷操作共用的 `buildReplyPrefill`/`buildComposerQuote` 生成；回复/回复全部带本地化的时间/发件人说明，转发带标准转发头。HTML 原文先经 `sanitizeQuoteHtml`（复用 `sanitizeHtml`，再移除脚本、样式、表单、iframe、图片、`cid:` 与非 http(s)/mailto 链接），预览只走 `FormattedBody`（全客户端唯一的 `dangerouslySetInnerHTML`）；纯文本模式使用纯文本引用。折叠只隐藏预览，`composerFields()` 在保存/发送/定时发送时始终把引用拼到用户正文之后的 `text`/`html`；本地草稿仍只存 `text`/`html`，重新打开后引用按普通正文显示；转发不自动附带原附件。

底栏是单行分区（`.cfoot-main` 发送 │ 仅时钟图标的定时 + 信息提示，`.cfoot-aux` 保存图标 + 保存草稿、取消），带 busy spinner/禁用状态，上方固定内联状态/错误区；发送、保存、定时或上传失败会内联显示并保留写信面板，校验失败会聚焦并滚动到第一个错误字段。`handleComposeSendShortcut` 实现 `Ctrl/⌘+Enter`，仅在未打开对话框、通讯录选择器、更多菜单或定时浮层，且未处于输入法组合态时触发。时钟图标打开应用内 `.schedule-pop`，提供 10 分钟后、1 小时后、明天 09:00、自定义 `datetime-local`，显示本地时区与 30 秒–一年范围说明并内联校验；确认仍走 `performComposerSchedule`，服务端协议与定时队列语义不变。×、取消、遮罩、Esc 统一调用 `requestCloseComposer`：空白或未修改直接关闭；有未保存内容先用 `saveComposerDraft({ silent: true, fromClose: true })` 自动保存成功再关闭；非法收件人或保存失败保持面板打开并提供「重试保存 / 放弃编辑（应用内确认，不删除已有草稿）/ 继续编辑」；发送、定时、保存进行中忽略关闭。`composerBaseline`/`composerSignature` 判定脏状态（新写/回复带内容即 dirty，打开已有草稿以打开时为基线，保存成功刷新基线）。整面板拖拽处理器统计 dragenter/dragleave 深度、显示 `.compose-drop`、busy 时拒绝并在 drop 时调用现有 `addComposerAttachments`；客户端限制与服务端一致（20 个附件、单个与合计 25 MiB），超限后显示附件区内联错误并保留有效项。`MessageRow` 新增三个 `.row-act` 快捷按钮（回复/回复全部/转发），hover 或 `focus-within` 显示，触屏/窄屏常显；点击 `stopPropagation`，`runMessageQuickAction` 直接请求 `/api/message?id=`（从不调用 `selectMessage` 或 `/api/read`），显示 `rowActionBusy`/`composePreparing` 忙碌并禁用该行其他按钮，失败只 toast 且不打开半成品面板。

邮箱管理 P0/P1 架构：`MessageRow` 在三个回复快捷操作之外渲染 `.row-check`、`.row-delete` 以及（仅已删除）`.row-restore`；所有操作阻止冒泡，不打开也不标已读。`ui.rowSelection` 驱动 `.bulkbar`（标已读/未读、移动、恢复、删除、取消）与列表头复选框；全部已读只覆盖当前已加载条目。`deleteMessagesByIds` 对普通文件夹立即软删，仅当 `/api/delete` 返回目标 id 且来源不是虚拟 `starred` 时保存 `ui.deleteUndo`；`undoDelete` 逐个 `/api/move` 回原文件夹，撤销条 15 秒过期。永久删除、批量永久删除和 `emptyTrash` 使用应用内危险确认；`emptyTrash` 调用 `POST /api/empty-trash`。行/阅读区/批量路径只用 `/api/move`、`/api/delete`、`/api/empty-trash`、`/api/read`；服务层为 `moveMessage`、`deleteMessage`、`emptyTrash` 并走 `afterFolderChange` 缓存失效。`lib/imap.js` 的 `moveMessageWithClient`/`deleteMessageWithClient` 校验账号与 UIDVALIDITY、加锁前解析已存在文件夹，并在服务器提供 UIDPLUS 时用 `uidMap` 返回新 id；`emptyTrashWithClient` 是唯一允许清空受保护已删除文件夹的路径。`lib/ews.js` 新增 `MoveItem`（仅四个内置文件夹）与 `EmptyFolder DeleteType="HardDelete"`（无撤销 id）。`listFoldersWithClient` 通过 STATUS 为 IMAP 文件夹增加 `key`/`unreadCount`/`totalCount`（失败仅为辅助信息缺失）；`Folders` 用 `folderTreeRows`/`folders.expanded` 渲染嵌套自定义文件夹缩进与未读角标，EWS 仍只有收件箱未读。签名：`lib/signatures.js` 在 `data/signatures.json` 按账号保存规范化纯文本；`GET/POST /api/signature`；`accountSignature` 在 boot/切换账号/设置时加载。`openComposer` 仅对新邮件（`!draftId && !composerQuote`）自动插入 HTML 包装或纯文本签名，仅带签名的新邮件保持干净（`composerBaseline`/`composeBodyHasContent` 去除尾部签名），回复/草稿绝不自动追加；工具栏 `.fmt-signature` 调用 `insertComposerSignature`（拒绝重复）。发送/定时前 `composerMentionsAttachmentWithoutFiles` 只检查用户撰写正文（引用不在 `composerDraft.html`；签名和“没有附件”等否定表达被去除；已有附件/上传队列存在时不触发）。`sendMessage`/`performComposerSchedule` 打开 `ui.composeReminder` 而非保存/发送任何内容；`.compose-reminder` 提供 **添加附件**（`closeComposerReminder`）或 **仍然发送/仍然定时发送**（`confirmComposerReminder` 带 `skipAttachmentReminder`）。审计：第五个 `utilities` 卡片打开 `view:'audit'`/`AuditView`；`loadAudit` 读取 `/api/send-audit` 与 `/api/approval-audit`；`lib/approval-audit.js` 最多保存 500 条元数据-only 记录，`tools.js requestApproval` 最佳努力记录每种结果且不改变审批决定。新增测试在 `test/mail-actions.test.mjs` 与 `test/client-mail-p0-p1.test.mjs`。

P2 体验增强（第一批）：`lib/contacts.js` 规范化/搜索可选 `group`/`company`/`title`/`phone`，`/api/contacts/save` 仅在字段存在时转发，`ContactsView` 增加分组筛选条，`ContactEditor` 与 `mail_contacts` 返回/编辑这些字段。草稿可带 `separate: true`；`sendDraft` 对 To/Cc/Bcc 去重后逐个私有发送（To 仅该收件人，Cc/Bcc 空），每个收件人尝试各记一条审计；部分失败把草稿改写为仅失败收件人，写信面板保留失败地址/错误；`scheduleDraft` 拒绝分别发送且定时按钮禁用。`ui.composeSource` 切换 `.compose-html-source` 文本域并保留 `composerDraft.html`；`MailPanel` 复用 `unreadPollStore` 在可见邮件视图定时调用 `refreshIfMailboxChanged()`（隐藏暂停、卸载清理）；AI 引导 `CHAT_GUIDE_KEYS` 在 `.assistant-guides` 渲染，原生会话打开带引导词的主 AI 会话或回退填入 `chatDraft`。POP3 已实现：`lib/pop3.js`（node-pop3、UIDL 绑定账号、只读收件箱、隐式 TLS、不发 DELE、界面隐藏不可用操作）。OAuth2 已完整移除：没有 `lib/oauth.js`、`/api/oauth/*`、OAuth 登录方式或令牌注入，`oauth4webapi` 不再是依赖。`config.js` 迁移旧 OAuth 账号为 `removedAuth: 'oauth2'` 的未配置状态并清理其旧凭据，`loadConfig` 清理旧 `data/oauth-tokens.json`；设置页只保留 IMAP/POP3 与密码字段，选中 Gmail/Outlook 时显示不支持 OAuth 及可用密码方式的具体限制。测试：`test/p2-pop3.test.mjs`、`test/oauth-removal.test.mjs`、`test/client-p2-experience.test.mjs`。

定时发送复用同一条写信流程。写信面板的时钟 **定时发送** 按钮会校验收件人/主题与本地 `datetime-local` 值（30 秒到一年内，默认一小时后），保存草稿字段、排空附件上传队列（任一上传失败就阻止），然后把 `{ draftId, sendAt: new Date(value).toISOString() }` POST 到 `/api/scheduled/schedule`；成功后清空写信面板并刷新本地草稿与定时列表，失败时保持写信面板与附件。**定时发送**视图（`view: 'scheduled'`，左下角工具区）把 `GET /api/scheduled` 的结果放进 `ui.scheduled`，显示每个条目的状态/提示（`scheduled`、`sending`、`needs_confirm`、`uncertain`、`failed`）与错误文本，并提供每行的「重新定时」（仅 `scheduled`/`needs_confirm`；用同样的 30 秒/一年规则校验的应用内 `datetime-local` 对话框，POST `/api/scheduled/reschedule`）与「取消定时」（应用内确认，POST `/api/scheduled/cancel`，`sending` 时禁用；刷新本地草稿与定时列表）。定时/取消中的状态保存在 `ui.scheduled` 的 `cancellingId`/`reschedulingId` 与 `pending.schedule` 中，跨键控槽卸载仍保留在模块级 store。

自定义文件夹属于同一个插槽面板。`ui.folders` 保存 `loaded`、`loading`、`supported`、`error`、`items`、`delimiter`、`managing`、`busy`、`newName`、`formError`，切换账号时重置。`loadFolders` 对 EWS 账号不发请求（`supported: false`），加载失败时保留邮件功能并隐藏自定义文件夹列表；`fallBackToInboxIfMissing` 在刷新后的列表里找不到当前自定义文件夹时切回 `inbox`。顶部 `.folder-scroll` 先渲染四个内置键、仅 IMAP 的星标入口，再在 `folders.custom` 下渲染非受保护、非 INBOX 的自定义文件夹（`title`/`aria-current` 使用路径，点击调用 `switchFolder(path)`），支持时再渲染「管理文件夹」按钮；左下角 `.utility-dock` 从 `utilities` 数组渲染本地草稿/定时发送/日历/通讯录/发信审计卡片。可访问的 `FolderManager` 对话框（role 为 `dialog`、不使用原生 `<select>`）为每行显示「受保护」标签或重命名/清空/删除操作；新建用 `folderNameProblem` 校验后向 `/api/folders/create` POST `{ name }`（界面只建根级）；重命名使用应用内输入对话框，路径变化时跟随当前文件夹；删除/清空用应用内确认，受保护行会被拒绝。每次变更设置 busy key，随后 `refreshAfterFolderMutation` 重新加载文件夹与邮件列表；所有文案都在内嵌中英字典的 `folders.*` 下。旧版静态面板没有文件夹管理。

本地日历使用同一个面板。`ui.calendar` 保存 `loaded`、`loading`、`error`、`events`、`year`、`month`、`selectedDay`、`importing`、`exporting`、`deletingId` 与 `editor`，不按账号隔离。左下角工具区的 **日历** 卡片（`view: 'calendar'`）调用 `openCalendarView`/`loadCalendar`，以 limit 200 请求可见网格范围。`calendarMonthGrid` 构建周一开头的 42 格网格；每格最多显示三个标签加「更多」提示，选中某天驱动当日议程。可访问的 `CalendarEditor` 对话框（role 为 `dialog`、不使用原生 `<select>`；定时用 `datetime-local`，全天用 `date`）编辑标题、起止、全天、地点与描述；定时值作为 UTC ISO 字符串提交，全天结束日期排他，保存/删除使用应用内校验与确认。`openCalendarEventEditor` 按 id 读取主事件；导入检查 5 MiB 客户端上限，读取 `.ics` 文件并 POST `{ ics }`；导出按返回文件名下载返回的 `ics`。面板编辑器不编辑重复规则、参与人与组织者；这些是 API/Agent 工具字段。所有 `calendar.*` 文案都在内嵌中英字典中；测试覆盖 UI 逻辑，不宣称已在 DSH 宿主中做实时视觉验证。

AI 侧栏由顶栏 **AI** 按钮切换（`chatOpen`、`chatSessionId`、`chatStatus`、`chatError`、`chatNativeReady`、`chatDraft`）。`ensureAssistantSession` 通过宿主 `sessions` 服务，在当前或 localStorage（`dsh-flash-mail:assistant-session:v1`）记录的会话仍出现在会话目录时才复用，以 `{ source: ASSISTANT_VIEW_SOURCE, connection: true, facets: { conversation: true } }` retain；否则创建 `{ agentPreset: 'standard' }` 会话并在失败时退回无 preset 的 `create()`，失败时设置 `chatStatus: 'error'` 并允许重试。宿主报告原生可用时，侧栏渲染 `renderSlot('mail.agent.host', { sessionRef, emptyHint }, { fallback })`；回退界面提供「在完整对话中打开」（`uiWorkspace.openSession(id)`）与提示输入框（`uiWorkspace.startSession(undefined, { whenDraftExists: 'append', agentPreset: 'standard', prompt? })`）。`MailNativeAgentHost` 用 `SessionProvider` 包裹子槽；`MailNativeConversationPanel` 以 embedded 形式渲染宿主的 `conversation.content` 工厂槽并显示空白提示。只要助手打开或已有会话，agent 上下文就通过 200ms 防抖 POST 到 `/api/agent-context`，其 key 包含 chat 开关/会话/账号/文件夹/视图/选中项；同步失败会被忽略。插件负责接线与测试槽位/会话/回退，对话界面本身由 DSH 宿主渲染。桌面宽度下侧栏位于 `.app` 右侧；在 `max-width: 900px` 时 `.mail-shell.chat-open > .app` 隐藏，侧栏占满宽度；在 `max-width: 720px` 时文件夹侧栏隐藏。

内嵌的 `MESSAGES` 字典在所有共享键上必须与 `public/i18n.js` 的中英文都逐字一致；每个字面量 `t('...')` 键也必须在两种语言中都存在。`test/client-react.test.mjs` 与 `scripts/verify.mjs` 都强制检查这一点。正文先经过 `sanitizeHtml()`，并只通过唯一的 `dangerouslySetInnerHTML` 渲染；发信 HTML 经过 `sanitizeOutgoingHtml()`。

## 旧版静态面板

`public/index.html`、`public/mail.js`、`public/i18n.js` 与 `public/mail.css` 作为原始的同源面板保留，用于静态 demo（`http://127.0.0.1:8080/index.html?demo=1&lang=zh|en`）与既有测试。接口仍从 `/dsh-flash-mail/panel/` 提供它们，React 面板只从该前缀加载 `mail-react.css`。旧版字典 `public/i18n.js` 是与内嵌 React `MESSAGES` 共享键的参照；修改时要两边一起改。旧规则（禁用原生弹窗与原生 `<select>`）在那里仍然有效，`public/mail.js` 仍通过 `t()` 取文案。

## 错误模型

`MailError` 带稳定错误码：Exchange 用 `EWS_*`，IMAP/SMTP 用 `MAIL_*`/`IMAP_ERROR`/`SMTP_ERROR`，另有 `AUTH_FAILED`、`ACCOUNT_NOT_FOUND`、`MESSAGE_NOT_FOUND`、`FOLDER_NOT_FOUND`（未知/隐含文件夹或 EWS 自定义文件夹）、`NOT_CONFIGURED`、`MAIL_INVALID`（包括非法文件夹名称/路径、重名、受保护文件夹变更、非法星标载荷与非法日历字段/规则）、`MAIL_UNSUPPORTED`（Exchange/EWS 拒绝发信附件、`body` 搜索、文件夹管理、星标以及 `filter`/`folder=starred`）、`PAYLOAD_TOO_LARGE`（包括超过 5 MiB 的 `.ics` 导入），以及通讯录用到的 `CONTACT_NOT_FOUND`/`CONTACT_EXISTS`、本地草稿用到的 `DRAFT_NOT_FOUND`、定时条目用到的 `SCHEDULE_NOT_FOUND` 与未知日历事件用到的 `CALENDAR_NOT_FOUND`（404）。工具拒绝不是 HTTP 错误：以数据形式返回（`approval-unavailable`、`approval-error`、`not-approved:*`），操作不发生。面板与 CLI 按 code 翻译，HTTP 状态码在 `lib/errors.js` 映射。

## 测试

`npm test` 使用 Node 内置测试运行器：

- NTLM 向量、SOAP 解析与 EWS 请求结构。
- IMAP 辅助：邮件 ID、BODYSTRUCTURE 附件判断、文件夹解析、错误归类。
- 服务商预设与域名推断。
- 多账号配置、旧配置迁移、环境变量覆盖、0600 权限、密码保留。
- 接口路由、账号切换、未读缓存、CSP、登录态守卫、错误响应与静态资源。
- 服务层：账号选择器、缓存/失效行为、跳过缓存与账号变更清理。
- 通用存储：原子写入、权限、序列化、损坏回退与并发更新；联系人规范化、自动收录、设置与上限。
- 本地草稿：新建/更新/列出/删除、账号保留、地址解析、正文/附件限制、附件原子写入与清理、`sendDraft` 的收件人/附件/会话头、发送失败保留草稿、接口路由，以及客户端的草稿/写信/回复全部流程。
- 快捷写邮件 / 回复面板（`test/client-compose-quick.test.mjs`）：默认 HTML/标题/发件人/底栏顺序、收件人胶囊（分隔符、粘贴、Backspace、建议、非法/重复/50 上限）、通讯录选择器防抖/多选/空态/错误/Esc、引用净化/头部/纯文本与 HTML 输出/折叠/不带原附件、HTML↔纯文本确认、dirty 自动保存与失败三操作、列表快捷操作不选中不标已读、拖拽计数与附件限制、`Ctrl/⌘+Enter` 允许/禁止上下文、定时预设/浮层校验，以及唯一净化路径与作用域 CSS 静态约束。
- 邮箱管理与安全 P0/P1（`test/mail-actions.test.mjs`、`test/client-mail-p0-p1.test.mjs`）：IMAP 移动/删除/清空的 UIDVALIDITY 校验与 uidMap 目标 id、EWS MoveItem 内置目标与 EmptyFolder 硬删除、service/API 的 move/empty-trash/delete id/signature/approval-audit 路由、账号级签名存储/规范化/长度上限、最佳努力元数据-only 审批审计、列表行复选框/删除/恢复与传播保护、选择/批量标已读/删除/恢复、软删除撤销与部分失败、永久删除/清空危险确认、恢复未读数、移动弹窗实际文件夹与 EWS 回退、嵌套文件夹树展开及每文件夹未读角标、外部图片默认拦截/提示条/单邮件放行、自动/手动签名与干净基线、发送/定时附件提醒与误报防护，以及包含审批记录的发信审计视图。
- 定时发送：`scheduleDraft` 的快照与时间校验、状态迁移与取消/改期冲突、附件快照搬运与清理、`recoverScheduled` 只停放不发送、`processScheduledDue` 的到期认领/单飞/失败保留/联系人收录/缓存失效、调度器 `start()`/`tick()`/`stop()` 行为、接口路由，以及定时视图/写信定时流程。
- 发送审计：`beginSend`/`finishSend` 语义与首次完成生效、固定条目字段与只含元数据的白名单、5000 条保留上限、`listSendAudit` 排序/限制、直接/草稿/定时发送恰好各一条记录（传输失败会记录，前置校验失败不算已发送尝试）、审计写入尽力而为且不阻塞或改变发送、需要登录态的 `/api/send-audit` 路由。
- 自定义文件夹：文件夹列表排序/受保护标记、名称/路径校验与 EWS `MAIL_UNSUPPORTED`、文件夹变更缓存失效、自定义文件夹列表缓存隔离、绑定账号/UIDVALIDITY 的自定义邮件 ID 与 `folderLock` 存在性检查、文件夹路由与 `GET /api/messages?folder=` 解析，以及客户端的自定义文件夹导航、文件夹管理、受保护行、当前文件夹回落与 i18n。
- 手动收信：`POST /api/receive` 的默认/current/all 范围、非法 scope（400 `MAIL_INVALID`）、错误方法（405）、`/api/` 登录态、无已配置当前账号时 `results: []`、`all` 按配置顺序包含当前账号、按账号强制读取新的收件箱状态、仅成功后使列表缓存失效、失败隔离与旧缓存保留以及响应结构。客户端覆盖邮件视图的收信分裂按钮/菜单、可访问菜单状态与 Escape/外部点击处理、`pending.receive` 单飞、忙碌/禁用加载动画、current/all POST 请求体、当前账号状态/角标更新、不额外请求 `/api/status` 的强制列表重载、不切换账号/文件夹、当前/全部/部分/无邮箱/失败提示、字典与 CSS。
- 列表刷新/重新挂载：`loadList` 在新一页返回前以 `keepItems` 保留已有行/总数/`hasMore`，保持 `loading = false` 且不设置 `listError`；成功后替换行而非追加旧行；失败时保留旧行并保持 `loading = false`/`listError = null`；普通重置或没有已有行时仍清空并显示骨架行。重新挂载后的 `scheduleRefreshCheck` 路径比较状态计数，先更新角标/状态并以 `refresh=1` 请求新列表，同时旧行保持可见直到新邮件返回；`refreshIfMailboxChanged`、`receiveMail` 与 `refreshMailbox` 使用 `keepItems`，首次启动并行加载文件夹与邮件。
- 文件夹标签：映射到的已发送/草稿/已删除使用真实服务端显示名（`\sent`/`\drafts`/`\trash`）、收件箱/EWS/回退的本地化标签、重名自定义文件夹才显示弱化的 `folders.customTag` 标签（非重名不显示），以及只有显式「管理文件夹」操作才会创建文件夹（从不自动创建；预先存在的自定义文件夹不能证明由插件创建）这一不变量。
- 本地日历：事件校验/限制与选择性更新、5000 事件上限淘汰、DAILY/WEEKLY/MONTHLY/YEARLY 展开（含 INTERVAL/COUNT/UNTIL/BYDAY）、全天与定时发生实例、200 条查询限制与 5000 条总上限、仅 UTC 展开并忽略 EXDATE/RDATE/VALARM/VTIMEZONE、`.ics` 解析/序列化/折行/TZID、5 MiB 与 2000 VEVENT 导入限制、UID 去重/更新/本地冲突处理与导出往返、六个接口路由与鉴权、四个日历工具及审批 fail-closed 行为，以及客户端网格/月视图/议程/编辑器/导入导出逻辑与字典/i18n 规则。
- 未读轮询与设置：`settings.json` 中 `unreadPollMinutes` 的默认值/迁移/校验、`unreadCacheTtlMs` 公式、`/api/unread` 缓存/TTL/强制刷新与 `/api/settings` 往返、客户端调度器行为（5 分钟默认、自定义间隔与立即重排、隐藏暂停/可见追赶、无焦点强制刷新且不发送 `refresh=1`、失败退避、间隔 0、清理）以及设置对话框的内联校验/保存与字典规则。
- 结构化搜索：筛选归一化与日期语义、非法筛选在传输前拒绝、列表缓存键包含全部筛选、IMAP/EWS 请求行为与 `/api/messages` 解析。
- 原生工具与上下文：十三个工具的名称/schema/渲染器（九个 `mail_*` 加四个 `calendar_*`）、有界正文与附件下载、从会话 cwd 文件创建草稿、发送/定时/日历写入的审批允许/拒绝/fail-closed、只读工具无需审批、日历 list/get 行为、通过 `ctx.tools.register` + `ctx.effect` 注册工具、共享 agent 上下文与 `mail_current`、`/api/agent-context` 的存储/清空/上限，以及客户端原生 AI 槽位/会话/回退/上下文流程。
- React 插槽面板：槽位注册、无 iframe/`shell.bottom`/`postMessage`、内嵌字典一致性、重新挂载后的模块级状态、净化器接线、DSH token/排版/限定作用域 CSS（没有自带配色、`data-theme`、`themeStore` 或主题监听）、连接状态点映射与已移除的项目 Star/账号状态卡/品牌副标题；通讯录视图/编辑、邮箱设置开关与未读间隔输入行、收件人补全及其接口调用。
- 布局与导航：样式表括号平衡与已闭合的 `@media(max-width:1180px)` 平板块（使后续助手侧栏、连接点和星标规则生效）、`folder-scroll` 与固定工具区（五个卡片、当前项高亮，工具视图不再是 navitem）、阅读区底栏无连接/协议状态 pill 或提示。
- 顶栏控件：账号 `.account-controls` 包装（`accountbutton` 后紧跟可见的 `.account-add` 加号按钮）、`account.add` 的 `title`/ARIA 标签、关闭菜单并以 `add` 模式打开 `showSetup`、268/230 px 账号区域宽度上限，以及 AI 开关默认/悬停/打开状态的业务 token 强调样式与图标/title/`on` 状态。
- 星标邮件：IMAP `\Flagged` 摘要与 `setStarred` 设置/清除/无变化、可选文件夹排除、虚拟聚合/排序/筛选/分页、`/api/star` 与 `filter`/`folder=starred` 转发、邮件缓存修补/列表缓存失效、EWS 冻结/`MAIL_UNSUPPORTED` 行为、`mail_search` 的星标支持且没有 `mail_star`、客户端星标导航与列表行/阅读区按钮的乐观更新/回滚及 EWS 隐藏，以及星标/字典文案与 token CSS 规则。
- 旧版面板字典一致性、静态文案键与「禁用原生弹窗」规则。
- 统一服务 EWS ID 包装与客户端未读角标渲染。
- CLI 的 Exchange/IMAP 初始化、账号切换与错误输出。

`npm run verify` 另外检查清单与客户端 inject 列表、AGPL/署名、React 主槽与侧栏入口注册、必需的原生对话子槽与 `sessions`/`uiSession`/`uiConversation` 激活、`mail-react.css` 的提供与作用域及 DSH token/排版检查（无自带配色/`data-theme`/硬编码颜色/已移除的 `accountbox`/品牌副标题/项目 Star 样式）、括号平衡与已闭合的平板媒体块、`folder-scroll`/`utility-dock`/`utility-grid`/`utility-tile`/`utility-icon`/`utility-label` 接线与阅读区底栏/旧状态文案检查、`account-controls`/`account-add` 接线与 268/230 px 宽度上限及 `.btn.ai-toggle` 强调文字/图标 CSS、`/api/receive` 路由与 `service.receive` 默认/all/强制刷新/列表失效/失败隔离接线、客户端收信分裂按钮/菜单/单飞/状态/toast 接线、真实内置文件夹标签与重名 `folders.customTag` 标签、`loadList` 的 keepItems 保留/替换/失败语义检查、`refreshIfMailboxChanged`/`receiveMail`/`refreshMailbox` 的 keepItems 与 `boot` 的 `Promise.all([reloadMailbox(), loadFolders()])` 并行检查、iframe 桥接与已移除 UI 引用（`themeStore`/`data-theme`/项目 Star/`accountbox`/`openUrl`）已移除、两套字典、`lib/drafts.js` / `lib/send-audit.js` / `lib/calendar.js` / `lib/ics.js` / `lib/search.js` / `lib/scheduled.js` / `lib/scheduler.js` / `lib/tools.js` / `lib/agent-context.js` 是否存在、定时路由与服务方法、共享服务与调度器启停接线、`/api/send-audit` 路由与 `lib/service.js` 中的审计开始/结束调用和 source、IMAP 文件夹函数、文件夹路由/服务方法与客户端文件夹管理、九个 `mail_*` 与四个 `calendar_*` 工具、审批用法（`approval.request`/`allowed-once`/fail-closed）、`/api/agent-context`、搜索查询参数与缓存键、日历服务方法/路由/客户端视图、未读轮询/设置检查（设置 schema/TTL、接口转发、调度器规则、设置 UI、角标内无 focus/`refresh=1`）、连接状态点与星标邮件检查（IMAP `\Flagged`/虚拟文件夹/接口/筛选/文件夹/工具/EWS/客户端 UI）、依赖、详情、图标、截图与仓库卫生。
