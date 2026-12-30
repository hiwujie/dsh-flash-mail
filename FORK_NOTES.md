# 二次开发说明（FORK_NOTES）

本仓库是 [onblog/dsh-exchange-mail](https://github.com/onblog/dsh-exchange-mail) 的二次开发衍生版本，现已全面更名为 **dsh-flash-mail**。

- 上游基线：`main` 分支 commit `fc62b35`（版本 `0.2.7`），完整历史已拉取。
- 许可证：`AGPL-3.0-only`，与上游一致，`LICENSE` 未改动。
- 原始版权：Martin（上游作者）；衍生修改部分版权归本仓库维护者。
- Git remote：`upstream` = `https://github.com/onblog/dsh-exchange-mail.git`；`origin` = `https://github.com/hiwujie/dsh-flash-mail.git`。
- v1.1.0 发布（2026-12-30）：本版本汇总 1.0.0 之后的改动——分类搜索（发件人/收件人/主题/全文/附件名 + 联系人建议）、`mail_send` 直接内联发信（保留审批与正文预览）、Office 附件应用内预览（经宿主 `officeKit` 转 PDF；按容器魔数识别真实格式，OLE/ZIP 自动映射，HTML/XML/RTF 伪装格式返回 `OFFICE_PREVIEW_NOT_OFFICE` 明确提示，且普通转换失败不再提示“启用宿主 Office 预览”）、EWS 发现型自定义文件夹、跨插件邮件引用与命令、面板内图片/文本/PDF 预览，以及已读状态、未读角标与列表缓存同步修复。测试 419 项通过，`verify ok`。
- 附件预览（2026-12-27）：复用现有需登录的 `/api/attachment` 取字节，在客户端用 Blob URL / 纯文本实现图片、纯文本与 PDF 的面板内预览，未新增 HTTP 路由。`attachmentPreviewKind` 定义类型白名单与上限（图片 20 MiB / PDF 25 MiB / 文本 2 MiB，显示前 200,000 字符并提示截断）；图片与 PDF 走 `<img>` / `<embed>` Blob URL，SVG 只在 `<img>` 静态图片上下文显示，文本只进 `<pre>` 且不解释 HTML；Office、xlsx 等电子表格、HEIC/TIFF、压缩包保持下载。关闭预览、切换邮件/文件夹/账号会释放 Blob URL；加载中关闭用 `AbortController` 取消并丢弃迟到字节。PDF 若无法内嵌（宿主或浏览器限制）只提示下载后用本机阅读器打开，没有引入 PDF.js 或 iframe。新增 `test/client-attachment-preview.test.mjs`，测试 392 项通过；文档、SECURITY、AGENTS 与 `scripts/verify.mjs` 同步。
- 2026-12-27 上游 0.2.9 移植与跨会话能力（开发中，未发布版本号）：
  - 对照了上游 `f97eab1`（0.2.9，未发 npm）与 `bd0e91b`（0.2.8，iframe 主题桥），**没有直接 merge**，而是按本 fork 的 service/API/React 结构手工移植 EWS 自定义文件夹与文件夹级列表缓存。上游 0.2.8 的主题桥只服务旧 iframe 静态页，本 fork 的 React 面板已经使用宿主 token，因此未引入 `host-theme.js`。
  - EWS 自定义文件夹：`FindFolder` 浅查 Inbox 子文件夹，`ewsfolder:` + base64url 编码模板 id；`FindItem` 与 `MoveItem` 接受 `t:FolderId`。`createFolder`/`renameFolder`/`deleteFolder`/`emptyFolder` 仍为 `MAIL_UNSUPPORTED`，客户端对 EWS 只显示只读自定义列表与隐藏「管理文件夹」。列表缓存条目新增 `folder`，`listCacheMatchesCounts` 只比较 inbox 计数；`invalidateListCache(accountId, { folders })` 支持定向失效，手动收信只处理 `inbox`/`starred`，发信仍保持账号级失效（原有测试与语义不变）。
  - 跨插件跳转：`dsh-flash-mail:jump` 采用 `window` 上可取消事件，detail 支持 `{ messageId }` 或 IMAP 风格的 `{ account, folder, uid, uidValidity, subject }`；先展示应用内确认框，确认后才校验账号/文件夹/uidValidity/主题并切换、预览。预览通过 `GET /api/message?...&preview=1&account=...`，服务层 `getMessage({ preview: true })` 跳过联系人自动收录，也不调用 `/api/read`，因此不标已读。未使用原生 `window.confirm`（仓库测试明确禁止），确认框用现有 `openDialog`。
  - 接入 DSH 0.4.0-rc.1 已有客户端扩展点：`inputTriggers.registerSource` 提供 `@mail`/`@邮件` 邮件引用芯片；`commandUi.register` 提供 `/mail`、`/mail-sync`、`/mail-pick`；`layout.selectPanel('dsh-flash-mail')` 用于从其他面板跳回邮箱。`package.json` 的 `dsh.client.inject` 增补 `@deepseek-ai/dsh-client-input-trigger` 与 `@deepseek-ai/dsh-client-commands`，但 `apply` 仍通过可选 `ctx.inject` 注册，缺失服务时静默降级。`<referenced_email>` 围栏会中和内容里的闭合标签、转义属性尖括号，并标注 untrusted。
  - 发信幂等放在 `lib/tools.js` 的模块级 `MAIL_SEND_CALL_CACHE`：键为 `sessionId+callId+draftId`，并发重试共享同一个 in-flight Promise，成功后重放原结果；拒绝/异常不缓存，重新走审批。仅进程内有效，重启后的重复调用会因草稿已被删除而失败而不是重发。
  - 通讯录引入 `pinyin-pro@3.29.5`（MIT，纯 JS，无传递依赖）做全拼/首字母检索；`listContacts` 增加 `offset`/`hasMore`，客户端每页 100 条并提供「加载更多」。`uses`/`firstSeenAt`/`lastSeenAt` 原本已在 `publicContact` 与手动编辑合并中保留，本轮只补测试确认。
  - `lib/tools.js` 的 `htmlToText` 重写为小型 tokenizer：保留链接、列表、引用块、简单表格（Markdown 管道表）与图片占位（`[image: alt]`），丢弃隐藏元素、常见签名容器（`gmail_signature` 等）和 1×1 追踪像素；仍保持既有实体解码与空白归一行为。
  - 设置多窗口冲突：因为服务端设置响应形状被大量测试按 `{autoCollectContacts, unreadPollMinutes}` 精确断言，本轮没有加 revision 字段，而是在客户端保存前用同一 `/api/settings` 重新读取被保存字段的基线；若另一端已改同字段则中止 POST、回滚乐观状态并保留输入，显示 `settings.conflict` 提示和重新加载按钮。请求 epoch（`counters.epoch/listEpoch/readEpoch/foldersSeq`）复核后沿用现有实现。
  - 测试从 374 项增至 387 项；新增 `test/client-jump.test.mjs`、`test/api-preview.test.mjs`，并扩充 EWS、列表缓存、联系人、工具、providers、设置冲突与客户端分页用例。
- 签名双空行、精简介绍与示意图（2026-12-25）：HTML 签名与正文之间的段前间距由 16px（一个空行）增至 32px（两个空行），纯文本签名改用三个换行即两个空行；同步测试、验证脚本与详细说明。README 中英文重写为更短的“亮点 / 安装 / 首次使用 / 隐私与安全 / 待完成事项 / 更多文档”结构，完整参考移至 `docs/en/usage.md`、`docs/zh-CN/usage.md`。新增中英文 UI 示意图 `docs/images/mailbox-demo-zh.png`、`mailbox-demo-en.png`，使用虚构账号 `demo@example.com` 与演示邮件，不含真实数据。
- 清理过期资料与待办（2026-12-25）：GitHub 上仍保留的 2026-12-18 四张旧截图展示的是静态面板时代（顶部标题、底部连接状态、旧阅读区），与当前 React 面板不符，因此移除 `docs/images/*.png`、`screenshots.json`、README 中对应图片引用以及 verify 的旧截图清单检查；同时清理 AGENTS 中“OAuth 已实现”的过期段落和截图交付要求，更新 bug 报告模板的版本示例，并把 GitHub Actions 的 `checkout`/`setup-node` 从 v4 升到 v7 以消除 Node 20 弃用告警。旧版 `public/index.html`、`public/mail.js`、`public/mail.css`、`public/i18n.js` 仍是明确保留的静态 demo/旧测试资产，未在本次一并删除；设计稿与历史记录（`docs/zh-CN/quick-compose-panel-design.md`、本文件早期条目、CHANGELOG 历史版本）继续保留作历史依据。新增「待完成事项 / Planned work」：Exchange/EWS 发信附件、独立 IMAP/SMTP 登录名、日历时区与重复事件正确性、IMAP IDLE / EWS 实时通知、并行收信、IMAP 星标索引及跨文件夹去重。
- 签名文字颜色与写信间距（2026-12-25）：签名字体颜色不再弹出十六进制输入框，改为 10 个常用色块 + 原生系统取色器；色块支持键盘、双语标签和当前颜色标记，自定义色值仍只接受 `#rrggbb` 并通过原有 `foreColor` 应用。写信时的签名块自带 16px 段前间距并写入发出 HTML；同时修正生成的签名块与“插入签名”菜单共用 `.compose-signature` 导致被设为 inline-flex 的冲突，旧草稿在编辑器中也按块级显示。移除手工插入时额外拼的 `<p><br></p>`，纯文本自动/手工签名即使正文起初为空也保留空行。新增颜色应用交互与间距断言。
- 移除邮箱 OAuth2（2026-12-25）：依据“不再支持 OAuth2”的决定，完整删除 `lib/oauth.js`、三个 `/api/oauth/*` 路由、令牌注入、XOAUTH2 认证分支、设置页客户端 ID/密钥与授权流程、轮询样式及 `oauth4webapi` 依赖；保留密码/应用专用密码、IMAP、POP3 与 EWS。Gmail/Outlook 设置页现在先显示常驻限制提示：Gmail 不支持 OAuth，仅能在账号策略允许时使用应用专用密码（需两步验证，不能用日常 Google 密码）；Outlook 仅当组织仍允许 Exchange Online 密码或应用专用密码并开启 IMAP/SMTP 时可用，个人 Outlook.com 通常无法连接。旧 OAuth 账号迁移为未配置的 `removedAuth: 'oauth2'` 并保留在账号列表中提示用户重新输入密码或删除，不自动降级为密码登录；旧客户端 ID、密钥、未用密码与 `data/oauth-tokens.json` 在升级时清理。下方 2026-12-23 的 OAuth2 实现记录只作历史，不再代表当前能力。
- 缓存优先首屏与下一封未读预取（2026-12-23）：对比了本机另外三个邮箱插件（`dsh-email` 的会话内详情缓存/60 秒文件夹缓存、`dsh-email-plugin` 的 SQLite 全量镜像 + UIDVALIDITY 游标 + IDLE、上游 `dsh-exchange-mail` 的加密列表/正文磁盘缓存）及 Mailspring-Sync、Thunderbird/Gloda 等方案，决定沿用现有加密磁盘缓存而不引入 SQLite/Python/IDLE。新增 `GET /api/unread?cacheOnly=1`，不触网、不写缓存，未命中返回 `{ok,cached:false}`；启动时先渲染缓存状态与列表，实时状态/文件夹/签名全部后台加载，实时计数变化才以 `keepItems` 刷新。列表 30 秒新鲜、最长 30 分钟 stale-while-revalidate；正文上限提升为单封 16 MB、内存 64 MB。渲染进程增加最近打开邮件 LRU（12 封/16 MB），再次打开立即显示快照，同时后台 `/api/message` 刷新，刷新失败保留快照。新增 `POST /api/message/prefetch`（同账号+id 单飞、不返回正文、不标记已读/不修改标记/不收集联系人），列表稳定约 1 秒后只预取已加载列表里“选中行之后的第一封未读”，没有则回退第一封未读；POP3、无未读、隐藏页面不预取，附件与整箱永不自动预取。测试 348 项通过且 verify ok。

- 设置 Tab 与多签名管理（2026-12-23）：邮箱设置改为左侧纵向 Tab（账号管理/签名管理/其他），窄屏改为顶部横向 Tab；设置面板使用 DSH 语义 token，不引入原生 select/弹窗。账号管理列出所有已配置邮箱并保留修改/添加；其他保留自动收录联系人与未读角标检查间隔。每个邮箱独立的 version-2 签名集合存于 `data/signatures.json`（`GET /api/signatures`、`POST /api/signatures/save`，旧 `/api/signature` 兼容），v1 纯文本迁移为单签名并只设新邮件默认。签名管理含「签名所属邮箱」选择器（只切设置对象，不切当前账号）、新建/删除/重命名/还原/保存、命名列表、富文本编辑器（字体/字号/颜色、B/I/U、项目符号/编号、对齐、链接、HTML 源码）和按邮箱的「新邮件」「回复/转发」默认映射；未保存切换邮箱或关闭设置会确认。写信：新邮件用 compose 默认，回复/转发用 reply 默认，草稿及 skipSignature 不自动插入；工具栏「签名」改为当前发件邮箱的签名菜单 +「不插入」，切换会替换旧签名块而不堆叠。测试 352 项通过且 verify ok。

- Foxmail 风格地址栏（2026-12-23）：写邮件地址区改为收件人、抄送两行常显，移除“抄送 | 密送”文字链和旧的常驻分别发送行；抄送行右侧新增独立箭头按钮，点击展开/收起密送行与“群发单显”复选框（原 separate 字段，文案说明每个收件人单独收到且不可与定时发送同时使用）。预填密送、打开带 separate 的草稿或勾选群发单显时自动展开；密送有内容或群发单显启用时箭头锁定，避免隐藏活动设置。地址胶囊、通讯录选择、校验、回复全部预填 Cc、Bcc 隐藏头与定时互斥均保持不变。当前 339 项测试通过且 verify ok。

- Foxmail 风格阅读区与列表 hover（2026-12-23）：附件仍固定在表头下方、正文上方；移除“附件 N 个”标题行；仅图标的一键下载按钮加大为 40px（箭头 20px），放在附件栏最左侧、附件卡片列表之前并排（title/aria-label 为“一键下载全部X个附件”，下载中显示 spinner，下载逻辑与逐项状态不变）；附件卡片保留文件类型徽标、可读类型名称和两行文件名。移除阅读区底部按钮栏：星标紧跟主题右侧；头部右侧依次为转发、回复、全部回复和 `⋯` 更多菜单（含标为已读/未读、标记垃圾邮件、移动到文件夹、已删除中的恢复及删除；POP3 隐藏状态/移动/删除/更多）；日期不再含“发给我”，发件人行使用邮箱哈希头像色并保留独立收件人/抄送/密送行与展开控制。有附件时 readerhead 无底边，由附件栏底边统一分隔。邮件列表不再显示 hover 回复/转发小图标条，仅 hover/focus/触屏在最右独立列显示删除按钮；右键（或 Shift+F10/菜单键）打开自定义 `.row-context-menu`：回复、回复全部、转发、已读/未读、星标、标记垃圾邮件、移动、恢复、删除；滚动/Esc/外部点击关闭。测试 339 项通过且 verify ok。


- 附件按钮文案与邮箱工作区（2026-12-23）：附件栏头部简化为一个按钮，文字“一键下载全部{count}个附件”（英文 Download all {count} attachment(s)），去掉单独“附件 N 个”与“点击下载”；样式改为左对齐紧凑按钮。AI 会话按邮箱建立 DSH 工作区：`lib/workspace.js` 在 `<FLASH_MAIL_HOME>/workspaces/<邮箱地址>` 建目录并返回路径/标题，`GET /api/workspace` 暴露给客户端，客户端通过 `workspaces.create({path})` 注册并 `rename` 为邮箱地址，`ensureAssistantSession`/回退发送/AI 引导都传该 workspaceId；只有属于该工作区的旧会话才复用，旧的未分组会话因 DSH 公开客户端 API 无法迁移而不再复用，后续新会话进入邮箱工作区。新增 `test/mail-workspace.test.mjs` 与 client-chat 工作区测试；当前 338 项测试通过且 verify ok。

- 附件栏固定（2026-12-23）：附件从 `.readerbody` 末尾移到 `.readerhead` 下方、正文上方的固定附件栏；正文独立滚动，长邮件无需滚到底。附件栏头部显示“附件 N 个”和“一键下载全部”（不再显示“点击下载”），列表为自适应网格并在 `min(230px,40vh)` 内滚动，适合附件较多场景；每项仍可单独下载。一键下载逐个复用现有 `/api/attachment` 下载接口、汇总已发起/失败数量，过程中禁用按钮。新增 `test/client-attachments.test.mjs`；当前 335 项测试通过且 verify ok。

- 顶栏布局（2026-12-23）：按使用习惯去掉品牌区的“邮件”文字，仅保留图标；收信（含下拉菜单）和写邮件移到账号 `+` 按钮右侧；右侧保留搜索、通讯录、设置与 AI。AI 按钮文案改为“AI协助”（英文 AI Assist），无障碍 open/close 标签不变；阅读态仍保持回复唯一主按钮。新增 DOM 顺序与文案测试，当前 333 项测试通过且 verify ok。

- UI 优化（2026-12-23）：正文 `.readerbody .mailbody` 限宽 680px 居中、14px/1.75、段间距 16px；单 `sanitizeHtml` DOM 路径清理空 div/p、折叠超过 2 个连续 `<br>`，`small/font` 继承正文字号。收信降级为次级按钮；阅读态写邮件降级，回复是唯一实心主按钮。底栏增加 spacer、删除左侧 16px 间距，保留 15 秒撤销和危险确认。无摘要列表行压缩；全部已读加可见文字；加载完隐藏底栏；搜索宽 clamp(300px,26vw,380px)，工具区可收缩滚动、文件夹区 min-height 72px；列表/详情分隔加强。仅在 IMAP 找到 Junk/Spam 文件夹时显示“标记为垃圾邮件”，复用移动接口和专门 toast；POP3/EWS/无垃圾文件夹隐藏。未做发件人可信度或钓鱼举报。当前 332 项测试通过且 verify ok。

- 2026-12-22 手动收信与真实文件夹标签：新增受 `/api/` 登录态保护的 `POST /api/receive` 与 `service.receive`（`current`/`all`，逐个账号强制刷新收件箱状态、成功后失效该账号列表缓存、按账号隔离失败；不切换当前账号/文件夹，不改已读/发送/删除），面板邮件视图用收信分裂按钮替换刷新图标（主按钮收当前邮箱，菜单可收全部邮箱；非邮件视图保留刷新）；新增 `test/api-receive.test.mjs` 与 `test/client-receive.test.mjs`，该里程碑 283 个测试通过且 `verify ok`。内置已发送/草稿/已删除显示服务器实际显示名，重名自定义文件夹追加 `folders.customTag` 标签；插件从不自动创建文件夹（只有显式「管理文件夹」会创建），预先存在的自定义文件夹与映射草稿文件夹可以并存，其来源无法仅从 IMAP 证明。文档/API 测试与 `scripts/verify.mjs` 同步更新，详见 `CHANGELOG.md` 的 Unreleased 小节。

- 2026-12-22 切回邮箱不再空白刷新：`loadList` 新增默认关闭的 `keepItems`；带重置且已有邮件行时保留 `items`/`total`/`hasMore`、`loading=false` 并清除 `listError`，成功后用新一页替换（不拼接旧行），失败时保留旧行；文件夹/筛选/搜索等普通重置仍清空并显示骨架行。`refreshIfMailboxChanged`（重新挂载的 `scheduleRefreshCheck`）在计数变化时先更新状态/角标，再以 `keepItems` + `refresh=1` 后台刷新；`receiveMail`/`refreshMailbox` 使用 `keepItems`，`reloadMailbox` 转发标志；`boot` 用 `Promise.all([reloadMailbox(), loadFolders()])` 并行加载首个邮箱与文件夹。当前测试套件 287 个测试通过且 `verify ok`，`scripts/verify.mjs` 增加 keepItems 保留/替换/失败语义与接线检查；文档同步更新，详见 `CHANGELOG.md` 的 Unreleased 小节。

- 2026-12-22 快捷写邮件 / 回复面板（P0–P2，按 `docs/zh-CN/quick-compose-panel-design.md` 实现）：新写/回复/回复全部/转发默认 HTML（仅纯文本的草稿仍以纯文本打开），HTML 工具栏的 `⋯ 更多` 提供纯文本/HTML 切换并在有内容时弹出应用内二次确认；收件人/抄送/密送改为地址胶囊（`composerRecipients` 保存 `tokens`/`input`/`error`，与 `composerDraft` 的字符串保持同步），支持分隔符/粘贴/Enter/Tab/失焦提交、Backspace 删除、联系人提示选中转胶囊、50 地址上限、非法/重复内联错误与 `aria-invalid`/`role="alert"`；Cc/Bcc 默认收起、预填自动展开、可收起并显示数量摘要；每个字段的 `+` 打开应用内通讯录多选弹窗（沿用 `GET /api/contacts?q=&limit=`，180ms 防抖、搜索/多选/已添加禁用/加载、空、无结果、失败重试，确认追加到目标字段，Esc 只关闭弹窗）。回复/回复全部/转发由 `buildReplyPrefill` 与 `buildComposerQuote` 统一构建（阅读区底栏与新增的列表行快捷操作共用），带默认展开可折叠的引用块；HTML 引用先经 `sanitizeQuoteHtml`（复用 `sanitizeHtml`，再移除脚本/样式/表单/iframe/远程图片/`cid:` 及非 http(s)/mailto 链接）后只通过唯一的 `FormattedBody` 渲染，纯文本模式不解析 HTML；折叠不影响发送/保存时拼入 `text`/`html`，重新打开的草稿按普通正文显示，转发不自动带原附件。底栏改为单行分区 `[发送] │ [时钟图标] [ⓘ] … [保存草稿] [取消]`，窄屏按组换行；发件人改为标题下方次级文字，去掉 pill/圆点；新增内联状态/错误区、发送/保存/定时 busy 状态与 `Ctrl/⌘+Enter`（输入法组合态、对话框、选择器、菜单打开时不触发）。右侧时钟打开应用内定时浮层（10 分钟后/1 小时后/明天 09:00/自定义 `datetime-local`、本地时区与 30 秒–一年范围提示、内联校验、确认/取消/Esc/外部点击与焦点返回），提交仍走现有 `performComposerSchedule`/服务端校验。×、取消、遮罩、Esc 统一走 `requestCloseComposer`：空白或未修改直接关闭；有未保存内容先自动保存成功再关闭并提示；非法收件人或保存失败保持面板打开并提供重试保存/放弃编辑（应用内确认，不删已有草稿）/继续编辑。列表行新增回复/回复全部/转发快捷按钮（hover 或键盘 `focus-within` 显示，触屏/窄屏常显；`stopPropagation`，不选中邮件、不标已读，行内 loading/禁用，失败 toast 且不打开半成品）。整个写信面板支持拖入附件（dragenter/leave 计数收敛、覆盖提示、busy 时拒绝），单文件 25 MB、20 个附件与合计 25 MB 超限显示附件区内联错误并保留有效项。新增 11 项测试（`test/client-compose-quick.test.mjs`），旧草稿/定时测试适配默认 HTML、引用对象与新浮层；当前 298 项测试通过且 `verify ok`，`scripts/verify.mjs` 已加入快捷面板检查，详见 `CHANGELOG.md` 的 Unreleased 小节。

- 2026-12-22 邮箱能力 P0–P1：邮件列表行新增选择复选框、hover/focus 可见的删除按钮（触屏/窄屏常显）和“已删除”中的恢复按钮，点击停止冒泡、不打开邮件、不标已读；列表头有全选、当前已加载邮件全部已读和“已删除”文件夹专用的“清空已删除”，选中后出现批量工具栏（标已读/标未读/恢复/移动到…/删除/取消选择）。普通文件夹删除为移入“已删除”并显示 15 秒撤销条（仅 IMAP 返回目标 UID/UIDVALIDITY 时有撤销 ID；EWS 不提供撤销），批量/单封永久删除与一键清空均为危险确认；新增 `POST /api/move`、`POST /api/empty-trash`，`/api/delete` 返回移动后的目标 id，`lib/imap.js` 新增 `moveMessageWithClient` / `deleteMessageWithClient` / `emptyTrashWithClient`（校验账号与 UIDVALIDITY、移动前解析目标路径、读锁保护），`lib/ews.js` 新增 `MoveItem` 与 `EmptyFolder HardDelete`，`lib/service.js`/`lib/mail.js` 补齐转发、缓存失效与未读缓存失效。IMAP 文件夹列表新增内置 key 与每文件夹 `unreadCount`/`totalCount`（STATUS 失败不隐藏文件夹），侧栏嵌套自定义文件夹改为缩进可展开/收起的树并显示每文件夹未读数；EWS 仍只提供内置文件夹与收件箱未读数。阅读区默认拦截外部图片：唯一的 `sanitizeHtml` 将远程 `img src` 移入不加载的 `data-dsh-remote-src`，`FormattedBody` 显示“已拦截外部图片”提示与当前邮件临时“加载外部图片”按钮，切换到其他邮件/返回列表会重置；内嵌 data/cid 图片不受影响。P1 体验：新增账号级纯文本签名（`lib/signatures.js`、`data/signatures.json`、`GET/POST /api/signature`、设置面板编辑器与工具栏“签名”按钮），写新邮件自动带入且仅带签名不算未保存修改（空白关闭不生成草稿），回复/转发不自动带入、手动插入并防重复，纯文本/HTML 模式均支持，重新打开草稿不重复追加；发送/定时前若用户正文提到附件（排除引用与签名，忽略“无附件”等否定表达）但附件/上传队列为空，内联 `role="alert"` 提示“返回添加附件 / 仍然发送（或仍然定时发送）”，未选择前不保存不发送；新增“发信审计”工具区视图同时展示 `/api/send-audit` 与新的元数据-only `/api/approval-audit`（`lib/approval-audit.js`，`tools.js` 的 `requestApproval` 最佳努力记录工具名/结果/是否允许/截断摘要，不存正文、密码或附件字节）。新增 `test/mail-actions.test.mjs` 与 `test/client-mail-p0-p1.test.mjs`，当前 315 项测试通过且 `verify ok`；文档与 `scripts/verify.mjs` 同步更新，详见 `CHANGELOG.md` 的 Unreleased 小节。

- 2026-12-23 P2 第一批（体验增强）：联系人新增可选分组、公司、职位、电话字段，贯穿 `lib/contacts.js` 规范化/搜索、`/api/contacts/save`、`mail_contacts` 工具、通讯录列表、编辑表单与分组筛选条；旧联系人和省略字段更新保持兼容。写信面板新增 `separate` 分别发送：To/Cc/Bcc 去重后的每个收件人单独发送，仅自己出现在 To，Cc/Bcc 为空；每个收件人一次 metadata-only 发信审计；部分失败时原草稿只保留失败收件人（保留正文/附件/separate）、面板保留打开并提示失败地址/错误，重试只发失败项；全部成功删除草稿；服务端与 UI 均拒绝分别发送 + 定时发送（定时按钮禁用并应用内提示）。HTML 写信工具栏新增“源码/返回富文本”，文本域编辑 `composerDraft.html`，切回富文本保留内容，脏基线包含源码/分别发送开关，发送仍走原净化与唯一 `dangerouslySetInnerHTML` 路径。`MailPanel` 复用现有可配置未读检查间隔，在邮件视图可见时定时调用 `refreshIfMailboxChanged()`（仅在计数变化时以 keepItems 刷新列表），隐藏时暂停，保留手动收信与静默角标轮询；AI 侧栏加入三条轻量引导（总结当前邮件/提取待办/起草回复），原生对话会发起带引导词的主 AI 会话，回退界面填入 `chatDraft`，不新增摘要后端。新增 `test/p2-experience.test.mjs` 与 `test/client-p2-experience.test.mjs`，当前 323 项测试通过且 `verify ok`。另已实现 P2-17：POP3 只读收件箱（`node-pop3` + `mailparser`，隐式 TLS、UIDL 绑定账号、支持列表/阅读/附件、搜索扫描有界，不发送 DELE，不支持已读/星标/文件夹/移动/删除/清空；相应 UI 控件隐藏或禁用）；Gmail/Outlook OAuth2（`oauth4webapi`，授权码 + PKCE + loopback，refresh 单飞与轮换，token 存 `data/oauth-tokens.json` 0600/0700，IMAP/SMTP XOAUTH2，不使用 Graph）；新增 `lib/pop3.js`、`lib/oauth.js`、`/api/oauth/*`、设置页协议/登录方式切换与授权按钮、`THIRD_PARTY_NOTICES.md` 和 `test/p2-pop3-oauth.test.mjs`。真实 Gmail/Outlook 授权未实测（需用户自备 OAuth client）；当前 330 项测试通过且 verify ok。

## 当前包名与全部标识（2026-12-21 已改名）

| 项目 | 当前值 |
| --- | --- |
| npm 包名 / DSH 插件 id | `dsh-flash-mail` |
| GitHub 仓库 | `https://github.com/hiwujie/dsh-flash-mail` |
| 插件行 id 与 name（`cordis.patch.yml`） | `dsh-flash-mail` |
| 客户端模块 id / slot key / NS | `dsh-flash-mail` |
| 路由前缀 | `/dsh-flash-mail`（面板资源 `/dsh-flash-mail/panel/`，API `/dsh-flash-mail/api/*`） |
| 配置、缓存与数据目录 | `~/.dsh-flash-mail`（`config.json`、`cache/`、`cache.key`、`data/`） |
| CLI 命令名 / `bin` 键 | `dsh-flash-mail` |
| 环境变量（用户设置） | `FLASH_MAIL_HOME`、`FLASH_MAIL_ENDPOINT`、`FLASH_MAIL_USERNAME`、`FLASH_MAIL_PASSWORD`、`FLASH_MAIL_DOMAIN`、`FLASH_MAIL_EMAIL`、`FLASH_MAIL_DISPLAY_NAME`、`FLASH_MAIL_INSECURE_TLS` |
| 环境变量（宿主注册） | `DSH_FLASH_MAIL_CLI`、`DSH_FLASH_MAIL_CONFIG` |
| 面板界面 | React slot 面板（`main` key `dsh-flash-mail`，含内嵌原生对话子槽 `mail.agent.host` / `mail.agent.conversation`），样式表 `/dsh-flash-mail/panel/mail-react.css` |
| 样式表元素 id / 图标 SVG 前缀 | `dsh-flash-mail-panel-css` / `dsh-flash-mail-icon-` |

### 与上游的关系

- 所有插件 id、路由、配置目录、CLI 名与内部标识均已与上游区分，**本 fork 可以与上游 `dsh-exchange-mail` 插件同时启用**（侧栏会出现两个「邮件」入口，各自使用独立的配置与未读状态）。
- 上游的 `~/.dsh-exchange-mail` 配置目录不会被读取；如需复用已有账号，把其中的 `config.json` 复制到 `~/.dsh-flash-mail/config.json`（保持 0600 权限），或在面板里重新初始化。
- 未改名的部分：provider 值（`exchange` 等）、EWS/IMAP 协议实现与功能逻辑。
- 已改名的源文件顶部保留原始版权与修改日期说明。
- 2026-12-21 后续开发：新增 `lib/service.js` 服务层、`lib/store.js` 本地 JSON 存储、`lib/contacts.js` 通讯录/设置、`lib/drafts.js` 本地草稿、`lib/send-audit.js` 外发邮件审计日志（`data/send-audit.json`，只含元数据，最新 5000 条）、`lib/scheduled.js` 定时队列、`lib/scheduler.js` 周期调度器（运行在宿主进程内，约每 15 秒检查，启动只做恢复、不会自动重发）、`lib/search.js` 结构化搜索、`lib/tools.js` 原生 Agent 工具与 `lib/agent-context.js` 会话选中项上下文；面板从 iframe 迁移为 React slot 组件（无构建），并新增基于宿主原生对话槽位的内嵌 AI 侧栏，旧的 `public/index.html` + `public/mail.js` 仅保留作静态 demo。`~/.dsh-flash-mail/data/` 存放草稿与草稿附件（`drafts.json`、`draft-attachments/<草稿ID>/<附件ID>`）、定时条目与附件快照（`scheduled.json`、`scheduled-attachments/<条目ID>/<附件ID>`）、发送审计日志（`send-audit.json`）、Agent 附件下载（`downloads/`）、通讯录（`contacts.json`）与设置（`settings.json`），后续阶段继续复用该目录。CLI 的 `send` 新增 `--bcc` 与可重复的 `--attach <文件>`；发信附件只支持 IMAP/SMTP，Exchange/EWS 会在发请求前拒绝。`package.json` 的 `dsh.client.inject` 增补了原生对话/会话/工作区等 Host 客户端包。P5a 又加入 IMAP 自定义文件夹与文件夹管理（`lib/imap.js` 的文件夹列表/校验/新建/重命名/清空/删除，`/api/folders*`，侧栏自定义文件夹与「管理文件夹」；INBOX/系统文件夹受保护，Exchange/EWS 返回 `MAIL_UNSUPPORTED`）。P6a 加入本地日历（`lib/calendar.js` + `lib/ics.js`，`data/calendar.json` 单份本地存储，月视图/编辑器、`.ics` 导入导出、UTC 重复展开与四个 `calendar_*` Agent 工具；不支持外部同步/时区感知重复/EXDATE 等）。未读角标轮询改为默认 5 分钟、可在「邮箱设置」通过 `settings.json` 的 `unreadPollMinutes` 配置 0–1440 分钟（0 关闭），隐藏时暂停、失败指数退避、无焦点强制刷新；轮询成功只更新角标而不重新加载列表，服务端未读缓存 TTL 跟随配置间隔。详见 `CHANGELOG.md` 的 Unreleased 小节。

- 2026-12-22 UI 配色/字体/状态点与星标邮件：`public/mail-react.css` 改用宿主的 DSH 语义 token（`--dsw-alias-*`）、字体（`--dsw-font-family`/`--dsw-font-mono`）与 13/12/11/14/16 px 字号层级，移除自带配色、`data-theme`、`themeStore` 与主题监听；顶栏账号切换按钮最左侧新增连接状态圆点（已连接绿、已配置但断开/状态失败红、未配置/加载中/未知灰，带本地化无障碍标签）。旧的项目 Star 快捷入口/GitHub URL、底部账号状态卡、品牌副标题与通用 `openUrl` 对话框已移除。IMAP 新增 `\Flagged` 星标：`POST /api/star`、`GET /api/messages?filter=starred`/`folder=starred`、可选择的虚拟星标文件夹（排除垃圾邮件/已删除/Noselect/All/Flagged，草稿与自定义文件夹参与；按收件时间排序，跨文件夹重复不合并，大账号较慢）、`mail_search` 的 `folder`/`filter` `starred`（没有 `mail_star` 工具），以及面板的星标导航、列表行/阅读区星标按钮与乐观回滚；Exchange/EWS 保持冻结并返回 `MAIL_UNSUPPORTED`。详见 `CHANGELOG.md` 的 Unreleased 小节。
- 2026-12-22 布局修复与底部工具区：修复 `public/mail-react.css` 中 `@media(max-width:1180px)` 缺失的闭合括号，恢复桌面宽度下账号按钮/头像/连接点、助手侧栏与星标控件样式；新增样式表括号平衡与平板媒体块闭合回归测试，`scripts/verify.mjs` 也检查括号与断点。阅读区底栏不再显示连接/协议状态 pill 与提示，只保留回复/回复全部/转发/删除。左侧栏分为顶部可滚动 `.folder-scroll`（收件箱/已发送/草稿/已删除/星标邮件、自定义文件夹、管理文件夹）和左下角固定 `.utility-dock`（工具标题 `folders.tools`、2×2 `.utility-grid`，本地草稿/定时发送/日历/通讯录四张 `.utility-tile` 卡片与当前项高亮）；这四个视图不再是文件夹 navitem。详见 `CHANGELOG.md` 的 Unreleased 小节。

- 2026-12-22 顶栏加邮箱按钮与 AI 强调样式：账号区域改为 `.accountswitch` → `.account-controls`，账号标签右侧新增可见的 `.iconbtn.account-add` 加号按钮（`plus` 图标、`account.add` 的 title/aria-label，点击关闭菜单并调用 `showSetup({}, { mode: 'add' })`，打开与账号菜单「添加邮箱」相同的向导；账号区域最大宽度 268 px，1180 px 及以下 230 px）。顶栏 AI 开关默认就使用 `--dsw-alias-state-business-primary` 做文字/边框/浅色背景与图标强调，悬停和打开状态更强。对应模型/标签测试与 CSS 检查加入 `client-star` 与 `scripts/verify.mjs`。详见 `CHANGELOG.md` 的 Unreleased 小节。

### 再次改名

`npm run rename -- --name <新包名> --repo https://github.com/<用户>/<新仓库>` 只负责替换包名与仓库引用（`package.json`、`package-lock.json`、`cordis.patch.yml` 的 name、模块 id、README/docs/测试等），**不会**自动改路由前缀、配置目录、CLI 名、环境变量与内部槽位等运行时标识；若包名变化，需要一并手动替换 `dsh-flash-mail` 相关标识并重跑 `npm run check`。脚本从当前 `package.json` 读取旧包名与旧仓库地址。

## 本地开发与验证

```bash
npm ci
npm test            # Node 测试：EWS、NTLM、SOAP、IMAP、配置、接口、i18n、CLI 等
npm run verify      # 清单、许可证、locale、README、图标、打包元数据检查
npm run check       # 以上两步
npm pack --dry-run  # 确认实际打包文件
```

开发期可以不发布：`npm pack` 后把本地目录或压缩包挂进 DSH 验证。本机 desktop profile 里现在装的是上游 `dsh-exchange-mail`；本 fork 已改用独立标识，可同时安装测试（不想保留两个「邮件」入口时停用上游即可）。

## 发布（Trusted Publishing / OIDC）

`dsh-flash-mail@0.3.0` 已于 2026-12-21 发布到 npm；Trusted Publishing 已配置（npm 包 → Trusted Publisher：GitHub Actions，仓库 `hiwujie/dsh-flash-mail`，workflow 文件 `publish.yml`，允许 publish）。以后发版走 GitHub Actions 的 OIDC 发布，不需要 `NPM_TOKEN`：

1. 修改 `package.json` 的 `version` 与 `CHANGELOG.md`（当前 `1.1.0`），`npm run check` 确认通过。
2. 提交并推送 `main`。
3. 打 tag 并推送：`git tag vX.Y.Z && git push origin main --tags`。
4. 在 GitHub 创建并发布对应的 Release（tag 选 `vX.Y.Z`）。`.github/workflows/publish.yml` 会校验 tag 与 `package.json` 版本一致，然后 `npm ci` + `npm publish`（OIDC 换取发布权限，自动生成 provenance）。
5. 也可在 GitHub Actions 页面手动 `workflow_dispatch` 发布，但目标版本必须尚未发布过。
6. 发布后确认：`npm view dsh-flash-mail version`。

注意事项：

- 只有首次发布必须手动过 2FA；`dsh-flash-mail@0.3.0` 已完成首发布，OIDC 已实测可用（用已存在的 0.3.0 触发 `workflow_dispatch`，认证通过、仅因版本已存在而失败）。
- `npm trust` 配置操作要求交互式 2FA，带 bypass 2FA 的 granular token 不能操作 trust API。
- 本地 npm 凭据只保存在个人环境，不要写入仓库或文档；本地手动 `npm publish` 需要交互式 2FA，CI 发布统一走 Trusted Publishing。
- bypass-2FA granular token 直接发布从 2027-01 起停止支持，长期使用 Trusted Publishing。

发布前检查（每次发版都应满足）：

- [ ] 包名 `dsh-flash-mail` 与仓库 `hiwujie/dsh-flash-mail` 在 `package.json`、`cordis.patch.yml`、README 与文档中一致；三处插件 id 同步。
- [ ] 两份 README 的安装命令、截图地址、仓库链接指向本仓库，且**保留**上游署名链接和 fork 说明。
- [ ] `LICENSE` 未改动、`license` 字段仍是 `AGPL-3.0-only`；给继续修改的源文件补上带日期的修改说明。
- [ ] `npm run check`、`npm pack --dry-run` 全绿；未新增 install 脚本（`verify` 会拒绝）。
- [ ] 发布后保持完整对应源码可获取（AGPL 的要求）；通过网站提供修改版时还要向用户提供源码地址。
- [ ] 不要改为闭源或添加禁止商用等额外限制。上游作者 Martin 的商业授权只覆盖上游项目；本 fork 无权授予商业授权，需要闭源请直接联系上游作者。

## 本次初始化修改（2026-12-21）

- 从 `onblog/dsh-exchange-mail` 克隆（完整历史，上游基线 `fc62b35`）；`upstream` 保留上游 remote，`origin` 指向 `https://github.com/hiwujie/dsh-flash-mail.git`。
- npm 包名、插件 id 改为 `dsh-flash-mail`；GitHub 仓库由 `hiwujie/dsh-exchange-mail` 改名为 `hiwujie/dsh-flash-mail`；`package.json` 元数据同步。
- 内部标识全部改名：路由前缀 `/dsh-flash-mail`、配置目录 `~/.dsh-flash-mail`、CLI `dsh-flash-mail`、环境变量 `FLASH_MAIL_*` / `DSH_FLASH_MAIL_*`、槽位 key、消息 source、iframe id、effect/locale 名称、IMAP clientInfo、图标 SVG id。
- `scripts/verify.mjs` 允许 scoped/未 scoped 包名与 fork 仓库地址，强制两份 README 保留新包名和上游署名链接，`cordis.patch.yml` 校验兼容带引号 YAML 值。
- 新增 `scripts/rename.mjs`（包名/仓库引用替换）；`README*.md` 新增衍生版本声明、许可证署名与共存说明；`detail/`、`docs/`、`locale/en.json`、`SECURITY.md`、`AGENTS.md`、`CHANGELOG.md` 同步更新。
- 发布 `dsh-flash-mail@0.3.0` 到 npm；新增 `.github/workflows/publish.yml` 并配置 Trusted Publishing（OIDC）。
- 未改动功能逻辑。
