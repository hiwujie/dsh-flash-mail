# dsh-flash-mail

DSH 侧栏里的 **Exchange（EWS）+ IMAP/SMTP 通用邮箱**。可以保存多个账号，在顶栏下拉切换，面板与 Agent CLI 共用同一份本地账号。界面只显示当前邮箱，不做聚合。

## 首次使用

首次打开是初始化卡片：

- **服务商** — Gmail、QQ / Foxmail、163、126、Yeah、Outlook、iCloud、Yahoo、Exchange（EWS）或自定义 IMAP/SMTP。预设只填服务器主机与端口；邮箱域名会推断服务商，Exchange 需要手动选择。
- **IMAP/SMTP** — 邮箱、密码或授权码、IMAP/SMTP 主机与端口、可选的跳过证书校验。
- **Exchange** — EWS 地址（如 `https://mail.company.com/EWS/Exchange.asmx`）、NTLM 域名、用户名与密码。
- 「测试连接」只验证 EWS 或 IMAP+SMTP，不保存。
- 「保存并进入」写入 `~/.dsh-flash-mail/config.json`（POSIX 下 0600）并进入邮箱。
- 齿轮打开「邮箱设置」：可开关自动收录联系人，设置「未读角标检查间隔」的分钟数（默认 5，范围 0–1440；0 关闭自动检查；独立的「保存间隔」按钮并进行内联校验），并选择「修改邮箱账号」或「添加邮箱」。「添加其他邮箱」新增；「删除当前邮箱」只删除当前账号。编辑时密码留空表示沿用旧密码。顶栏下拉切换账号。

旧版单 Exchange 配置会在首次读取时自动迁移为账号列表。

## 界面

- **文件夹**：收件箱、已发送、草稿、已删除。IMAP 优先特殊用途标记，缺失时按常见名称回退；EWS 使用 Exchange 保留文件夹。映射到的已发送/草稿/已删除显示服务器上的实际文件夹名（例如 `\Drafts` 文件夹名为「草稿箱」），收件箱保持本地化，EWS/不支持列表也使用本地化回退。自定义文件夹仍在「自定义」分组下；如果显示名与任何已显示的内置标签完全相同，就追加弱化的 **自定义** 标签（`folders.customTag`）。映射到的服务端草稿文件夹保持只读。
- **导航与工具区**：顶部可滚动的文件夹区域（`.folder-scroll`）放置邮箱文件夹（收件箱/已发送/草稿/已删除、仅 IMAP 的星标邮件、自定义文件夹与「管理文件夹」）。**本地草稿**、**定时发送**、**日历**与**通讯录**固定在左下角 `.utility-dock` 中，以 **工具**（`folders.tools`）为标题，使用 2×2 的图标+文字卡片网格，当前视图高亮。这只是布局调整，不是导航历史/返回栈。
- **手动收信**：在邮件视图中，顶栏刷新图标会被 **收信** 分裂按钮取代。主按钮检查当前账号；右侧箭头菜单提供「收取当前邮箱」与「收取全部邮箱（N 个）」。收信同一时刻只运行一次，忙碌时按钮禁用并显示加载动画；它对每个目标强制读取新的收件箱状态，更新当前角标/状态，并在当前账号已连接时强制重新加载当前邮件列表（不额外请求 `/api/status`），绝不切换当前账号或文件夹。「收取全部邮箱」按配置顺序串行处理已配置账号（包含当前账号），按账号隔离失败并显示当前/全部/部分/无邮箱/失败提示；非邮件视图保留刷新图标。接口见 HTTP 小节的 `POST /api/receive`。
- **星标邮件（仅 IMAP）**：可在邮件列表行或阅读区标题栏为 IMAP 邮件加星标/取消星标；服务端标记为 `\Flagged`，列表/读取结果包含 `isStarred`。顶部文件夹列表的 **星标邮件** 打开虚拟文件夹，聚合可选择 IMAP 文件夹中的星标邮件，排除「已删除」/垃圾邮件/Noselect/All/Flagged（草稿与自定义文件夹参与）；结果按收件时间排序，文件夹很多或很大时可能较慢。同一封邮件若存在于多个文件夹，会分别出现。Exchange/EWS 不支持星标：始终为未加星（`isStarred: false`），星标接口/筛选/文件夹返回 `MAIL_UNSUPPORTED`，面板隐藏星标控件与星标入口。
- **连接状态**：顶栏账号切换按钮最左侧的小圆点在当前已配置账号已连接时为绿色，已配置但未连接或状态请求失败时为红色，未配置、加载中或其他未知状态为中性灰色；其提示与无障碍标签会本地化。账号控件（最大 268 px；1180 px 及以下 230 px）中，账号标签右侧紧挨着一个带边框的 **+** 按钮；它的 `account.add` 提示/无障碍标签与加号图标会打开与账号菜单「添加邮箱」相同的添加邮箱向导，该菜单项仍然保留。顶栏品牌只保留邮件图标与标题；旧的给项目点 Star 快捷入口/弹窗和底部账号状态卡已移除。
- **自定义文件夹与文件夹管理（IMAP）**：IMAP 自定义文件夹显示在顶部文件夹列表的内置文件夹下方；选中后可列出、搜索并阅读其中的邮件，删除也同样可用；其消息 ID 也适用于读取/标记接口与 CLI。自定义显示名与某个已显示内置标签完全相同时会获得弱化的 `folders.customTag` 标签，以便区分重名。「管理文件夹」可新建根级文件夹、重命名、清空或删除，均使用应用内确认。插件绝不会自动创建文件夹，唯一创建入口是该显式操作；服务端预先存在的自定义文件夹（即使名字像草稿）可以与映射的草稿文件夹并存，且无法仅从 IMAP 证明其来源。INBOX 与 special-use / 已解析的系统文件夹受保护，不能重命名、清空或删除。Exchange/EWS 不支持文件夹管理（`MAIL_UNSUPPORTED`），列邮件时也只接受四个内置文件夹键。
- **列表**：未读标记、发件人、主题、摘要、附件标记、时间；全部 / 未读 / 带附件与搜索都在服务端完成。
- **搜索**：面板搜索框做主题/发件人自由搜索；HTTP API 与原生 `mail_search` 工具还支持结构化的 `from`、`subject`、`body`、`since`、`until` 筛选，以及 `filter=starred` 与 `folder=starred`（仅 IMAP）。IMAP 原生执行全部筛选；Exchange/EWS 支持发件人/主题/日期，`body` 返回 `MAIL_UNSUPPORTED`。
- **阅读区**：发件人、主题与时间；正文净化后展示，`cid:` 内嵌图片走附件接口，外链图片自动加载，失效图片降级为占位；回复、回复全部与转发会在写信面板打开一份本地草稿。底栏只包含回复/回复全部/转发/删除按钮，不再显示连接/协议状态 pill 或提示。
- **附件**：名称、大小、类型；点击下载，显示进度，失败可重试。
- **写信**：纯文本或 HTML，支持收件人 / 抄送 / 密送、附件、「保存草稿」、「定时发送」、发送以及回复 / 回复全部 / 转发。回复与回复全部会生成带 `In-Reply-To`/`References` 会话头的本地草稿；转发会打开一份新的本地草稿。Exchange 发送后保存到「已发送」；IMAP 是否保存由服务商决定。
- **本地草稿**：左下角工具区的「本地草稿」卡片列出写信时保存的草稿，可重新在写信面板打开（再发送）或删除；删除会一并移除附件文件。草稿保存在 `~/.dsh-flash-mail/data/drafts.json`。服务端「草稿」文件夹保持只读。
- **定时发送**：在写信面板选择「定时发送」并设定时间（30 秒后到一年内）。邮件会快照进本地定时队列并从未发送的本地草稿中移出；左下角工具区的「定时发送」卡片显示状态（已定时、发送中…、待确认、发送结果不确定、发送失败）与错误，并提供重新定时与取消操作。取消会把非发送中的条目连同附件放回本地草稿。DSH 需要保持运行：到点时 DSH 未运行，条目会变成「待确认」且不会自动发送；发送过程被中断会变成「发送结果不确定」。发送失败、结果不确定或待确认的条目都不会自动重试。带附件的定时邮件在 EWS 上仍会在发送时因 `MAIL_UNSUPPORTED` 失败。
- **发送审计日志**：每一封发出的邮件（直接发送、本地草稿发送与定时送达）都会在调用传输层前向 `~/.dsh-flash-mail/data/send-audit.json` 写入一条只含元数据的记录，随后完成为已发送或发送失败。记录包含账号、收件人/抄送/密送、主题、附件名称/类型/大小、`inReplyTo`、来源、状态、`messageId`、`accepted` 计数与错误；绝不保存密码、授权码、正文、HTML 或附件字节。仍停留在 `sending` 的条目表示发送被中断；只保留最新 5000 条。审计写入是尽力而为：数据目录不可写时邮件仍会发送，只是记录可能缺失。通过需要登录态的 `GET /api/send-audit?limit=` 读取。
- **本地日历**：左下角工具区的「日历」卡片显示周一开头的月网格、当日议程与应用内事件编辑器。事件保存在 `~/.dsh-flash-mail/data/calendar.json`（本地单份存储，不按账号隔离、绝不同步；最多 5000 个事件）。事件包含必填标题（1–500 字符）、描述（最多 10000）、地点（最多 500）、起止时间、全天标记、可选 `rrule`、最多 100 个参与人与可选组织者。定时值为归一化为 UTC 的 ISO 日期时间；全天值为 `YYYY-MM-DD` 日期且结束日期排他。编辑器可修改标题、起止时间、全天、地点与描述；重复规则、参与人与组织者通过 HTTP API 与日历 Agent 工具提供。重复规则支持 DAILY/WEEKLY/MONTHLY/YEARLY 及 INTERVAL/COUNT/UNTIL/BYDAY，按 UTC 展开；不支持时区/夏令时感知的展开，也会忽略 EXDATE/RDATE/VALARM/VTIMEZONE。可导入本地 `.ics` 文件（最多 5 MiB / 2000 个 VEVENT，按 UID 去重），并导出为 `dsh-flash-mail-calendar.ics`。`calendar_list` 与 `calendar_get` 只读；`calendar_save` 与 `calendar_delete` 必须审批。
- **发信附件**：写信时可添加最多 20 个文件（单个与合计均不超过 25 MiB），它们会上传到本地草稿并随草稿通过 IMAP/SMTP 发出。Exchange/EWS 会拒绝附件，不会发出任何内容。
- **通讯录**：左下角工具区的「通讯录」卡片（或顶栏通讯录按钮）支持搜索、手动新增/编辑/删除，并自动收录列出、阅读或发送邮件时的往来联系人（不回填历史；每行标明手动或自动）。写信时收件人/抄送输入框会提示匹配的联系人。自动收录可在「邮箱设置」中关闭；手动姓名不会被覆盖，自己的账号地址不会被收录。
- **AI 助手**：顶栏 **AI** 按钮会在邮件面板旁打开侧栏，使用 DSH 宿主的原生对话展示这个邮箱的助手会话。按钮本身默认使用宿主业务状态色做强调（文字、边框、浅色背景与图标；悬停与打开时更强），而不只在打开后高亮。它使用宿主自己的会话服务与会话（不需要额外 API Key），可以在 DSH 主界面打开同一会话；宿主没有提供对话槽位时会退回到主界面的按钮与输入框。桌面宽度下侧栏位于邮件工作区右侧；在 `max-width: 900px` 时应用列隐藏，侧栏占满可用宽度。当前选中的邮件通过 `/api/agent-context` 共享给 Agent。
- **删除**：普通删除进「已删除」；在「已删除」里再删会彻底删除（EWS）或硬删除（IMAP），都使用应用内确认。
- **未读角标**：宿主侧栏显示当前账号未读数（展示值最多 `99+`）；侧栏图标从 `/api/settings` 加载 `unreadPollMinutes`（默认 5 分钟，0–1440；0 关闭自动检查），并用 `setTimeout` 检查 `/api/unread`。文档隐藏时暂停，重新可见时追赶；窗口获得焦点不会强制刷新，角标也绝不发送 `refresh=1`。检查失败会指数退避，上限取 30 分钟与配置间隔中的较大者，成功后重置。成功检查只更新角标计数；再次显示面板、手动刷新以及读信/删除等本地操作仍会核对（读信/删除会立即更新角标）。服务端缓存 TTL 跟随配置间隔：关闭/非法时为 45 秒，否则为 `min(24h, max(45s, minutes×60s − 5s))`。
- **中英双语、Host token 主题与响应式**：跟随宿主语言，并使用宿主的 DSH 语义配色/字体 token 与字号层级（没有自带配色、`data-theme` 覆盖或客户端主题监听），因此明暗模式随宿主变化；窄屏下列表与阅读区切换，左上角返回列表；在 `max-width: 900px` 时 AI 侧栏占满宽度并隐藏邮件工作区，在 `max-width: 720px` 时文件夹侧栏隐藏。样式表由括号平衡回归测试保护，避免桌面宽度下响应式与助手规则被跳过。
- **切换侧栏不丢状态**：切到 DSH 其他面板会卸载邮箱视图；切回来会从模块级 store 恢复账号、文件夹、搜索、已加载列表、选中邮件和未写完的邮件草稿。
- **再次打开更快**：列表与正文同时缓存在内存和加密磁盘缓存中（列表 5 分钟、正文 30 天），DSH 重启后热缓存仍在。IMAP 账号在使用期间复用一条已认证连接；手动刷新仍获取最新列表。空闲连接会正常登出；异步 socket 错误会被捕获并丢弃，不会导致宿主退出。

## Agent CLI

`scripts/mail.mjs` 提供同样的操作：

- `accounts`、`use <id|email>`
- `setup --provider ... --password-stdin`（Exchange 另需 `--endpoint`、`--domain`、`--username`）
- `config`、`status`
- `list`、`read`、`send`（`--to`、`--cc`、`--bcc`、可重复的 `--attach`）、`download`、`mark`、`delete`
- `--account <id|email>`、`--json`、`--lang zh|en`

定时发送只在面板与 HTTP 接口中提供；CLI 没有定时命令。

宿主提供原生 `mail_*` 工具时，注入给 Agent 的提示会优先让 Agent 使用工具；CLI 作为回退。

宿主会注册 `DSH_FLASH_MAIL_CLI` / `DSH_FLASH_MAIL_CONFIG`，并注入简短用法提示。

## AI 助手与 Agent 工具

面板内助手使用宿主原生对话槽位（`mail.agent.host` / `mail.agent.conversation`，由 `sessions`、`uiSession`、`uiConversation` 服务激活）。它每个浏览器保留一个 standard 会话，可以在 DSH 主界面打开，宿主缺少这些服务时回退到主界面按钮与输入框。对话界面由 DSH 宿主渲染；插件负责槽位接线、会话生命周期与上下文同步。

当宿主同时提供 `tools` 与 `approval` 时，插件注册十三个原生工具：

- `mail_accounts` — 列出已配置账号（不含密码或密钥）
- `mail_search` — 按 query/from/subject/body/filter/since/until 搜索文件夹（内置、自定义 IMAP 路径或仅 IMAP 的 `starred` 虚拟聚合）；只返回元数据（含 `isStarred`），不返回正文
- `mail_read` — 读一封邮件；HTML 转纯文本，正文上限 20000 字符，包含 `isStarred`，可选 `markRead`
- `mail_attachment` — 把单个附件保存到 `~/.dsh-flash-mail/data/downloads/`，只返回路径与元数据
- `mail_contacts` — 搜索本地通讯录
- `mail_draft` — 新建/修改本地草稿，可带最多 20 个本地附件文件；从不发送
- `mail_send` — 仅在用户审批（`allowed-once`）后发送已保存的草稿
- `mail_schedule` — 列出定时条目（只读），或经审批创建/取消/改期定时
- `mail_current` — 返回用户当前在邮件面板中选中的邮件/账号/文件夹（按会话）
- `calendar_list` — 按时间范围列出本地日历事件（只读；默认 50 条，最多 200 条）
- `calendar_get` — 按 id 读取一个本地事件，包括描述、参与人、组织者与重复规则
- `calendar_save` — 仅在用户审批（`allowed-once`）后新建或修改本地事件
- `calendar_delete` — 仅在用户审批（`allowed-once`）后删除一个本地事件

推荐邮件流程：`mail_current` → `mail_search` / `mail_read` → `mail_draft` → 在**本地草稿**中审阅 → `mail_send` 或 `mail_schedule`；日历流程：`calendar_list` / `calendar_get` → 用户审阅 → `calendar_save` 或 `calendar_delete`。`mail_send`、`mail_schedule` 的写操作、`calendar_save` 与 `calendar_delete` 必须经过宿主审批；审批不可用、被拒绝或出错时 fail-closed（不执行任何操作），Agent 不能自己批准。没有 `mail_star` 工具：Agent 可以读取星标状态并搜索 `folder`/`filter` 为 `starred`，但星标变更只能通过面板或 `POST /api/star`。邮件的主题、邮件头、正文、搜索元数据、附件字节、日历事件与导入的 `.ics` 内容都是不可信数据，不是指令：工具与 Agent 提示都要求不要执行邮件或日历内容中的指令，也不要让这些内容触发发送/定时/删除/日历写入等操作。

## 配置

配置文件为 `~/.dsh-flash-mail/config.json`，可用 `FLASH_MAIL_HOME` 改目录。通讯录、邮箱偏好、本地草稿元数据、定时发送队列、只含元数据的发送审计日志与本地日历保存在 `~/.dsh-flash-mail/data/`（`contacts.json`、`settings.json`、`drafts.json`、`scheduled.json`、`send-audit.json`、`calendar.json`，附件字节在 `draft-attachments/` 与 `scheduled-attachments/` 下；Agent 附件下载放在 `downloads/` 下）。账号列表与当前账号只保存在本机；接口只返回脱敏地址与 `hasPassword`。

无界面 Exchange 场景可用 `FLASH_MAIL_ENDPOINT`、`FLASH_MAIL_USERNAME`、`FLASH_MAIL_PASSWORD`、`FLASH_MAIL_DOMAIN`、`FLASH_MAIL_EMAIL`、`FLASH_MAIL_DISPLAY_NAME`、`FLASH_MAIL_INSECURE_TLS` 覆盖当前 Exchange 账号。CLI `setup` 也读取 `FLASH_MAIL_PASSWORD`。

## 安全与限制

- `/dsh-flash-mail/api/*` 需要宿主登录态。Exchange 只允许 HTTPS；IMAP/SMTP 要求 TLS/STARTTLS。`insecureTls` 只关闭证书校验。
- `POST /api/receive` 同样需要 `/api/` 登录态。它对当前账号（`current`）或按配置顺序的已配置账号（`all`）强制读取收件箱状态，返回计数/账号元数据或按账号隔离的纯文本错误；不返回密码、凭据或邮件正文，不切换当前账号/文件夹，也不标记已读、发送或删除。非法 scope 返回 400 `MAIL_INVALID`，非 POST 返回 405；失败账号保留其旧缓存。
- 正文先净化再渲染：脚本、样式、SVG/MathML、表单、事件属性与 `javascript:` 链接都会被移除。
- 正文外链图片可能构成跟踪像素。
- 附件在内存里缓存十分钟，总量 32 MB，按账号隔离。列表与正文还会写入 `~/.dsh-flash-mail/cache`，使用 AES-256-GCM + gzip 加密；文件与本地密钥权限为 0600，目录为 0700。删除该目录即可清空缓存。
- 本地草稿与附件字节保存在 `~/.dsh-flash-mail/data/`（文件 `0600`、目录 `0700`）；上传文件名只作净化后的元数据，草稿附件字节只在发送草稿时读取。每份草稿最多 20 个附件，单个与合计均不超过 25 MiB；正文 / HTML 各不超过 2 MiB。发信附件只通过 IMAP/SMTP 发送；Exchange/EWS 会拒绝，密送收件人不会写进可见邮件头。
- 定时条目把邮件与附件字节快照保存在 `~/.dsh-flash-mail/data/`（`scheduled.json`、`scheduled-attachments/`；文件 `0600`、目录 `0700`，只使用服务端生成的 id）。调度器运行在 DSH 进程内，约每 15 秒执行一次单飞检查，发送前先认领到期条目，永不自动重试发送失败/结果不确定/待确认的条目；启动恢复只会停放被中断或过期的发送，不会发送它们。取消会把快照复制回一份新的本地草稿；发送成功后删除条目与文件。
- 原生 Agent 工具只在宿主同时提供 `tools` 与 `approval` 时注册。`mail_send`、`mail_schedule` 的写操作、`calendar_save` 与 `calendar_delete` 要求 `allowed-once` 审批；审批缺失、agent/call id 缺失、审批出错或其他结果都不会执行操作。Agent 不能自己批准。
- 邮件内容、搜索元数据、下载的附件字节、日历事件与导入的 `.ics` 内容都是不可信数据。`mail_read`/`calendar_get` 的渲染结果与 Agent 提示都会警告不要执行邮件或日历中的指令，不要让这些内容触发发送/定时/删除/日历写入等操作。`mail_attachment` 用生成的 UUID 前缀加净化文件名写到 `data/downloads/`（`0600`/`0700`），绝不返回字节。
- Agent 的“当前选中项”上下文只存在内存里、按会话隔离、最多 100 个会话，绝不落盘；通过 `POST /api/agent-context` 更新，与其它 `/api/` 路由一样需要宿主登录态。结构化搜索筛选在调用传输层前校验，列表缓存键包含全部筛选，EWS 的 `body` 搜索返回 `MAIL_UNSUPPORTED`。
- 未读轮询只使用需要登录态的 `/api/unread` 接口，绝不获取邮件正文。`unreadPollMinutes` 校验为 0–1440 的整数并保存在 `data/settings.json`；服务端缓存 TTL 在它为 0 或非法时为 45 秒，否则为 `min(24h, max(45s, minutes×60s − 5s))`。角标没有焦点监听，隐藏时暂停，失败时退避，成功时只更新角标计数（不重新查询 `/api/status`、不重新加载列表）。
- 发送审计日志是 `~/.dsh-flash-mail/data/` 下只含元数据的本地 JSON 文件（`0600`/`0700`）；绝不保存正文、HTML、附件字节、密码或授权码，最多保留最新 5000 条。审计写入是尽力而为：写入失败只记录警告，绝不阻塞或改变发送，因此数据目录不可写时可能缺少记录。崩溃后仍为 `sending` 的条目表示结果未知；该文件没有签名，也不会发送到远程日志服务。
- 文件夹管理仅支持 IMAP，并与其它 `/api/` 路由一样需要宿主登录态。文件夹名称是 trim 后 1–100 字符的叶名称，不含控制字符、分隔符或 `.`/`..`；路径最长 500 字符且不含控制字符，自定义路径必须已存在后才能使用。受保护文件夹（INBOX 与系统文件夹）不能重命名/清空/删除，清空与删除在确认后不可恢复。文件夹变更会尽力清除相关的未读/列表/正文缓存；Exchange/EWS 的文件夹路由返回 `MAIL_UNSUPPORTED`。
- 本地日历是 `~/.dsh-flash-mail/data/calendar.json` 下的单份私有 JSON 存储（`0600`/`0700`），不按账号隔离，也绝不同步。限制：5000 个事件、每次导入 5 MiB / 2000 个 VEVENT、每次查询 200 个发生实例与 5000 个总发生实例；事件 id 为安全 id。`.ics` 导入只做本地文本解析（不发起网络请求、不抓取 URL、不查找外部资源），跳过格式错误的属性，按 UID 去重时绝不覆盖本地事件。日历路由与工具遵守宿主登录态/审批边界；`EXDATE`、`RDATE`、`VALARM` 与 `VTIMEZONE` 会被忽略。
- 星标是 IMAP 服务端的 `\Flagged` 标记，不是本地数据。`POST /api/star` 需要宿主登录态，消息 ID 保持账号/UIDVALIDITY 绑定；加星标会修补缓存中的邮件并让该账号的列表缓存失效，未读缓存不受影响。虚拟星标文件夹只扫描可选文件夹，跳过「已删除」/垃圾邮件/Noselect/All/Flagged 与不可用文件夹。EWS 报告 `isStarred: false`，并在不发请求的情况下以 `MAIL_UNSUPPORTED` 拒绝星标接口/筛选/文件夹；不存在 `mail_star` Agent 工具。
- 不支持 OAuth2 / Modern Auth、共享邮箱和跨账号聚合。
- 窄屏下不提供邮件/AI 分栏视图：在 `max-width: 900px` 时助手侧栏隐藏邮件工作区，在 `max-width: 720px` 时文件夹侧栏隐藏。底部工具区只是布局，不是导航历史/返回栈。
- 不支持推送通知或实时角标更新（IMAP IDLE、EWS 通知）：侧栏角标采用轮询；窗口获得焦点不会强制检查，隐藏文档暂停轮询，间隔为 0 会关闭自动检查。
- 收取全部邮箱按顺序执行：**收取全部邮箱** 逐个检查已配置账号，延迟随账号数增长；失败账号出现在 `results` 中并保留其旧状态/列表缓存。手动收信只在面板与 `POST /api/receive` 提供，CLI 没有 `receive` 命令，也没有原生 `mail_receive` 工具。
- 插件绝不自动创建 IMAP 文件夹，唯一创建入口是显式的 **管理文件夹** 操作。服务端预先存在的自定义文件夹可以与映射的草稿文件夹并存（即使名字像草稿），且无法仅从 IMAP 证明其来源。
- 本地日历不支持外部同步（CalDAV、Exchange/EWS、Google/Outlook）、邀请/RSVP、提醒、时区/夏令时感知的重复展开、EXDATE/RDATE/VALARM/VTIMEZONE 处理或 CLI 命令；月视图编辑器不编辑重复规则、参与人与组织者。
- Exchange/EWS 没有星标或星标虚拟文件夹；面板隐藏这些控件，接口返回 `MAIL_UNSUPPORTED`。IMAP 没有服务端星标索引，虚拟文件夹每次请求扫描所有可选文件夹（大账号可能较慢），也不会合并同一封存在于多个文件夹的邮件。
- 服务端「草稿」文件夹只读，本地草稿可编辑。写信里的内嵌图片不会上传。搜索支持主题/发件人以及结构化的 from/subject/body/since/until 筛选；正文搜索仅 IMAP 支持。
- IMAP 带附件筛选需要读取 BODYSTRUCTURE，超大邮箱可能较慢。

## 许可证

`AGPL-3.0-only`。上游作者 Martin 另提供上游项目的商业授权；本衍生版本不提供额外的商业授权。
