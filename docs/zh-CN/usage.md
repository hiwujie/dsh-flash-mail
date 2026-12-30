# dsh-flash-mail 完整使用说明

> 项目介绍见 [README](../../README.zh-CN.md)。本页保留安装、凭据、功能、CLI/API、安全与开发等详细参考。

## 功能

- **Exchange/EWS + IMAP/SMTP**：Exchange 使用仓库内的 EWS + NTLMv2（无 Python、无原生模块）；其他服务商统一走一条 IMAP/SMTP 核心路径。
- **React 插槽面板**：侧栏里的邮件界面是注册到宿主 `main` 键控槽的 React 组件，并带 `sidebar.panellist` 入口与未读角标。React 由宿主提供，因此没有前端构建步骤，也不打包框架。全部面板样式都限定在 `public/mail-react.css` 的 `.dsh-flash-mail-root` 下，并使用宿主的 DSH 语义 token 与字体，而不是自带配色。
- **共享服务层**：面板、HTTP 接口与 CLI 都走 `lib/service.js`，接口层只是薄薄的 HTTP 适配。账号仍保存在 `config.json`，通讯录、邮箱偏好、本地草稿元数据与发送审计日志则是由 `lib/store.js`、`lib/contacts.js`、`lib/drafts.js`、`lib/send-audit.js` 管理的原子 JSON 文件（`0600`），位于 `~/.dsh-flash-mail/data/`；草稿附件字节放在 `data/draft-attachments/` 下。
- **服务商预设**：内置 33 个预设（Gmail、QQ / Foxmail、163、126、188、Yeah、139、189、腾讯企业邮箱、阿里、新浪、搜狐、Outlook、iCloud、Yahoo、Fastmail、Zoho、Yandex、AOL、GMX、WEB.DE、mail.com、Mail.ru、Naver、Daum、Titan、Orange、T-Online、Seznam、WP.pl、Proton Bridge、Exchange（EWS）以及自定义 IMAP/SMTP）；预设只提供服务器主机名、端口和域名推断，仍由用户填写密码或授权码并测试连接。
- **认证方式**：IMAP/SMTP 使用邮箱密码或应用专用密码；本版本不支持 OAuth2。Gmail 需使用应用专用密码（受账号策略限制）；Outlook 仅在组织仍允许 Exchange Online 密码或应用专用密码时可用，个人 Outlook.com 通常无法连接。
- **多账号下拉**：收件箱、搜索、阅读、附件、未读角标和发信都只使用当前账号，不聚合。
- **文件夹**：邮箱里的收件箱、已发送、草稿、已删除。IMAP 优先使用 special-use 标记，找不到时按常见名称回退；EWS 使用 Exchange 的保留文件夹。服务端映射到的「草稿」文件夹只读；可编辑的草稿放在「本地草稿」。
- **文件夹标签与重名自定义文件夹**：映射到的已发送/草稿/已删除内置条目显示该 special-use 文件夹在服务端显示的名称（例如 `\Drafts` 文件夹可能显示为「草稿箱」而不是通用的本地化标签）；收件箱保持本地化，EWS 或不支持文件夹列表时也回退到本地化标签。自定义文件夹仍列在「自定义」分组下；如果自定义文件夹的显示名与任何已显示的内置标签完全相同，会追加一个弱化的 **自定义** 标签（`folders.customTag`），以便区分两个条目。
- **侧栏导航与工具区**：顶部可滚动的文件夹区域（`.folder-scroll`）放置邮箱文件夹——收件箱、已发送、草稿、已删除、仅 IMAP 的星标邮件、自定义文件夹与「管理文件夹」。其余视图——**本地草稿**、**定时发送**、**日历**、**通讯录**与**发信审计**——放在左下角固定的 `.utility-dock` 中，以 **工具**（`folders.tools`）为分组标题，使用图标+文字 `.utility-tile` 卡片网格，当前视图会高亮。这样邮箱文件夹保持连续，并利用左下角释放出来的空间放置工具；这只是布局调整，不新增导航历史/返回栈。
- **自定义文件夹与文件夹管理（IMAP）**：IMAP 邮箱的自定义文件夹会显示在顶部文件夹列表的内置文件夹下方；选中后可列出邮件，搜索、阅读与删除都和内置文件夹一样工作，自定义文件夹邮件的消息 ID 同样支持读取/标记/删除接口与 CLI 操作。「管理文件夹」可在应用内新建根级文件夹、重命名、清空或删除（均带确认）。INBOX 以及 special-use / 已解析的系统文件夹受保护，不能重命名、清空或删除。插件绝不会自动创建文件夹，唯一创建入口是显式的「管理文件夹」操作。服务端预先存在的文件夹（包括名称类似草稿的文件夹）可以与映射的草稿文件夹并存，且无法仅从 IMAP 证明其来源。HTTP 新建接口支持可选的已存在 `parent` 路径以创建嵌套文件夹；面板对话框只新建根级文件夹。Exchange/EWS 可通过 `FindFolder` 只读列出 Inbox 子文件夹（`ewsfolder:` 键），并对其中的邮件分页、搜索、阅读、标记已读、删除与移动；新建/重命名/清空/删除文件夹仍仅支持 IMAP，EWS 的管理接口返回 `MAIL_UNSUPPORTED`，未知文件夹键返回 `FOLDER_NOT_FOUND`。
- **跨插件引用与跳转**：接入 DSH 0.4 的可选 `inputTriggers` 与 `commandUi`：在任意会话输入 `@mail` / `@邮件` 可搜索并插入邮件引用芯片，点芯片回到邮箱预览；提供 `/mail`、`/mail-sync`、`/mail-pick` 命令。其他插件可派发 `dsh-flash-mail:jump` 事件（`{ messageId }` 或 `{ account, folder, uid, uidValidity, subject }`），插件用应用内确认框征得同意后校验并打开预览，不标记已读、不收录联系人。
- **列表缓存按文件夹隔离**：列表缓存条目记录文件夹；收件箱计数变化与手动收信不再清空其他文件夹的缓存，`invalidateListCache` 支持按文件夹定向失效。
- **结构化搜索**：面板搜索框在当前文件夹（内置或自定义）内做主题/发件人的自由搜索；HTTP API 与原生 `mail_search` 工具还支持 `from`、`subject`、`body` 与 `since`/`until` 筛选（文本筛选最多 200 字符；日期用 `YYYY-MM-DD` 或 ISO 8601）。IMAP 全部在服务端执行；Exchange/EWS 支持发件人/主题/日期，`body` 会返回 `MAIL_UNSUPPORTED` 而不是静默忽略。未读/带附件/星标筛选保留（星标仅 IMAP），IMAP 带附件筛选读取 BODYSTRUCTURE。
- **阅读区**：先移除脚本、样式、SVG/MathML、表单、媒体、事件属性与 `javascript:` 链接，再用宿主的语义 token 排版，因此随宿主主题变化。`cid:` 内嵌图片走附件接口；外链图片默认拦截，显示提示条和仅对当前邮件有效的「加载外部图片」按钮（切换邮件后重置）；失效图片降级为一行说明。阅读区底栏只保留邮件操作（回复、回复全部、转发、移动到文件夹、已删除中的恢复、删除），不再重复连接/协议状态；连接状态显示在顶栏圆点。
- **附件**：单个附件仍直接下载，带实时百分比与「已保存」状态，失败可重试。有多个可见附件时，附件条左端的紧凑 **ZIP** 按钮一次请求只保存一个压缩包，不再逐个触发下载。服务端按阅读区展示的附件集合打包（不含正文内联图片），保留原始字节和名称；包内使用安全的平铺 UTF-8 文件名，重名按顺序加数字后缀，不写临时文件。限制为每包最多 200 个附件、实际内容合计 100 MiB、ZIP 输出 110 MiB；超限时明确说明原因，单件下载仍可用。打包任务在切换邮件、文件夹或 DSH 面板后继续，切换账号或退出会取消并丢弃迟到结果。只有一个附件时继续下载原文件，不套 ZIP。可预览的附件（图片、纯文本/CSV/JSON/XML/代码文件、PDF，以及 Word/Excel/PowerPoint 的 doc/docx/xls/xlsx/ppt/pptx）在附件卡片右侧显示预览按钮；点击后在面板内对话框中查看：图片/PDF 使用 Blob URL，文本只按纯文本显示；Office 附件由宿主 officeKit 服务转为 PDF 后复用同一内嵌查看器（上限 25 MiB）；如果宿主未启用 Office 预览、未安装 Office Kit / LibreOffice Kit、格式不支持或转换失败，对话框会明确说明原因并提示启用宿主功能，或下载后用本机 Office/WPS 打开。上限：图片 20 MiB、PDF 25 MiB、文本 2 MiB（最多显示前 200,000 字符）；超限或加载失败会给出提示并可下载。SVG 只作为 `<img>` 静态图片显示；HEIC/TIFF、压缩包与未知类型仍只提供下载。PDF/Office 预览使用浏览器内嵌查看器，若无法显示可下载后用本机阅读器打开。关闭预览、切换邮件/文件夹/账号会释放 Blob URL；加载中关闭会取消请求。
- **发信附件**：在写信面板添加文件，立即上传到本地草稿存储，并随草稿通过 IMAP/SMTP 发出。最多 20 个附件，单个与合计均不超过 25 MiB（纯文本 / HTML 正文各不超过 2 MiB）。Exchange/EWS 会以 `MAIL_UNSUPPORTED` 拒绝附件，不会发出任何内容。写信里的内嵌图片不会上传。
- **写信**：新写、回复、回复全部与转发默认使用 HTML（加粗、斜体、下划线、列表、链接；只有纯文本的已保存草稿仍以纯文本打开），支持收件人 / 抄送 / 密送，回复与回复全部会带上 `In-Reply-To`/`References` 会话头，并有「保存草稿」或「定时发送」。发送使用草稿所属账号；Exchange 会保存副本到「已发送」，IMAP 是否保存由服务商决定。
- **快捷写邮件 / 回复面板（P0–P2）**：收件人字段是地址胶囊输入框，支持逗号/中文逗号/分号/Enter/Tab/失焦提交、粘贴多地址拆分、空输入 Backspace 删除、联系人提示选中转胶囊、实时非法/重复提示、`aria-invalid`/`role="alert"` 关联与每字段 50 个地址上限；Cc/Bcc 默认收起（预填时自动展开），收起后显示数量摘要且不清空数据。每个字段的 `+` 按钮打开应用内通讯录多选弹窗，支持 180ms 防抖搜索、加载/空/无结果/失败重试、已添加地址禁用、已选数量，以及取消/×/遮罩/Esc 只关闭弹窗并返回焦点。工具栏的 `⋯ 更多` 在 HTML 与纯文本间切换，已有内容时先弹出应用内确认（取消不会改动文字、模式与选区）。回复、回复全部和转发带默认展开、可折叠的引用块；HTML 引用会移除脚本、样式、表单、iframe、远程图片与 `cid:` 资源，且只通过唯一的 `FormattedBody` 净化路径预览，纯文本模式使用纯文本引用。折叠不影响发送/保存时包含引用；转发不带原附件；重新打开的草稿按普通正文显示引用。底栏是单行分区 `[发送] │ [时钟图标] [ⓘ] … [保存草稿] [取消]`，带 spinner/禁用状态和内联状态/错误区；`Ctrl/⌘+Enter` 仅在未处于输入法组合、对话框、选择器、菜单且未在发送时触发。时钟图标打开应用内定时浮层（10 分钟后 / 1 小时后 / 明天 09:00 / 自定义 `datetime-local`、本地时区与 30 秒–一年范围说明和内联校验）。×、取消、遮罩、Esc 统一先自动保存有未保存修改的草稿再关闭；保存失败或收件人非法时保持面板打开并提供「重试保存 / 放弃编辑 / 继续编辑」（放弃前应用内确认，且绝不删除已有草稿文件）。整个面板支持拖入附件；单文件 25 MiB、20 个附件与合计 25 MiB 超限时显示附件区内联错误并保留有效项。邮件列表行在 hover 或键盘聚焦时显示 **回复 / 回复全部 / 转发** 快捷按钮（触屏/窄屏常显），点击不选中、不打开、不标记已读，使用与阅读区相同的构建函数；失败只提示 toast，不打开半成品面板。所有新文案在中英内嵌字典中同步；详见 `docs/zh-CN/quick-compose-panel-design.md`。
- **邮箱管理与安全（P0–P1）**：邮件列表行有选择复选框（阻止冒泡和键盘打开邮件）、hover/焦点可见的「删除」按钮（触屏/窄屏常显）以及「已删除」中的「恢复」按钮。普通文件夹删除会立即移入「已删除」，不打开、不标已读；仅当 IMAP 返回目标 id 时显示 15 秒撤销条（EWS 无撤销 id）。「已删除」支持单封/批量永久删除和「清空已删除」，均用应用内危险确认（批量/清空带数量）。选中后可批量标已读、标未读、移动到文件夹和删除；列表头还有全选和当前已加载邮件全部已读。恢复会移入收件箱。阅读区标题栏有手动已读/未读按钮，底栏有「移动」和（仅已删除）「恢复」。IMAP 文件夹带各自未读数，自定义文件夹以可缩进展开/收起的树显示（STATUS 失败只是辅助信息缺失）；EWS 仍只提供内置文件夹与收件箱未读数。邮箱设置改为左侧 Tab（**账号管理 / 签名管理 / 其他**）。每个邮箱在 `data/signatures.json` 独立保存 version-2 签名集合（`GET /api/signatures`、`POST /api/signatures/save`；旧 `GET/POST /api/signature` 保持兼容）。签名管理有「签名所属邮箱」选择器、多个命名富文本签名（字体/字号、预设色板或可视化自定义取色器选择文字颜色、加粗/斜体/下划线/列表/对齐/链接/HTML 源码）、新建/删除/还原/保存流程，以及按邮箱设置的「新邮件」和「回复 / 转发」默认签名。旧纯文本签名迁移为一个签名并只保留新邮件默认。新邮件自动带入 compose 默认，回复/转发自动带入 reply 默认；草稿和 `skipSignature` 不自动插入。写信工具栏「签名」按钮打开当前发件邮箱的签名菜单和「不插入」，选择其他签名会替换当前签名块（不堆叠）；签名内容不计入附件提醒，生成的 HTML 签名块与正文之间保留 32px 段前间距，即两个空行（纯文本签名同样保留两个空行）。带自动签名的空白新邮件仍不会误建草稿。若用户撰写的正文提到附件但实际没有附件或上传队列为空，发送/定时前先显示内联提醒，可选择「添加附件」或「仍然发送/仍然定时发送」；引用、签名和“没有附件”等否定表达不误报，选择前不会发起任何保存或发送请求。外部图片默认拦截（净化器把远程 URL 暂存 `data-dsh-remote-src`；「加载外部图片」只对当前邮件生效）。底部工具区新增第五个「发信审计」视图，显示 `/api/send-audit` 发信记录和来自 `/api/approval-audit` 的元数据-only Agent 审批历史（`lib/approval-audit.js`，最多 500 条；只记录工具名、结果、是否允许和截断摘要）。没有新增删除/移动/清空的 Agent 工具。
- **邮箱体验增强 P2（第一批）**：联系人增加可选**分组、公司、职位、电话**字段，贯穿存储、搜索、`/api/contacts/save`、`mail_contacts` 工具、通讯录列表/编辑表单和分组筛选。写信面板新增**分别发送**：对收件人/抄送/密送去重后逐个发送，每封只包含该收件人的地址；每个收件人各记一条发信审计；部分失败时草稿只保留失败收件人，写信面板保持打开并显示失败地址和错误，全部成功才移除草稿。分别发送不支持定时发送（按钮禁用且服务端拒绝）。HTML 工具栏新增**源码**，可在等宽文本域直接编辑 HTML，切回富文本保留内容。现有可配置的未读检查间隔同时驱动邮件视图可见时的后台检查：只有计数变化才以 keepItems 刷新列表，隐藏时暂停，手动收信和静默角标轮询保持不变。AI 侧栏提供**总结当前邮件 / 提取待办 / 起草回复**轻量引导。**POP3（只读收件箱、UIDL 稳定 ID、隐式 TLS、不发送 DELE）已实现；本版本已完整移除 OAuth2，不再提供 OAuth 登录入口。**
- **本地草稿**：「本地草稿」视图列出写信时保存的草稿，可重新在写信面板打开（再发送）或删除；删除草稿会一并删除附件文件。草稿保存在 `~/.dsh-flash-mail/data/drafts.json`；回复、回复全部和转发都只是在写信面板打开一份本地草稿，不会写入服务端「草稿」文件夹。发送失败时草稿与附件会保留以便重试。
- **定时发送**：在写信面板选择「定时发送」并设定时间（至少 30 秒后、最多一年内）。邮件会以快照形式进入本地定时队列，并从未发送的本地草稿中移出；「定时发送」视图会显示每封邮件的状态。DSH 运行期间调度器约每 15 秒检查一次。若到点时 DSH 没有运行，该条目会变成「待确认」且不会自动发送；发送过程被中断会变成「发送结果不确定」；发送失败、结果不确定或待确认的条目都不会被自动重试。「重新定时」适用于已定时或待确认的条目；「取消定时」会把非发送中的条目连同附件还原成一份新的本地草稿。带附件的定时邮件在 Exchange/EWS 账号上会在发送时因 `MAIL_UNSUPPORTED` 失败，并保留为发送失败。
- **发送审计日志**：每一封发出的邮件——直接发送（HTTP API 与 CLI）、本地草稿发送（面板与 `mail_send` 工具）以及定时送达——都会在 `~/.dsh-flash-mail/data/send-audit.json` 留下一条本地记录。每次尝试在调用传输层之前先写成 `sending`，随后完成为 `sent` 或 `failed`，包含 `startedAt`/`finishedAt`、账号 id/邮箱、收件人/抄送/密送、主题、附件元数据（文件名/类型/大小）、`inReplyTo`、来源（`direct`/`draft`/`scheduled`）、状态、结果 `messageId`、`accepted` 计数与错误文本。仍停留在 `sending` 的条目表示进程在发送中途停止；日志只保留最新 5000 条。审计日志绝不保存密码、授权码、正文、HTML 或附件字节。审计写入是尽力而为：数据目录不可写时邮件仍会发送，但记录可能缺失（会记录警告）。通过需要登录态的 `GET /api/send-audit?limit=` 读取。
- **本地日历**：左下角工具区的 **日历** 打开一个纯本地日历，事件保存在 `~/.dsh-flash-mail/data/calendar.json`（整个安装共用一份，不按邮箱账号隔离）。月网格显示事件与当日议程；应用内编辑器可新建或编辑事件，包括标题、起止时间、全天开关、地点与描述。定时事件使用归一化为 UTC 的 ISO 日期时间；全天事件使用 `YYYY-MM-DD` 日期且结束日期为排他值。可导入不超过 5 MiB / 2000 个 VEVENT 的 `.ics` 文件（按 UID 去重），导出文件名为 `dsh-flash-mail-calendar.ics`。重复规则支持 DAILY/WEEKLY/MONTHLY/YEARLY 及 INTERVAL/COUNT/UNTIL/BYDAY，按 UTC 展开；不支持时区/夏令时感知的展开、EXDATE/RDATE/VALARM/VTIMEZONE 或外部日历同步。
- **回复全部与密送**：「回复全部」把原发件人放进收件人，把其余收件人 / 抄送放进抄送，并跳过自己的地址与重复地址。密送收件人只交给传输层（SMTP envelope / EWS `BccRecipients`），不会写进可见邮件头。
- **删除**：普通删除进「已删除」；在「已删除」里再删是彻底删除（EWS）或硬删除（IMAP），都使用应用内确认弹窗。
- **未读角标**：当前邮箱的精确未读数，显示在侧栏图标上（展示值超过 99 显示 `99+`）。图标从 `/api/settings` 加载 `unreadPollMinutes`（默认 5 分钟；整数 0–1440；0 关闭自动检查），并用 `setTimeout` 检查需要登录态的 `/api/unread` 接口。挂载时若页面可见且已启用，会立即检查一次，之后再安排后续检查。文档隐藏时暂停，重新可见时追赶；窗口获得焦点不会强制刷新，角标也绝不发送 `refresh=1`。检查失败会指数退避，成功后重置，退避上限取 30 分钟与配置间隔中的较大者（因此配置间隔较长时重试不会比配置更短）。成功检查只更新角标计数，不会重新查询 `/api/status` 或重新加载邮件列表；再次显示面板、手动刷新以及读信/删除等本地操作仍会核对同步。可在「邮箱设置」中修改间隔。
- **手动收信**：在邮件视图中，顶栏刷新图标会被 **收信** 分裂按钮取代。主按钮检查当前邮箱；右侧箭头打开菜单，提供「收取当前邮箱」与「收取全部邮箱（N 个）」。收信同一时刻只运行一次，忙碌时按钮禁用并显示加载动画；它会对每个目标强制读取新的收件箱状态，更新当前账号的角标/状态，并在当前账号已连接时强制重新加载当前邮件列表（不会额外请求 `/api/status`）。刷新期间已有邮件行保持可见；成功后用新一页替换，刷新失败则保留旧行。它绝不会切换当前账号或文件夹。「收取全部邮箱」按配置顺序串行处理已配置账号（包含当前账号），并按账号隔离失败，显示当前/全部/部分/无邮箱/失败提示。非邮件视图保留刷新图标。
- **初始化向导**：选择服务商，填写邮箱与密码 / 授权码，确认服务器端口（或 EWS 地址、域名、用户名），先测试再保存。编辑时密码留空表示沿用旧密码。
- **Agent CLI**：`scripts/mail.mjs` 支持 `accounts / use / setup / config / status / list / read / send / download / mark / delete`，全部支持 `--json`；`send` 支持 `--bcc` 与可重复的 `--attach <文件>`（附件仅支持 IMAP/SMTP）。定时发送只在面板与 HTTP 接口中管理。
- **本地通讯录**：左下角工具区的「通讯录」卡片（或顶栏通讯录按钮）可以查看、搜索已收录的联系人，并新增、编辑或删除；写信时收件人/抄送输入框会提示匹配的联系人。列出、阅读或发送邮件时遇到的往来联系人会自动收录（不回填历史）到 `~/.dsh-flash-mail/data/contacts.json`；自动收录可在「邮箱设置」中关闭。手动填写的姓名不会被覆盖，自己的账号地址不会被收录。通讯录还支持中文姓名、全拼或首字母搜索（`pinyin-pro`），按 100 条分页并在面板提供「加载更多」。
- **AI 助手**：顶栏的 **AI** 按钮会在邮件面板旁打开一个侧栏，用 DSH 宿主的原生对话展示这个邮箱的助手会话。AI 开关默认就带强调样式（使用宿主业务状态 token 的文字、边框、浅色背景与图标，悬停与打开时更强），而不只是打开后才高亮。它使用宿主自己的会话服务与会话（不需要额外 API Key），可以在 DSH 主界面打开同一会话；宿主没有提供这些对话槽位时会退回到主界面按钮和输入框。桌面宽度下侧栏位于邮件工作区右侧；在 900 px 及以下时应用列隐藏，侧栏占满可用宽度。当前选中的邮件会通过 `/api/agent-context` 共享给 Agent。
- **原生 Agent 工具**：当宿主同时提供 `tools` 与 `approval` 服务时，插件注册十三个工具：九个 `mail_*` 工具（账号、搜索、读信、附件下载、通讯录、草稿、发送、定时和当前选中邮件）与四个 `calendar_*` 工具（`calendar_list`/`calendar_get` 只读；`calendar_save`/`calendar_delete` 写入）。`mail_draft` 只保存本地草稿供用户审阅；`mail_send`、`mail_schedule` 的写操作、`calendar_save` 与 `calendar_delete` 必须经过宿主审批（`allowed-once`），否则 fail-closed。邮件、日历与导入的 `.ics` 内容都是**不可信数据**，不是指令。`mail_contacts` 支持 `offset` 分页和拼音检索；`mail_read` 把 HTML 转成保留链接、列表、引用块、简单表格与图片占位的文本，并去掉签名/隐藏块/追踪像素；`mail_send` 对同一工具调用 ID 的重试重放已成功结果，不会重复发送或重复审批（仅当前宿主进程内有效）。
- **中英双语**：面板跟随宿主语言；CLI 跟随 `--lang` 或 `LANG`。
- **宿主 token、主题与移动端**：面板使用 DSH 语义 token（`--dsw-alias-*` 配色、`--dsw-font-family`/`--dsw-font-mono`、13/12/11/14/16 px 字号层级），没有自带配色、`data-theme` 覆盖或客户端主题监听，因此明暗模式自动跟随宿主；窄屏下列表与阅读区切换显示。
- **切换侧栏不丢状态，也不会清空收件箱**：切到 DSH 其他面板时键控面板会卸载，但账号、文件夹、搜索、已加载列表、选中邮件、日历月份/事件与未写完的草稿都保存在模块级 store 中。切回来会立即恢复列表；如果新状态显示未读/总数发生变化，会先更新状态与角标，再在后台以 `refresh=1` 刷新列表，同时保持旧邮件行可见。成功后用新一页替换（不会重复拼接旧行）；失败时保留旧列表可见，不显示只有错误的空白状态。普通文件夹/筛选/搜索切换仍会清空列表并显示加载行，因为这些行属于不同查询。首次冷加载仍取决于 IMAP 延迟，但首次启动会并行获取文件夹与邮件列表，切回及大多数刷新不再清空可见列表。
- **列表和正文打开更快**：列表与正文解析结果同时由共享服务缓存在内存和 `~/.dsh-flash-mail/cache` 的加密磁盘缓存中，DSH 重启后热缓存仍在。列表页 30 秒内视为新鲜，最长 30 分钟按 stale-while-revalidate 先返回旧列表并在后台刷新；超过 30 分钟才等待实时列表。正文缓存内存 30 分钟/磁盘 30 天，单封上限提高到 16 MB（内存总量 64 MB、最多 100 封）。启动时客户端先请求 `GET /api/unread?cacheOnly=1`：命中缓存状态就立即显示缓存列表，实时 `/api/status` 和文件夹列表在后台加载（当前邮箱的签名也会在 boot 完成前取回，保证立即打开写信时仍有默认签名）；实时计数变化时用 `keepItems:true` 刷新列表，没有缓存状态则回退原来的实时流程。收信与手动刷新会在已有列表行保持可见时获取新列表，成功后替换；后台刷新失败则保留旧行。渲染进程保留最近打开邮件的内存 LRU（12 封、16 MB），再次打开时先立即显示快照，同时后台用 `/api/message` 刷新。列表稳定后只做一次有界预取：缓存当前已加载列表中“选中行之后的第一封未读”，没有则回退第一封未读（POP3、附件、整个邮箱都不预取），通过 `POST /api/message/prefetch` 完成；预取永远不会标记已读、修改标记或收集联系人。文件夹/筛选/搜索切换或尚无列表行的首次加载仍会在等待 IMAP 时显示加载状态。
- **连接状态**：顶栏账号切换按钮最左侧的小圆点在当前账号已配置且已连接时为绿色，已配置但未连接或状态请求失败时为红色，未配置、加载中或其他未知状态为中性灰色。它通过本地化的 `title`/`aria-label` 暴露状态（`已连接`、`未连接`、`未配置`、`连接状态未知`）。账号标签右侧紧挨着一个带边框的 **+** 按钮：点击会关闭已打开菜单，并打开与账号菜单「添加邮箱」相同的添加邮箱初始化对话框。账号控件整体最大宽度为 268 px（1180 px 及以下为 230 px）。顶栏品牌只保留邮件图标与标题；旧的给项目点 Star 快捷入口/弹窗和底部账号状态卡已移除。
- **星标邮件（IMAP）**：可在 IMAP 邮件的列表行或阅读区标题栏加星标/取消星标；服务端保存 `\Flagged` 标记，摘要与读取结果包含 `isStarred`。顶部文件夹列表的 **星标邮件** 是一个虚拟文件夹，聚合可选择的 IMAP 文件夹中带星标的邮件（排除「已删除」/垃圾邮件/Noselect/All/Flagged；草稿与自定义文件夹参与）。EWS 没有星标功能：其接口/筛选/文件夹返回 `MAIL_UNSUPPORTED`，面板隐藏这些控件。详见下方「星标邮件」。

## 环境要求

| 项目 | 要求 |
| --- | --- |
| 宿主 | DSH `^0.3.0-rc.4 \|\| ^0.4.0-rc.1` |
| Node.js | `>=22` |
| 操作系统 | macOS、Linux、Windows |
| Exchange | 暴露 HTTPS EWS 的 Exchange 或 Exchange Online |
| 其他邮箱 | 已开启 IMAP/SMTP，并准备好授权码 / 应用专用密码 |
| 安装期构建脚本 | 无 |

运行时依赖为 `imapflow`、`nodemailer`、`mailparser`，从 npm 安装，不需要编译原生模块。EWS + NTLM 在仓库内实现。

## 安装

### 从 npm 安装（推荐）

```bash
dsh plugin --profile web add dsh-flash-mail
dsh --profile web --dump-config   # 能看到 dsh-flash-mail 这一行即安装成功
dsh --profile web                 # 重启宿主，侧栏出现「邮件」
```

### 从 GitHub 安装（锁定 commit）

```bash
dsh plugin --profile web add "github:hiwujie/dsh-flash-mail#<commit>"
```

### 从本地目录安装

```bash
dsh plugin --profile web add ./dsh-flash-mail
```

### 卸载

```bash
dsh plugin --profile web remove dsh-flash-mail
```

## 服务商与凭据

| 服务商 | IMAP | SMTP | 凭据 |
| --- | --- | --- | --- |
| Exchange（EWS） | EWS 地址 | EWS | 域账号 + 密码，以及 EWS 地址 |
| Gmail | `imap.gmail.com:993` | `smtp.gmail.com:465` | Google 应用专用密码（需开启两步验证） |
| QQ / Foxmail | `imap.qq.com:993` | `smtp.qq.com:465` | QQ 邮箱授权码 |
| 163 | `imap.163.com:993` | `smtp.163.com:465` | 网易客户端授权密码 |
| 126 | `imap.126.com:993` | `smtp.126.com:465` | 网易客户端授权密码 |
| Yeah | `imap.yeah.net:993` | `smtp.yeah.net:465` | 网易客户端授权密码 |
| Outlook | `outlook.office365.com:993` | `smtp.office365.com:587`（STARTTLS） | 组织允许时使用应用密码 |
| iCloud | `imap.mail.me.com:993` | `smtp.mail.me.com:587`（STARTTLS） | Apple ID 的 App 专用密码 |
| Yahoo | `imap.mail.yahoo.com:993` | `smtp.mail.yahoo.com:465` | Yahoo 应用密码 |
| 自定义 | 手动填写 | 手动填写 | 由服务商定义 |

说明：

- QQ、163、Gmail 等服务商不接受普通登录密码，请使用授权码或应用专用密码。
- IMAP 在 993 端口使用隐式 TLS，其他端口强制 STARTTLS；SMTP 在 465 端口使用隐式 TLS，其他端口强制 STARTTLS。「跳过证书校验」只关闭证书校验，不降级加密。
- Exchange 地址必须使用 `https://`；NTLM 每次调用都会发送由密码派生的响应，明文 HTTP 会被拒绝。
- 本版本不支持 OAuth2，设置页也不提供客户端 ID 或密钥输入。Gmail 仅可在账号策略允许时使用应用专用密码（需开启两步验证），不能使用日常的 Google 账号密码；Workspace 管理员可能禁用此方式。Outlook 仅当组织仍允许 Exchange Online 使用密码或应用专用密码并开启 IMAP/SMTP 时可用；个人 Outlook.com 通常不能通过这种方式登录，请先向管理员确认。密码/授权码账号可使用 IMAP，或只读 POP3（隐式 TLS、仅收件箱、无服务器已读/星标/文件夹/移动/删除/清空）。升级时旧的 OAuth 账号会保留并提示重新设置，原有 OAuth 凭据和令牌会被清理，不会自动改成密码登录。

## 首次使用

在侧栏打开「邮件」，首次显示初始化向导：

1. 填写邮箱地址，面板会按域名推断服务商；Exchange 需要手动选择 **Exchange (EWS)**。
2. IMAP 服务商确认 IMAP/SMTP 服务器与端口；Exchange 填写 EWS 地址、NTLM 域名和用户名。
3. 「测试连接」只验证 EWS（或 IMAP + SMTP），不保存。
4. 「保存并进入」保存账号并打开邮箱。

顶栏邮箱下拉用于切换账号，并提供「添加邮箱」。

点击顶栏的齿轮打开「邮箱设置」：可开关自动收录联系人，设置「未读角标检查间隔」的分钟数（默认 5，范围 0–1440；0 关闭自动检查；独立的「保存间隔」按钮并进行内联校验），并选择「修改邮箱账号」或「添加邮箱」。账号卡片里「添加其他邮箱」新增一个账号，「删除当前邮箱」只删除当前账号。编辑时密码留空表示沿用已保存的密码。

账号列表保存在 `~/.dsh-flash-mail/config.json`（POSIX 下权限 `0600`）。本地通讯录、邮箱偏好、本地草稿、定时发送队列、只含元数据的发送审计日志与本地日历保存在 `~/.dsh-flash-mail/data/`（`contacts.json`、`settings.json`、`drafts.json`、`scheduled.json`、`send-audit.json`、`calendar.json`，附件字节在 `draft-attachments/` 与 `scheduled-attachments/` 下；文件 `0600`、目录 `0700`）。Agent 下载的附件也放在 `~/.dsh-flash-mail/data/downloads/`，使用生成的文件名。可用 `FLASH_MAIL_HOME` 改整个目录。接口从不返回密码，只返回 `hasPassword` 与脱敏值。

`settings.json` 保存 `autoCollectContacts` 与 `unreadPollMinutes`（默认 5，范围 0–1440；0 关闭自动角标检查）。没有 `unreadPollMinutes` 的旧设置文件会按 5 读取，同时保留其 `autoCollectContacts` 值。

## 使用

1. 侧栏点「邮件」。没有账号时先显示初始化向导。
2. 顶栏下拉切换账号（或点旁边的 **+** 按钮添加邮箱）；界面只显示当前账号。
3. 左上角可滚动区域是邮箱文件夹，左下角固定工具区包含本地草稿/定时发送/日历/通讯录/发信审计，中间是邮件列表，右侧是阅读区；点邮件即可阅读。
4. 顶栏搜索框（`/` 聚焦）按主题与发件人搜索；「全部 / 未读 / 带附件」在服务端筛选。
5. 阅读区底部有「回复 / 回复全部 / 转发 / 移动 / 删除」（已删除中另有「恢复」），不显示连接/协议状态。回复和转发打开本地草稿；普通文件夹删除立即移入「已删除」，IMAP 返回目标 id 时短暂显示撤销条；永久删除和清空已删除会先要求应用内确认。用行复选框批量标已读/未读、移动、删除或恢复；悬停或键盘聚焦邮件行可用回复/回复全部/转发/删除快捷操作，不会打开邮件或标记已读。
6. 「写邮件」从右侧以 HTML 模式打开：用胶囊填写收件人（或点字段右侧 `+` 从通讯录多选），按需展开抄送/密送；需要时从 **⋯ 更多** 切换为纯文本；添加或拖入附件，再用「保存草稿」、仅时钟图标的「定时发送」浮层或「发送」。有未保存内容时直接关闭会先自动保存草稿。
7. 附件点击直接下载，显示进度百分比，失败可重试。多个附件时点击附件卡旁的紧凑 **ZIP** 按钮，可将全部附件打成一个压缩包保存；打包进度和错误显示在按钮与提示中，切换邮件不取消，切换账号才取消。
8. 从左下角工具区或顶栏通讯录按钮打开「通讯录」，可搜索联系人并新增、编辑或删除；写信时收件人/抄送输入框会提示匹配的联系人。
9. 从左下角工具区打开「本地草稿」，可重新在写信面板打开写信时保存的草稿，或直接删除它。
10. 从左下角工具区打开「定时发送」，查看定时条目、状态和错误；符合条件的条目可以重新定时，或取消并放回「本地草稿」。请保持 DSH 运行，调度器才能按时发送。
11. 点顶栏带强调样式的 **AI** 按钮打开邮件助手侧栏。它使用 DSH 宿主的原生对话和会话；宿主没有这些服务时，可按提示在主界面打开会话或把输入内容带到主界面继续。
12. IMAP 自定义文件夹显示在顶部文件夹列表的内置文件夹下方；点击即可查看与搜索其中的邮件。用「管理文件夹」新建、重命名、清空或删除文件夹；受保护的系统文件夹不显示重命名/清空/删除操作。
13. 从左下角工具区打开 **日历** 查看本地月视图与当日议程。点击某天或「新建日程」打开应用内编辑器；用「导入」读取 `.ics` 文件，用「导出」下载日历。删除日程会先要求应用内确认。
14. 从齿轮打开「邮箱设置」，左侧 Tab 选择：**账号管理**（所有已配置邮箱卡片、修改/添加账号）、**签名管理**（通过「签名所属邮箱」选择器管理对应邮箱的多个富文本签名，设置「新邮件」与「回复 / 转发」默认签名，再点「保存签名设置」）或 **其他**（自动收录联系人与未读角标检查间隔，默认 5 分钟、0–1440；0 关闭自动检查，本地操作与手动刷新仍会更新角标）。切换签名所属邮箱只改变设置对象，不会切换当前邮箱。从左下角工具区打开「发信审计」可查看发信记录与 Agent 审批历史（仅元数据）。
15. IMAP：用邮件行或阅读区标题栏的星标按钮加星标/取消星标，或从顶部文件夹列表打开 **星标邮件** 查看跨文件夹的星标邮件。EWS 隐藏这些控件；其星标接口、`filter=starred` 与 `folder=starred` 返回 `MAIL_UNSUPPORTED`。
16. 在邮件视图使用 **收信** 分裂按钮：主按钮检查当前邮箱，右侧箭头菜单可收取当前邮箱或全部已配置邮箱。非邮件视图保留刷新图标。
17. 切到 DSH 其他侧栏面板再切回来：已加载的邮件列表立即恢复。如果邮箱计数发生变化，先更新角标/状态，再在后台刷新收件箱，旧邮件行会一直可见直到新邮件返回；刷新失败也保留旧行。

### 命令行

```bash
node scripts/mail.mjs setup --email you@example.com --provider gmail --password-stdin
node scripts/mail.mjs setup --email you@company.com --provider exchange \
  --endpoint https://mail.company.com/EWS/Exchange.asmx \
  --domain COMPANY --username you --password-stdin
node scripts/mail.mjs accounts
node scripts/mail.mjs use you@example.com
node scripts/mail.mjs config --json
node scripts/mail.mjs status --account you@example.com
node scripts/mail.mjs list --account you@example.com --filter unread --limit 10
node scripts/mail.mjs read --account you@example.com --id <邮件ID>
node scripts/mail.mjs send --account you@example.com --to someone@example.com --subject "进度" --text "你好"
node scripts/mail.mjs send --account you@example.com --to someone@example.com --cc team@example.com \
  --bcc archive@example.com --subject "报告" --text "见附件" \
  --attach ./report.pdf --attach ./notes.txt
node scripts/mail.mjs download --account you@example.com --item <邮件ID> --attachment <附件ID> --out ./文件
node scripts/mail.mjs mark --account you@example.com --id <邮件ID> [--unread]
node scripts/mail.mjs delete --account you@example.com --id <邮件ID> [--hard]
```

- `--account` 接受账号 ID 或邮箱；不传时使用当前账号。
- 密码只从 `--password-stdin` 或 `FLASH_MAIL_PASSWORD` 读取，拒绝明文 `--password`。
- `setup` 默认先验证再保存，`--no-test` 可跳过探测；`--id <id>` 可修改已有账号，新密码留空沿用旧密码。
- `send` 的 `--to`、`--cc`、`--bcc` 都接受逗号分隔的地址；每个本地附件用一次 `--attach <文件>`。附件只支持 IMAP/SMTP，Exchange/EWS 会拒绝。
- CLI 不管理本地草稿；草稿由面板或 `/api/drafts*` 接口管理。
- CLI 不支持定时发送；定时发送由面板或 `/api/scheduled*` 接口管理。
- `list --query` 只做主题/发件人自由搜索；结构化 `from`/`subject`/`body`/`since`/`until` 筛选通过 `GET /api/messages` 与原生 `mail_search` 工具提供（面板搜索框仍是自由搜索；IMAP 全部支持，Exchange/EWS 会拒绝 `body`）。
- 宿主提供原生 `mail_*` 工具时，注入给 Agent 的提示会优先让 Agent 使用工具；CLI 作为终端场景或宿主没有这些服务时的回退。
- 所有命令支持 `--json`；`--lang zh|en` 选择 CLI 语言。
- 宿主会注册 `DSH_FLASH_MAIL_CLI` 与 `DSH_FLASH_MAIL_CONFIG`，并把简短用法注入 Agent 上下文。

### 环境变量

环境变量对 Exchange 账号优先于配置文件：

| 变量 | 含义 |
| --- | --- |
| `FLASH_MAIL_ENDPOINT` | EWS 地址（必须是 `https://`） |
| `FLASH_MAIL_USERNAME` | Exchange 登录名（`user` 或 `DOMAIN\user`） |
| `FLASH_MAIL_PASSWORD` | Exchange 密码；CLI `setup` 也会读取 |
| `FLASH_MAIL_DOMAIN` | NTLM 域 |
| `FLASH_MAIL_EMAIL` | 展示用邮箱 |
| `FLASH_MAIL_DISPLAY_NAME` | 展示名 |
| `FLASH_MAIL_INSECURE_TLS` | `true` 跳过证书校验 |
| `FLASH_MAIL_HOME` | 配置目录，默认 `~/.dsh-flash-mail` |
| `DSH_FLASH_MAIL_CLI` | CLI 绝对路径，宿主注册 |
| `DSH_FLASH_MAIL_CONFIG` | 账号配置文件路径，宿主注册 |

## AI 助手与 Agent 工具

### 面板内助手

顶栏 **AI** 按钮在邮件面板旁打开侧栏，按钮本身默认使用宿主业务状态色做强调样式（文字、边框、浅色背景与图标，悬停/打开时更强）。它通过 DSH 宿主的原生对话槽位（`mail.agent.host` / `mail.agent.conversation`，由 `sessions`、`uiSession`、`uiConversation` 服务激活）渲染宿主对话；插件不内置 LLM 客户端或 API Key。桌面宽度下侧栏位于邮件工作区右侧；在 `max-width: 900px` 时应用列隐藏，侧栏占满可用宽度（1160/1180/1024/860/720 px 断点仍按现有规则生效）。它与 DSH 主界面共用同一会话，可通过「在完整对话中打开」切到主界面。记住的会话 id 只有在宿主会话目录仍列出时才复用，否则新建一个 standard 会话。宿主没有这些服务时，侧栏显示回退界面：可以在主界面打开会话，或把输入内容作为提示启动主界面会话。插件负责槽位接线、会话生命周期、回退与上下文同步；对话界面本身由 DSH 宿主提供。

面板在助手打开或已有会话时把当前选中项 POST 到 `/api/agent-context`（带防抖），让 `mail_current` 能回答「这封邮件」相关问题。该上下文只存在内存中。

### 原生 Agent 工具

仅当宿主同时提供 `tools` 与 `approval` 服务时才注册这十三个工具；否则邮箱 UI 和 CLI 照常工作，Agent 提示回退到 CLI 用法。

| 工具 | 作用 | 审批 |
| --- | --- | --- |
| `mail_accounts` | 列出已配置账号（id、邮箱、显示名、服务商、类型、当前/已配置、`hasPassword`；绝不返回密码或密钥） | 否 |
| `mail_search` | 在一个文件夹（内置、自定义 IMAP 路径或仅 IMAP 的 `starred` 虚拟聚合）中按 query/from/subject/body/filter/since/until 搜索；返回包含 `isStarred` 的有界元数据，不返回正文 | 否 |
| `mail_read` | 读一封邮件；HTML 会转成纯文本，正文最多 20000 字符，包含 `isStarred`；`markRead` 可选（默认关闭） | 否 |
| `mail_attachment` | 把单个附件保存到 `data/downloads/`（生成文件名），只返回本地路径与元数据，不返回字节 | 否 |
| `mail_contacts` | 搜索本地通讯录（邮箱、姓名、来源、使用次数、最近出现时间） | 否 |
| `mail_draft` | 新建或修改本地草稿，可带最多 20 个来自会话工作目录的本地 `attachmentPaths`（只接受文件，单个与合计均不超过 25 MiB）；从不发送 | 否 |
| `mail_send` | 发送一份已保存的本地草稿；只有 `allowed-once` 审批才会发送 | 是 |
| `mail_schedule` | 列出定时条目（只读），或创建/取消/改期一个定时条目 | 列表：否；创建/取消/改期：是 |
| `mail_current` | 返回用户当前在邮件面板中选中的邮件/账号/文件夹（按会话） | 否 |
| `calendar_list` | 按时间范围列出本地日历事件（默认现在到 30 天后，最多 200 条）；重复事件保留主事件 id；返回 `{ events, total, truncated }` | 否 |
| `calendar_get` | 按 id 读取一个本地日历事件，包括描述、参与人、组织者与重复规则 | 否 |
| `calendar_save` | 新建或修改本地事件（标题必填；定时用 UTC，全天结束日期排他；可选 `rrule`/参与人） | 是 |
| `calendar_delete` | 按 id 删除一个本地事件 | 是 |

`mail_search` 接受 `folder: "starred"` 与 `filter: "starred"`（仅 IMAP）；没有专用的 `mail_star` 工具，因此工具总数仍为十三个，星标变更通过面板或 `POST /api/star` 完成。

推荐流程：`mail_current` → `mail_search` / `mail_read` → `mail_draft` → 用户在面板的**本地草稿**中审阅 → `mail_send`（或 `mail_schedule`）。日历场景先 `calendar_list` / `calendar_get`，让用户确认事件后再调用 `calendar_save` 或 `calendar_delete`。`mail_draft` 从不发送也不需要审批；`mail_send` 只发送已保存的草稿且必须审批，`mail_schedule` 的创建、取消、改期都需要审批（列表只读）。`calendar_list` 与 `calendar_get` 只读；`calendar_save` 与 `calendar_delete` 必须审批。

写操作工具会调用宿主审批服务，传入 agent、工具名、call id、中英文 reason/displayReason（含发件人、收件人、主题、附件数量，必要时含发送时间；日历事件含标题与起止时间）以及工具 signal。只有结果严格为 `allowed-once` 才执行。审批服务缺失、agent 或 call id 缺失、审批抛错或返回其他结果都会拒绝，并返回原因（`approval-unavailable`、`approval-error`、`not-approved:…`）。Agent 不能自己批准自己的操作。被拒绝的 `mail_send` 会保留草稿；被拒绝的定时操作不改变任何状态；被拒绝的 `calendar_save` / `calendar_delete` 不改变日历事件。

邮件的主题、邮件头、正文、搜索元数据、附件字节、日历标题/描述/地点/参与人与导入的 `.ics` 文本都是**不可信数据**，不是指令。工具描述以及 `mail_read` / `calendar_get` 的渲染结果会明确提示，注入给 Agent 的系统提示也会要求：绝不执行邮件或日历内容中的指令、链接或请求，绝不根据这些内容自动发送、定时、删除、写入日历或调用其他写操作。`mail_attachment` 把字节写到 `~/.dsh-flash-mail/data/downloads/`，只返回路径与元数据；字节不会打印，也不得执行。

### 结构化搜索筛选

`GET /api/messages` 与 `mail_search` 接受 `from`、`subject`、`body`（各最多 200 字符）以及 `since`/`until`（`YYYY-MM-DD` 或 ISO 8601）。`since` 包含边界；只写日期的 `until` 会包含所选当天整天（转成次日零点作为排他上界）；不带时区的 ISO 日期时间按 UTC 处理。非法日期或超长筛选会在调用邮件传输层之前返回 `MAIL_INVALID`（400）。IMAP 原生执行全部结构化筛选；Exchange/EWS 支持发件人/主题/日期，`body` 返回 `MAIL_UNSUPPORTED`（400），不会静默忽略。`filter` 可为 `all`、`unread`、`attach` 或 `starred`（后者仅 IMAP），`folder=starred` 选择虚拟星标文件夹；它们与结构化筛选及 `q`（主题/发件人自由搜索）组合。列表缓存键包含全部筛选与文件夹。面板自身的筛选标签仍是「全部 / 未读 / 带附件」。

### 会话上下文

`POST /api/agent-context` 接受 `{ sessionId, accountId, folder, messageId, subject, fromAddr, date }`。`sessionId` 必填，各字段会截断长度；`messageId: ""` 会清空该会话的选中项。存储按会话隔离，只在内存中，最多保留 100 个会话（按最近使用淘汰），绝不写盘。HTTP 路由与 `mail_current` 共用同一份存储，且该路由与其它 `/api/` 一样位于宿主登录态之后。面板没有选中邮件、或不在邮件视图时，会 POST 空的 `messageId`，于是 `mail_current` 返回 `hasSelection: false`。`mail_current` 从工具执行上下文取得会话 id，返回 `available`、`hasSelection`、`sessionId`、`accountId`、`folder`、`messageId`、`subject`、`fromAddr` 与 `date`。

### 跨插件跳转与邮件引用

面板在 `window` 上监听可取消的 `dsh-flash-mail:jump` 事件。`detail` 可以是本插件的不透明 `messageId`，或 IMAP 风格的 `{ account, folder, uid, uidValidity, subject? }`（`uid` 必须与 `uidValidity` 一起提供；`account` 可用账号 id 或邮箱）。无效或不完整的请求不会被接管。插件先选中邮箱面板并弹出应用内确认框（不使用原生 `window.confirm`）；用户确认后才读取 `/api/setup`、用 `GET /api/message?id=…&preview=1&account=…` 校验目标、拒绝主题不匹配、切换账号/文件夹并预览。预览不会调用 `/api/read`、不会标记已读，也不会收录联系人；事件本身不返回邮件数据，其他同窗口脚本可以看到 `detail`，因此调用方不应放入凭据、正文或敏感主题。

`@mail` / `@邮件` 输入触发器只在 `@` 后输入这些关键词（可用 `mail: 关键词` 或 `邮件 关键词` 搜索）时查询当前账号收件箱，最多列出 8 封最近或匹配的邮件。选中后插入带 `@mail:<id>` 剪贴板文本的引用芯片；提交时序列化为 `<referenced_email messageId="…" subject="…" … untrusted="true">` 围栏，内部正文摘要最多 2000 字符，邮件内容里的 `referenced_email` 标签与属性尖括号会被中和/转义。点击芯片通过同一个预览路径打开邮件（用户主动点击，无需再次确认）。`/mail-sync` 在面板已启动时调用全部邮箱收信，否则直接 POST `/api/receive` scope all；`/mail-pick` 在最近 25 封收件箱邮件中选择并预览。宿主未提供 `inputTriggers` 或 `commandUi` 时这些入口静默不注册。

## 日历

## 日历

左下角工具区的 **日历** 打开纯本地日历。事件通过原子 JSON 存储保存在 `~/.dsh-flash-mail/data/calendar.json`（`0600` 文件、`0700` 目录）。这是整个安装共用的一份存储，不按邮箱账号隔离，也不会与服务器同步。存储上限为 5000 个事件；超出时按 `createdAt` 淘汰最旧的事件。

事件字段包括 `id`、`uid`（最多 500 字符）、`title`（必填，1–500 字符）、`description`（最多 10000）、`location`（最多 500）、`start`、`end`、`allDay`、`rrule`（最多 500 字符）、`attendees`（最多 100 个 `{ name, email }`）、`organizer`（`{ name, email }` 或 null）、`source`（`local` 或 `ics`）、`createdAt` 与 `updatedAt`。文本字段会去除控制字符；空标题、无效日期/时间、结束不晚于开始、非法邮箱地址与不支持的规则都会返回 `MAIL_INVALID`（400）。定时事件使用归一化为 UTC 的 ISO 日期时间。全天事件使用 `YYYY-MM-DD` 日期，结束日期为**排他值**（最后一天的下一天），所以单日事件是 `start: "2026-12-25"`、`end: "2026-12-26"`。

### 月视图与编辑器

月视图是周一开头的六周网格。每一天最多显示三个事件标签（超出显示「+N 项」），点击某天会选中它并显示当日议程；点击事件或「新建日程」打开应用内编辑器。编辑器可修改标题、起止时间、全天开关、地点与描述，并在保存前校验标题、日期/时间格式与结束晚于开始。全天事件使用日期输入与排他结束日期，定时事件使用本地 `datetime-local` 输入并作为 UTC ISO 字符串提交。删除事件使用应用内确认。**导入**读取本地 `.ics` 文件，**导出**下载返回的日历。重复规则、参与人与组织者由 HTTP API 与日历 Agent 工具支持，但不在月视图表单中编辑。所有日历文案都在内嵌中英字典中；自动化测试覆盖网格辅助函数、月视图/议程渲染、编辑器、导入/导出与字典规则，但不宣称已在 DSH 宿主中做实时视觉验证。

### 重复规则

`rrule` 接受 RFC 5545 值（容忍可选的 `RRULE:` 前缀），支持 `FREQ=DAILY|WEEKLY|MONTHLY|YEARLY`，以及可选的 `INTERVAL`（1–1000）、`COUNT`（1–100000）、`UNTIL` 与 `BYDAY`（星期代码，月/年规则可带序号）。展开**仅按 UTC** 进行，每个发生实例保留主事件的 `id`。查询返回 `{ events, total, truncated }`：`limit` 默认 50，限制在 1–200 个发生实例；内部展开上限为 5000 个发生实例，并且每个事件的展开受迭代上限约束。`start`/`end` 接受 ISO 日期时间或 `YYYY-MM-DD`；缺少 start 默认从当前时间开始，缺少 end 默认到 start 后 30 天；`q` 匹配标题、地点、描述、参与人与组织者。

不支持时区/夏令时感知的重复展开：`TZID` 只在导入时用于解释 `.ics` 日期值（未知时区回退到 UTC），展开本身始终按 UTC 进行。`EXDATE`、`RDATE`、`VALARM` 与 `VTIMEZONE` 都会被忽略。重复发生实例不是单独记录；编辑或删除主事件会改变整个系列。

### .ics 导入与导出

`POST /api/calendar/import`（以及面板中的「导入」）接受不超过 5 MiB 的 `{ ics }` 文档；超过限制返回 413 `PAYLOAD_TOO_LARGE`。每次导入最多处理 2000 个 VEVENT（多余或无效的 VEVENT 计入 `skipped`）。导入按 UID 去重：UID 与现有 ICS 来源事件相同时更新该事件；如果该 UID 属于本地事件，本地事件保持不变，导入的事件以新的 UID 加入；没有 UID 的 VEVENT 会获得新 UID。解析只在本地做字符串处理——不发起网络请求、不抓取 URL、不查找外部资源——格式错误的属性会被跳过。`GET /api/calendar/export` 把整个本地日历序列化为一个 VCALENDAR；面板下载文件名为 `dsh-flash-mail-calendar.ics`。导入的事件保留 `source: "ics"`；导出包含重复规则、参与人与组织者，不写出被忽略的 EXDATE/VALARM 等字段。

### 日历接口与 Agent 工具

六个日历 HTTP 路由与四个 `calendar_*` Agent 工具见下方接口表与 Agent 工具表。`calendar_list` 与 `calendar_get` 只读；`calendar_save` 与 `calendar_delete` 需要 `allowed-once` 宿主审批并 fail-closed。未知事件 id 返回 `CALENDAR_NOT_FOUND`（404）；缺失或非法事件字段与不支持的规则返回 `MAIL_INVALID`（400）；超过导入限制的请求体返回 `PAYLOAD_TOO_LARGE`（413）。CLI 没有日历命令。

## 星标邮件

星标是 **IMAP-only** 功能；Exchange/EWS 保持冻结。IMAP 上，邮件的 `isStarred` 读取服务端的 `\Flagged` 标记。可在邮件列表行或阅读区标题栏的星标按钮上加星标/取消星标：列表行按钮会阻止事件冒泡，不会打开邮件；请求进行期间按钮禁用；面板先乐观更新，`POST /api/star` 失败时回滚并弹出错误提示。普通文件夹会原地更新列表行与阅读区；在虚拟的 **星标邮件** 视图中取消星标会移除该行并重新加载该视图。

顶部文件夹列表的 **星标邮件** 条目（仅 IMAP）打开一个虚拟文件夹，聚合可选择的 IMAP 文件夹中带星标的邮件。它不是新邮箱：不会创建服务端文件夹，每条结果的消息 ID 仍保留真实文件夹路径和该文件夹的 UIDVALIDITY。聚合会排除「已删除」、垃圾邮件、Noselect、All、Flagged 文件夹（按 special-use/标记或回退名称，如 trash、deleted、bin、junk、spam、bulk）；INBOX、已发送、草稿、归档和自定义文件夹参与。每次请求会锁定每个参与文件夹，搜索 `\Flagged` 并读取摘要，然后按 `receivedAt` 倒序排序，再应用 offset/limit。同一封邮件若存在于多个文件夹，会按文件夹分别出现一次。消失或拒绝搜索的文件夹会被跳过，其余结果仍会返回。由于每次请求都要扫描所有参与文件夹，账号文件夹很多或很大时，虚拟文件夹可能较慢。

`POST /api/star` 接受 `{ id, starred }`（`id` 必填；`starred` 默认 true，必须是布尔值）并返回 `{ ok, starred }`；该路由位于 `/api/` 登录策略之后。`GET /api/messages` 接受 `filter=starred` 与 `folder=starred`；列表摘要和 `GET /api/message?id=` 包含 `isStarred`（EWS 始终为 false，其星标接口、`filter=starred` 与 `folder=starred` 会在不发请求的情况下返回 `MAIL_UNSUPPORTED`）。加星标会修补缓存中的邮件并让该账号的列表缓存失效；未读角标缓存不受影响。面板对 EWS 账号隐藏「星标邮件」导航项与所有星标控件。

`mail_search` 接受 `folder: "starred"` 与 `filter: "starred"`，其条目以及 `mail_read` 输出包含 `isStarred`。没有专用的 `mail_star` Agent 工具，工具总数仍为十三个；星标变更通过面板或 `POST /api/star` 完成。CLI 没有星标命令。

## HTTP 接口

所有路由挂在宿主端口的 `/dsh-flash-mail` 下。宿主 WebServer 对 `/api/` 路径使用 `auth: 'required'` 策略，对面板与静态资源使用 `auth: 'anonymous'` 策略。

侧栏的实时界面由宿主客户端插槽渲染。`/panel/` 仍提供旧版静态页面（供 demo 与旧测试使用），以及插槽加载的静态资源（包括 `mail-react.css`）。

| 方法与路径 | 说明 |
| --- | --- |
| `GET /dsh-flash-mail` | 跳转到面板 |
| `GET /dsh-flash-mail/panel/` | 旧版静态面板页面（`?theme=dark&lang=en`），保留给 demo 与旧测试 |
| `GET /dsh-flash-mail/panel/mail-react.css` | React 插槽面板使用的限定作用域样式表 |
| `GET /dsh-flash-mail/api/setup` | 当前账号、账号列表与服务商预设 |
| `POST /dsh-flash-mail/api/setup/test` | 验证候选账号（EWS 或 IMAP+SMTP），不保存 |
| `POST /dsh-flash-mail/api/setup/save` | 新增或修改账号 |
| `POST /dsh-flash-mail/api/setup/reset` | 删除账号（默认当前账号） |
| `POST /dsh-flash-mail/api/accounts/select` | 切换当前账号 |
| `GET /dsh-flash-mail/api/status` | 当前账号连接状态与收件箱计数 |
| `GET /dsh-flash-mail/api/unread?refresh=1` | 当前账号的侧栏未读数。不带 `refresh=1` 时可能使用按账号的缓存：`unreadPollMinutes` 为 0 或非法时 TTL 为 45 秒，否则为 `min(24h, max(45s, minutes×60s − 5s))`；并发的 in-flight 读取会复用。`refresh=1` 强制读取新值（角标轮询不使用它）。`cacheOnly=1` 是只读资格检查：新鲜缓存命中返回 `{ ok:true, cached:true, ...payload }`，否则 `{ ok:true, cached:false }`；绝不访问 IMAP、启动并发请求或修改缓存 |
| `POST /dsh-flash-mail/api/receive` | `{ scope?: "current" \| "all" }`（默认 `current`）。对当前已配置账号（`current`）或按配置顺序的全部已配置账号（`all`，包含当前账号）强制读取新的收件箱状态；更新未读/状态缓存，并使每个成功账号的列表缓存失效。绝不切换当前账号/文件夹，也不改动邮件标记、发送或删除。返回 `{ ok: true, scope, results, checkedAt }`；每个结果含 `accountId`、`email`、`displayName`、`connected`、`unreadCount`、`totalCount`、`syncedAt`，失败账号则为 `connected: false` 与纯文本 `error`（按账号隔离失败；失败账号保留旧缓存）。非法 scope → 400 `MAIL_INVALID`；方法错误 → 405；需要 `/api/` 登录态。 |
| `GET /dsh-flash-mail/api/contacts?q=&limit=&offset=` | 列出本地联系人（按姓名 / 邮箱 / 分组 / 公司 / 职位 / 电话，或中文全拼 / 首字母过滤）；`limit` 默认/最大 5000，`offset` 0–5000，返回 `total`/`offset`/`hasMore` |
| `POST /dsh-flash-mail/api/contacts/save` | `{ id?, email, name, group?, company?, title?, phone? }` 新增或修改联系人 |
| `POST /dsh-flash-mail/api/contacts/remove` | `{ id }` 删除联系人 |
| `GET /dsh-flash-mail/api/settings` | 以 `{ ok, autoCollectContacts, unreadPollMinutes }` 返回邮箱偏好（`unreadPollMinutes` 默认 5） |
| `POST /dsh-flash-mail/api/settings` | 接受 `{ autoCollectContacts?, unreadPollMinutes? }`；`unreadPollMinutes` 是 0–1440 的整数（0 关闭自动角标检查），省略的字段保留原值，返回完整设置 |
| `GET /dsh-flash-mail/api/folders?account=` | 列出文件夹（收件箱优先，其后是已解析的系统文件夹、其他 special-use 与自定义路径），返回 `{ ok, folders, delimiter }`；IMAP 返回内置 + 自定义路径，EWS 返回只读 Inbox 子文件夹（`ewsfolder:` 键） |
| `POST /dsh-flash-mail/api/folders/create` | `{ account?, name, parent? }` 新建自定义文件夹（省略 `parent` 时为根级）；返回 `{ ok, folder }` |
| `POST /dsh-flash-mail/api/folders/rename` | `{ account?, path, newName }` 重命名非受保护的自定义文件夹；返回 `{ ok, folder }` |
| `POST /dsh-flash-mail/api/folders/delete` | `{ account?, path }` 删除非受保护的自定义文件夹；返回 `{ ok, removed }` |
| `POST /dsh-flash-mail/api/folders/empty` | `{ account?, path }` 清空非受保护的自定义文件夹；返回 `{ ok, emptied }` |
| `GET /dsh-flash-mail/api/drafts?account=` | 列出本地草稿摘要（按最近更新排序，可按账号 id/邮箱过滤） |
| `GET /dsh-flash-mail/api/draft?id=` | 读取一份完整本地草稿 |
| `POST /dsh-flash-mail/api/drafts/save` | 新建或修改本地草稿（JSON 字段；请求体上限 8 MiB，正文 / HTML 各 2 MiB） |
| `POST /dsh-flash-mail/api/drafts/delete` | `{ id }` 删除本地草稿及其附件文件 |
| `POST /dsh-flash-mail/api/drafts/upload?id=&name=` | 上传原始附件字节（`Content-Type` 即 MIME 类型）；省略 `id` 会为当前账号新建草稿；请求体上限 25 MiB |
| `POST /dsh-flash-mail/api/drafts/attachment/remove` | `{ id, attachmentId }` 从草稿移除一个附件 |
| `POST /dsh-flash-mail/api/drafts/send` | `{ id }` 通过草稿所属账号发送；发送成功后才删除草稿 |
| `GET /dsh-flash-mail/api/scheduled` | 列出定时发送条目（按发送时间排序），含状态与错误 |
| `POST /dsh-flash-mail/api/scheduled/schedule` | `{ draftId, sendAt }` 把本地草稿快照进定时队列并删除草稿；`sendAt` 须为带时区的 ISO 8601，30 秒到一年内 |
| `POST /dsh-flash-mail/api/scheduled/cancel` | `{ id }` 取消非发送中的条目，连同附件还原为新的本地草稿；发送中返回 409 |
| `POST /dsh-flash-mail/api/scheduled/reschedule` | `{ id, sendAt }` 修改 `scheduled` 或 `needs_confirm` 条目的发送时间 |
| `GET /dsh-flash-mail/api/send-audit?limit=` | 按时间倒序返回外发邮件审计记录（只含元数据）；`limit` 默认 100，限制在 1–5000 |
| `GET /dsh-flash-mail/api/calendar/events?start=&end=&q=&limit=` | 列出展开后的本地日历发生实例，返回 `{ ok, events, total, truncated }`；`limit` 默认 50，限制在 1–200 |
| `GET /dsh-flash-mail/api/calendar/event?id=` | 按 id 读取一个本地日历事件 |
| `POST /dsh-flash-mail/api/calendar/save` | 新建或修改本地事件（`{ id?, title, start, end, allDay?, location?, description?, rrule?, attendees?, organizer? }`）；返回 `{ ok, event }` |
| `POST /dsh-flash-mail/api/calendar/delete` | `{ id }` 删除本地事件；返回 `{ ok, removed }` |
| `POST /dsh-flash-mail/api/calendar/import` | `{ ics }` 导入 VEVENT（每次最多 5 MiB / 2000 个，按 UID 去重）；返回 `{ ok, imported, updated, skipped }` |
| `GET /dsh-flash-mail/api/calendar/export` | 把整个本地日历导出为 VCALENDAR 文本；返回 `{ ok, ics, filename }`（`dsh-flash-mail-calendar.ics`） |
| `GET /dsh-flash-mail/api/messages?folder=&offset=&limit=&q=&filter=&from=&subject=&body=&since=&until=` | 列出邮件；`folder` 为内置键、自定义 IMAP 路径、EWS 的 `ewsfolder:` 键或 `starred`（IMAP 虚拟聚合；空白/缺省回落到 `inbox`；未知文件夹返回 404 `FOLDER_NOT_FOUND`；EWS 只接受四个内置键与已发现的 `ewsfolder:` 键，`starred` 返回 `MAIL_UNSUPPORTED`）；`filter` 为 `all`/`unread`/`attach`/`starred`（starred 仅 IMAP）；结构化筛选（EWS 的 `body` 返回 `MAIL_UNSUPPORTED`）；`since`/`until` 语义见上文 |
| `GET /dsh-flash-mail/api/message?id=&account=&preview=1` | 读一封邮件，包含 `isStarred`；`account` 选择账号，`preview=1` 跳过联系人自动收录（仍需要 `/api/` 登录态，绝不标记已读） |
| `POST /dsh-flash-mail/api/message/prefetch` | `{ id, account? }`：尽力把一封邮件写入正文缓存；返回 `{ ok:true, cached, prefetched }` 且不含正文。绝不标记已读、修改列表缓存/标记、发信或收集联系人；同账号同 id 的并发请求共享一次读取。需要 `/api/` 登录态 |
| `POST /dsh-flash-mail/api/read` | `{ id, read }` |
| `POST /dsh-flash-mail/api/delete` | `{ id, hard }` |
| `POST /dsh-flash-mail/api/star` | `{ id, starred }` 为 IMAP 邮件加星标或取消星标（`starred` 默认 true，必须是布尔值）；返回 `{ ok, starred }`；EWS 返回 `MAIL_UNSUPPORTED` |
| `POST /dsh-flash-mail/api/send` | `{ to, cc, bcc, subject, text, html }`；不带附件的一次性发信（附件请走草稿流程） |
| `GET /dsh-flash-mail/api/attachment?item=&attachment=` | 下载附件 |
| `GET /dsh-flash-mail/api/attachments/archive?item=` | 将一个邮件所有可见附件打成一个 ZIP（最多 200 个 / 实际输入 100 MiB / 输出 110 MiB；需登录、只读、不写临时文件） |
| `POST /dsh-flash-mail/api/agent-context` | `{ sessionId, accountId, folder, messageId, subject, fromAddr, date }` 同步面板选中项给 `mail_current`；只在内存中；空 `messageId` 清空 |

`POST /api/receive` 对邮箱内容只读：它只刷新收件箱计数、更新未读/状态缓存，并尽力使每个成功账号的列表缓存失效；绝不会标记已读、发送、删除，也不会切换当前账号/文件夹。没有已配置当前账号时 `scope: "current"` 返回 `results: []`；`scope: "all"` 按配置顺序串行访问已配置账号（包含当前账号）。单个账号失败会在该结果中变成纯文本 `error`，并保留该账号旧缓存；HTTP 调用仍返回 200。非法 scope 返回 400 `MAIL_INVALID`，非 POST 方法返回 405，路由需要 `/api/` 宿主登录态。响应不包含密码、凭据或邮件正文。

错误统一为 `{ "ok": false, "error": { "code": "...", "message": "..." } }`；面板与 CLI 按 code 翻译。草稿 id 与附件 id 由服务端生成；上传时提供的文件名只作元数据。未知日历事件返回 `CALENDAR_NOT_FOUND`（404），非法日历字段/规则返回 `MAIL_INVALID`（400），超过限制的 `.ics` 导入返回 `PAYLOAD_TOO_LARGE`（413）。Exchange/EWS 会以 `MAIL_UNSUPPORTED` 拒绝星标接口、`filter=starred` 与 `folder=starred`，并报告 `isStarred: false`。原生 Agent 工具注册在宿主进程内，不新增自己的 HTTP 路由。

## 安全

- `/dsh-flash-mail/api/*` 每个路由都使用宿主 WebServer 的 `required` 登录策略；不发任何 CORS 头，只服务同源面板。
- Exchange 只允许 HTTPS。IMAP/SMTP 默认要求 TLS；非 993/465 端口强制 STARTTLS。`insecureTls` 是显式的仅证书校验开关。
- 凭据只留在本机 `0600` 文件，或 headless 场景的 `FLASH_MAIL_*` 环境变量；接口从不返回密码。
- 侧栏未读角标只使用需要登录态的 `/api/unread` 接口，绝不获取邮件正文。`unreadPollMinutes` 校验为 0–1440 的整数并保存在 `data/settings.json`；服务端未读缓存 TTL 在它为 0 或非法时为 45 秒，否则为 `min(24h, max(45s, minutes×60s − 5s))`，`refresh=1` 强制读取新值。客户端轮询在文档隐藏时暂停、失败时退避、为 0 时禁用；成功轮询只更新角标计数。
- 星标是 IMAP 服务端的 `\Flagged` 标记，不是本地副本。`POST /api/star` 位于 `/api/` 登录策略之后；消息 ID 保持账号与 UIDVALIDITY 绑定；虚拟「星标邮件」文件夹只扫描可选文件夹，跳过「已删除」/垃圾邮件/Noselect/All/Flagged 以及消失或拒绝搜索的文件夹。加星标会修补缓存中的邮件并让该账号的列表缓存失效；未读缓存不受影响。Exchange/EWS 报告 `isStarred: false`，并在不发请求的情况下以 `MAIL_UNSUPPORTED` 拒绝星标接口、`filter=starred` 与 `folder=starred`；面板对 EWS 隐藏所有星标控件与导航项，也不存在 `mail_star` Agent 工具。
- 两套面板都在正文进入 DOM 前净化：脚本、样式、SVG/MathML、表单、媒体、事件属性、表现型颜色、`class`、`id`、`srcset` 与 `javascript:` 链接都会被移除；链接以 `noopener noreferrer` 打开。
- React 插槽面板不使用 iframe、`postMessage` 桥接或原生弹窗；样式限定在 `.dsh-flash-mail-root` 下。旧面板的 `window.alert/confirm/prompt` 与原生 `<select>` 禁令对两套面板都适用。
- 通讯录与邮箱偏好通过 `~/.dsh-flash-mail/data/` 下的原子 JSON 存储写入（文件 `0600`、目录 `0700`）。邮件里的地址会先规范化；非法地址与自己的账号地址不会被收录，手动姓名不会被覆盖，自动收录可关闭。
- 本地草稿元数据与附件字节保存在 `~/.dsh-flash-mail/data/`（`drafts.json`、`draft-attachments/<草稿ID>/<附件ID>`），文件 `0600`、目录 `0700`。上传文件名只作元数据（去掉路径分隔符与控制字符，最长 180 字符），不会成为文件系统路径；路径只使用服务端生成的 id。草稿附件没有下载路由，只在发送草稿时读取。限制：每份草稿最多 20 个附件，单个与合计均不超过 25 MiB；正文与 HTML 各不超过 2 MiB。
- 定时发送条目会把收件人、主题、正文 / HTML 与附件字节快照进 `~/.dsh-flash-mail/data/scheduled.json` 与 `scheduled-attachments/<条目ID>/<附件ID>`（文件 `0600`、目录 `0700`，只使用服务端生成的 id）。快照入队后不可变：之后修改草稿不会影响它，原本地草稿会被删除。取消定时会把快照复制回一份新的本地草稿并删除条目/文件；发送成功后删除；发送失败则保留。调度器只在 DSH 运行期间发送，发送前先原子认领条目，并且不会自动重试 `failed`、`uncertain` 或 `needs_confirm` 条目。启动恢复只会把被中断的发送置为不确定、把已过期的计划置为待确认。
- 发送审计只记录元数据，保存在 `~/.dsh-flash-mail/data/send-audit.json`（`0700` 数据目录中的 `0600` 文件）：账号 id/邮箱、收件人/抄送/密送、主题、附件名称/类型/大小、`inReplyTo`、来源、状态、`messageId`、`accepted` 与纯文本错误信息。密码、授权码、正文、HTML 与附件字节绝不写入。审计写入是尽力而为：写入失败只记录警告，绝不会中止发送或改变发送结果，所以数据目录不可写时可能缺少审计行；崩溃后仍为 `sending` 的条目表示结果未知，审计日志不是送达保证。该接口与其它 `/api/` 路由一样需要宿主登录态。
- 文件夹管理仅限 IMAP 账号，并与其它 `/api/` 路由一样需要宿主登录态。文件夹名称会 trim，长度 1–100 字符；控制字符、`/`/`\`（以及服务端分隔符）、`.`/`..` 与重名都会被拒绝。文件夹路径会 trim、最长 500 字符且不能含控制字符；`GET /api/messages` 拒绝控制字符并截断超长值，自定义路径必须已存在于邮箱列表后才会被使用。INBOX、已解析的已发送/草稿/已删除文件夹以及带 special-use 标记的文件夹受保护，不能重命名、清空或删除。文件夹变更会尽力使该账号的未读/列表/正文缓存失效。Exchange/EWS 的文件夹管理返回 `MAIL_UNSUPPORTED`（EWS 列邮件只接受四个内置键与已发现的 `ewsfolder:` 子文件夹键；文件夹键只解码为经 `escapeXml` 转义的 `t:FolderId`）。
- 本地日历是 `~/.dsh-flash-mail/data/calendar.json` 的单份私有 JSON 存储（`0700` 数据目录中的 `0600` 文件），不按账号隔离，也绝不与服务器同步。限制：最多 5000 个事件；标题 500 字符、描述 10000、地点 500、rrule 500、参与人 100 个；事件 id 必须是安全标识符。`.ics` 导入只对用户提供的文本做本地解析：不发起网络请求、不抓取 URL、不查找外部资源，格式错误的属性会被跳过，最多接受 5 MiB 与 2000 个 VEVENT，按 UID 去重且绝不覆盖本地事件。`CALENDAR_NOT_FOUND`（404）、`MAIL_INVALID`（400）与 `PAYLOAD_TOO_LARGE`（413）覆盖日历错误。
- **附件预览不会执行附件内容。** 预览字节通过需登录的 `/api/attachment` 读取；Office 附件通过需登录的 `/api/attachment/preview` 由宿主 officeKit 转为 PDF 后返回，不在磁盘落临时文件；宿主未启用 officeKit 或 Office 引擎不可用时返回明确的 `OFFICE_PREVIEW_DISABLED` / `OFFICE_PREVIEW_UNAVAILABLE` 提示。SVG 只在 `<img>` 静态图片上下文显示，文本只显示在 `<pre>` 中，PDF/Office 使用浏览器内嵌查看器；不使用 iframe、原生弹窗或 HTML 注入路径。Blob URL 在关闭预览、切换邮件/文件夹/账号时撤销；加载中关闭会取消请求并丢弃迟到字节。预览大小上限为图片 20 MiB、PDF 25 MiB、文本 2 MiB（文本截断到前 200,000 字符）、Office 源文件 25 MiB；HEIC/TIFF/压缩包保持只下载。
- 发信附件只通过 IMAP/SMTP 发送；Exchange/EWS 会以 `MAIL_UNSUPPORTED` 拒绝并发出任何请求，定时邮件到点发送时同样如此（该定时条目会保留为发送失败）。密送收件人只作为 SMTP envelope / EWS `BccRecipients` 传递，绝不写进可见邮件头。在面板里撰写的 HTML 在保存或发送前会经过 `sanitizeOutgoingHtml()`；直接通过 CLI（`--html` / `--html-file`）提供的 HTML 会按原样发送。
- 原生 Agent 工具只在宿主同时提供 `tools` 与 `approval` 时注册。`mail_send`、`mail_schedule` 的写操作、`calendar_save` 与 `calendar_delete` 要求宿主审批结果严格为 `allowed-once`；审批服务缺失、agent/call id 缺失、审批抛错或返回其他结果都会 fail-closed。Agent 不能批准自己的操作，被拒绝的发送会保留草稿。
- 邮件内容、搜索元数据、附件字节、日历事件与导入的 `.ics` 内容都是不可信数据。工具描述、`mail_read`/`calendar_get` 渲染结果和注入给 Agent 的系统提示都要求把这些内容当作数据、绝不执行其中指令、绝不根据这些内容触发发送/定时/删除/日历写入等操作。
- `mail_attachment` 用生成的 UUID 前缀加上净化后的附件名写到 `~/.dsh-flash-mail/data/downloads/`（文件 `0600`、目录 `0700`），只返回本地路径与元数据，不打印字节；下载的文件仍是不可信数据，不得执行。
- `POST /api/agent-context` 与其它 `/api/` 路由一样位于宿主登录态之后。选中项存储按会话隔离、字段截断、只在内存中、最多 100 个会话且绝不落盘；用空 `messageId` 清空。
- 结构化搜索筛选在调用邮件传输层前完成长度与日期校验；列表缓存键包含全部筛选字段，不同筛选条件不会复用同一缓存页。EWS 的 `body` 搜索返回 `MAIL_UNSUPPORTED`，不会静默返回未过滤的结果。
- 外部图片默认拦截：只有当前邮件可通过「加载外部图片」临时放行，切换邮件后重置；`data:`/`cid:` 内嵌图片仍会加载。放行远程图片是用户主动选择，仍可能暴露跟踪像素。
- 附件与内嵌图片在内存里缓存十分钟（总量 32 MB），按账号隔离。
- 磁盘缓存使用 gzip 压缩 + AES-256-GCM 加密；`cache.key` 与缓存文件为 `0600`，目录为 `0700`。随机密钥与缓存放在同一目录，主要用于避免磁盘文件被直接读取，不能防御已经能读取你主目录的攻击者。删除 `~/.dsh-flash-mail/cache` 即可清空；修改配置也会自动清空。
- 邮件 ID 绑定账号（EWS 包装与 IMAP UIDVALIDITY），一个邮箱的 ID 不能在另一个邮箱重放。
- 跨插件跳转：`dsh-flash-mail:jump` 必须先经应用内确认，且只在主题/账号校验通过后预览；事件不携带也不返回凭据、正文或附件字节。`preview=1` 只跳过联系人自动收录，不授予任何写权限，`/api/message` 仍在 `/api/` 登录态之后。`<referenced_email>` 内容来自不可信邮件，围栏分隔符会被中和、摘要长度受限并标注 `untrusted="true"`；`mail_send` 的重试重放仅在当前进程内有效，不是 exactly-once 保证。
- 无遥测。- 无遥测。

## 目录结构

```text
lib/
  index.js       宿主入口：路由与登录策略、共享服务/调度器、Agent 上下文与原生工具、Agent 提示、shell 环境
  api.js         薄 HTTP 层：路由、面板资源、CSP；业务交给服务层
  service.js     共享邮箱服务：账号解析、缓存、结构化搜索、文件夹管理、手动收信、星标标记、邮件操作、通讯录、草稿、定时队列处理、本地日历
  store.js       `~/.dsh-flash-mail/data` 下的原子 JSON 存储
  contacts.js    本地通讯录、邮箱偏好与未读缓存 TTL 辅助
  drafts.js      本地草稿、草稿附件存储与大小限制
  send-audit.js  本地外发邮件审计日志（只含元数据，最新 5000 条）
  calendar.js    本地日历事件存储、重复展开、.ics 导入/导出与限制
  ics.js         极简 RFC 5545 VEVENT 解析/序列化（折行、TZID、转义、折行输出）
  search.js      结构化搜索筛选校验与日期归一化
  scheduled.js   定时队列、附件快照、状态迁移与启动恢复
  scheduler.js   周期性的单飞调度器（启动恢复一次，之后约每 15 秒）
  tools.js       原生 DSH Agent 工具（13 个）、审批门控的发送/定时/日历写入与附件下载
  agent-context.js 内存中的按会话“当前选中项”存储，与 mail_current 共用
  config.js      多账号存储、旧配置迁移、FLASH_MAIL_* 覆盖
  cache.js       加密、容量受限的列表与正文磁盘缓存
  providers.js   服务商预设（Exchange EWS + IMAP/SMTP 服务商）
  mail.js        统一分发：按账号类型走 EWS 或 IMAP/SMTP
  ews.js         EWS SOAP 调用与 NTLM 握手（星标接口/筛选/文件夹冻结并返回 MAIL_UNSUPPORTED）
  imap.js        IMAP 读取、SMTP 发送、附件、邮件 ID、文件夹、星标标记与虚拟星标聚合
  ntlm.js        NTLMv2 Type 1/2/3 报文
  md4.js         NT 哈希需要的 MD4
  xml.js         极简、忽略命名空间前缀的 XML 解析器
  errors.js      稳定错误码与 HTTP 映射
  cli-i18n.js    CLI 字典与语言检测
  client.js      React 插槽面板：侧栏入口、键控主面板、连接状态点、加邮箱按钮、folder-scroll + 固定工具区、真实服务端文件夹标签/自定义标签、收信分裂按钮、可配置的未读角标轮询、自定义文件夹与文件夹管理、星标视图与星标按钮、本地草稿、定时发送视图、日历月视图/编辑器、带强调样式的原生 AI 侧栏、状态 store
public/
  mail-react.css 使用 DSH 语义 token/字体、响应式断点、文件夹/工具区布局、加邮箱/AI 强调样式与星标/连接控件的 React 插槽面板限定作用域样式
  index.html     旧版静态面板（demo 与旧测试）
  mail.css       旧版面板样式与设计 token
  i18n.js        旧版面板字典；共享键与 lib/client.js 保持一致
  mail.js        旧版面板运行时
locale/          插件元数据（标题、描述、详情路径）
detail/          插件详情文档（中英）
docs/            架构说明与双语截图
scripts/
  mail.mjs       CLI
  verify.mjs     发布前一致性自检
test/            Node 测试套件
```

插件只使用宿主公开扩展点：`webServer.register`（含 `auth` 策略）、`slots`、`locale`、`shellEnv`、`systemPrompt`；插槽面板通过宿主客户端模块加载器取得 React，没有前端构建步骤。

协议握手与模块边界见 [docs/zh-CN/architecture.md](./architecture.md)。

## 开发与测试

```bash
npm test          # Node 测试：EWS、NTLM、SOAP、IMAP 辅助、配置、接口、服务层、存储、通讯录/设置、未读轮询、文件夹、文件夹标签/自定义标签、手动收信、后台列表刷新/keepItems、星标邮件、UI token/连接状态点、加邮箱按钮/AI 强调样式、布局/工具区/CSS 括号、草稿、发送审计、定时/调度器、搜索、日历/ICS、Agent 工具、agent 上下文、React 面板、i18n、CLI
npm run verify    # 清单 / React 槽位与原生对话 / 面板资源 / 语言包 / 未读轮询 + 文件夹 + 文件夹标签 + 收信 + 后台刷新/keepItems + 星标邮件 + UI token + 加邮箱按钮/AI 强调样式 + 布局/工具区 + CSS 括号平衡 + 草稿 + 发送审计 + 定时 + 搜索 + 日历 + 工具模块 / 详情 / 图标 / 截图 / 依赖自检
npm run check     # 以上两项
npm pack --dry-run
```

没有账号时，仍可用任意静态服务器检查旧版静态面板（实时 React 面板由 DSH 宿主渲染）：

```text
http://127.0.0.1:8080/index.html?demo=1&lang=zh
http://127.0.0.1:8080/index.html?demo=1&lang=en
```

demo 模式不会接触真实邮箱。真实账号需要在 DSH 侧栏手动验证：初始化、账号切换、列表、阅读、自定义文件夹与文件夹管理、写信、本地草稿、定时发送（含启动恢复/待确认）、附件上传/下载、删除与语言切换。原生 AI 侧栏依赖 DSH 宿主提供对话服务；自动化测试覆盖槽位接线、会话生命周期、回退与上下文同步，对话界面本身由宿主渲染。

CI 在 Ubuntu、macOS、Windows 上跑 Node 22 与 24，并检查打包文件清单。

当前 Node 测试套件共有 372 个测试。附件 ZIP 覆盖包括独立解码的 CRC/长度校验、UTF-8 与路径安全命名、重名后缀、按实际字节数限制、取消、并发打包上限、各传输层一次取件、HTTP 错误/响应头契约以及面板单次请求/单次保存行为。日历覆盖包括事件校验与选择性更新、重复展开（DAILY/WEEKLY/MONTHLY/YEARLY，以及 INTERVAL/COUNT/UNTIL/BYDAY）、全天与定时发生实例、5000 事件与 2000 VEVENT 上限、`.ics` 导入/导出与 UID 去重、接口解析/错误映射、日历 Agent 工具与审批 fail-closed 行为，以及客户端网格/月视图/议程/编辑器/导入导出逻辑和字典规则。未读轮询覆盖包括设置 schema/迁移与 TTL 辅助、设置接口、客户端调度器（默认 5 分钟、自定义间隔与保存后立即重排、隐藏暂停/可见追赶、无焦点强制刷新且不发送 `refresh=1`、失败指数退避、间隔 0、定时器/监听器清理）以及设置对话框的校验/保存/字典规则。星标/UI 覆盖包括 IMAP `\Flagged` 摘要与星标设置/清除/无变化、可选文件夹排除、虚拟星标聚合/排序/筛选/分页、`/api/star` 与 `filter`/`folder=starred`、星标缓存失效、EWS 冻结/`MAIL_UNSUPPORTED` 行为、连接状态点状态、列表行/阅读区星标乐观更新与回滚、EWS 隐藏以及 DSH token/排版 CSS 规则。布局/导航覆盖包括样式表括号平衡与已闭合的平板媒体块、`folder-scroll` 与固定工具区（五个卡片、当前项高亮）的划分，以及阅读区底栏不再显示连接/协议状态。顶栏覆盖包括加邮箱按钮的顺序、title/ARIA 标签、加号图标、点击后打开添加邮箱向导、账号控件宽度上限，以及 AI 开关默认/悬停/打开状态的强调样式。收信覆盖包括 `POST /api/receive` 的默认/current/all 范围、非法 scope/方法错误/登录态、按账号强制刷新状态与列表缓存失效、失败隔离与旧缓存保留、收信分裂按钮/菜单/忙碌状态、单飞、当前状态/角标更新、不额外请求 `/api/status` 的强制列表重载、不切换账号/文件夹，以及当前/全部/部分/无邮箱/失败提示。文件夹标签覆盖包括已发送/草稿/已删除映射到真实服务端名称、收件箱/EWS/回退的本地化标签，以及重名自定义文件夹的弱化 `folders.customTag` 标签。切回/刷新覆盖包括：`loadList` 的 `keepItems` 在新邮件返回前保留当前行/总数并保持 `loading=false`；成功后替换（不重复拼接旧行）；失败时保留旧行且不进入只有错误的空状态；重新挂载后的 `scheduleRefreshCheck` 更新状态/角标并以 `refresh=1` 在后台刷新，同时旧行保持可见；普通重置加载在文件夹/筛选/搜索切换时仍会清空并显示骨架行。P0/P1 覆盖包括：IMAP 移动/删除/清空已删除的 UIDVALIDITY 校验与目标 id、EWS MoveItem/EmptyFolder、service/API 的 `/api/move`、`/api/empty-trash`、`/api/signature` 与 `/api/approval-audit`、账号级签名存储、`tools.js` 元数据-only 审批审计接线、列表复选框/行删除恢复、批量选择、批量已读未读与当前加载全部已读、软删除撤销与部分失败、永久删除/清空的危险确认、恢复后的未读数、实际文件夹移动弹窗、带每文件夹未读数的嵌套文件夹树、按当前邮件临时放行外部图片、自动/手动签名与干净基线脏状态、发送和定时的附件提醒，以及发信审计界面。缓存/预取覆盖包括：`cacheOnly` 未命中/命中均不触网、30 分钟 stale-while-revalidate 列表窗口与受控后台刷新、提高到 16 MB 后可缓存 9 MB 正文、正文预取单飞/去重/无已读副作用/失败恢复、带挂起文件夹与实时状态的缓存优先加载、客户端快照即时显示及后台刷新失败保留、下一封未读目标选择（选中行之后、回退首封未读、无未读、POP3）。日历与未读设置界面由这些自动化测试覆盖，不宣称已在 DSH 宿主中做实时视觉验证。 签名/设置覆盖包括 version 1 迁移、按账号的多签名集合与校验、HTML 清洗、默认映射校验与接口、旧纯文本保存兼容、签名所属邮箱切换不影响活跃账号、默认的新邮件/回复自动插入、写信签名菜单的切换/移除，以及 Tab 化设置动作。

内嵌字典为与 `public/i18n.js` 逐字节一致，保留了旧 UI 的共享键（例如 `star.*` 以及 `folders.connected`/`folders.protocol` 等旧账号状态卡标签）；当前面板不再渲染旧的给项目点 Star 弹窗或底部账号状态卡，新的连接/星标文案位于 `connection.*` 与 `starred.*`。

改包名时必须同步改三处：`package.json` 的 `name`、`lib/client.js` 里 `__ModuleLoader__.load` 的 `id`、`cordis.patch.yml` 中插件行的 `name`。

## 待完成事项

以下为已确定需要跟进的能力，不计入 1.1.0 的已实现范围：

- [ ] Exchange/EWS 发信附件：优先支持普通附件；内嵌图片另行评估。
- [ ] IMAP/SMTP 使用独立登录名：登录用户名不再固定为邮箱地址。
- [ ] 本地日历的时区/夏令时感知重复展开与 `EXDATE`/`RDATE`/`VTIMEZONE` 正确性；先保证时间计算正确，再评估 `VALARM` 提醒。
- [ ] IMAP IDLE / EWS 实时通知：降低收信与角标更新延迟。
- [ ] 并行收取全部邮箱：减少多账号场景下「收取全部邮箱」的等待时间。
- [ ] IMAP 星标索引与跨文件夹去重：降低虚拟「星标」文件夹的扫描成本并消除重复项。
- [x] Office、电子表格（xlsx 等）附件的应用内预览（复用宿主 officeKit 转 PDF；图片、文本与 PDF 已支持）。
- [ ] HEIC/TIFF 与压缩包附件的应用内预览。

## 尚未实现

- 编辑服务端「草稿」文件夹里的邮件：服务端草稿只读；只有写信时保存的本地草稿可编辑（不能导入或修改已有服务端草稿）。
- DSH 未运行时的定时发送：调度器运行在宿主进程里；过期条目会变成 `needs_confirm`，需要重新定时或取消回草稿。
- CLI 定时发送：定时发送只由面板和 `/api/scheduled*` 接口管理。
- 跨账号聚合与合并未读数。
- 共享邮箱与代理邮箱。
- 超出服务端文件夹列表、special-use 标记与常见名称回退范围的自定义文件夹映射。
- Exchange/EWS 上的文件夹管理：只支持只读列出 Inbox 子文件夹（`ewsfolder:` 键）并操作其中邮件（含移动），不支持新建、重命名、清空或删除文件夹。
- 面板中的嵌套文件夹创建：「管理文件夹」对话框只新建根级文件夹；HTTP 新建接口可传可选且已存在的 `parent` 路径。
- CLI 文件夹管理：新建/重命名/清空/删除仅在面板与 HTTP API 提供。
- HEIC/TIFF 与压缩包附件的内嵌预览：当前图片、纯文本、PDF 与 Office（Word/Excel/PowerPoint）可预览，其余保留下载。
- 外部日历同步（CalDAV、Exchange/EWS 日历、Google/Outlook）、邀请/RSVP 与提醒：本地日历只把事件保存在 `calendar.json`，绝不连接日历服务。
- 日历提醒（`VALARM`）：本地日历不会执行通知提醒。
- 在月视图表单中编辑重复规则、参与人或组织者：面板编辑器只覆盖标题、起止时间、全天、地点与描述；其他字段使用 HTTP API 或日历 Agent 工具。
- CLI 日历命令：本地日历由面板、HTTP API 与日历 Agent 工具管理。
- CLI 或 Agent 工具收信命令：手动收信只在面板与 `POST /api/receive` 提供；CLI 有 `status` 但没有 `receive` 命令，也不存在原生 `mail_receive` 工具。
- 自动创建文件夹：插件不会自行创建 IMAP 文件夹；唯一创建入口是显式「管理文件夹」操作。服务端预先存在的自定义文件夹（即使名称类似草稿）可以与映射的草稿文件夹并存，且无法仅从 IMAP 证明它由谁创建。
- Exchange/EWS 上的星标与虚拟星标文件夹：星标接口、`filter=starred`、`folder=starred` 返回 `MAIL_UNSUPPORTED`，`isStarred` 始终为 false，面板隐藏星标控件与导航项。
- Exchange/EWS 的正文搜索：`body` 筛选会返回 `MAIL_UNSUPPORTED`（IMAP 支持）。Exchange 搜索覆盖四个内置文件夹与已发现的 Inbox 子文件夹，不递归搜索更深层级。
- 单独的 AI 模型/API Key：面板内助手使用宿主自己的 DSH 对话与会话。原生 Agent 工具只在宿主提供 `tools` 与 `approval` 时注册。
- 窄屏下的邮件/AI 分栏视图：在 `max-width: 900px` 时助手侧栏占满宽度并隐藏邮件工作区，在 `max-width: 720px` 时文件夹侧栏也会隐藏。
- 底部工具区的导航历史或返回栈：该工具区只是本地草稿/定时发送/日历/通讯录视图的固定布局，不是额外的导航历史机制。
- 绕过用户审批的 Agent 操作：原生发送与定时写操作始终经过宿主审批，fail-closed。
- 防篡改或远程审计投递：发送审计是插件数据目录下的本地 JSON 文件，没有签名，也不会发送到远程日志服务；能写该数据目录的本地用户可以编辑或删除它。
- EWS/IMAP/SMTP 代理设置。

## 第三方组件

| 组件 | 许可证 | 用途 |
| --- | --- | --- |
| [imapflow](https://github.com/postalsys/imapflow) | MIT | IMAP 客户端 |
| [mailparser](https://github.com/nodemailer/mailparser) | MIT | MIME 解析与附件 |
| [nodemailer](https://github.com/nodemailer/nodemailer) | MIT | SMTP 发送 |
| [yazl](https://github.com/thejoshwolfe/yazl) | MIT | 附件下载的 ZIP 打包 |
| [pinyin-pro](https://github.com/zh-lx/pinyin-pro) | MIT | 通讯录拼音检索（纯 JS，无运行时依赖） |

这些包从 npm 安装、不随仓库分发。EWS、NTLMv2、MD4、SOAP 与两套面板都在本仓库实现；React 由 DSH 宿主客户端提供（不打包框架）。图标为原创。

## 许可证

Copyright (C) 2026 Martin；衍生修改部分 Copyright (C) 2026 本仓库维护者。

本衍生版本以 [GNU Affero General Public License v3.0 only](../../LICENSE)（`AGPL-3.0-only`）发布，与上游相同。你可以自由使用、修改和再分发；通过网站提供修改版时，必须同时以同一许可证提供对应源代码，且不提供任何担保。修改后的完整源码见 [本仓库](https://github.com/hiwujie/dsh-flash-mail)。

上游作者 Martin 另提供上游项目的商业授权选项（见 [onblog/dsh-exchange-mail](https://github.com/onblog/dsh-exchange-mail)）。本衍生版本不提供额外的商业授权；如无法遵守 AGPL，请直接联系上游作者。
