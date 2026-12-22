# 快捷写邮件 / 回复面板设计（P0–P2）

> 状态：已实现（2026-12-22），当前 323 项测试与 `verify ok`。
> 适用仓库：`dsh-flash-mail`（GitHub：`hiwujie/dsh-flash-mail`）。  
> 设计基线：`251144e fix: keep inbox visible while reconciling on return`，现有 287 项测试通过。  
> 本文档保留为已确认的设计与验收基线；实现结果见 `CHANGELOG.md` 与 `FORK_NOTES.md`。未执行需要用户同意的真实邮箱实机发信冒烟。

## 1. 背景与目标

当前写邮件/回复面板功能完整，但结构与交互仍像普通表单：

- 邮件列表行不能直接回复、回复全部或转发，必须打开邮件后在阅读区底部操作；
- 回复只带一行时间/发件人引用，转发正文为空，缺少原文引用区；
- 底部动作区换行错位：取消/保存草稿在上，定时发送/发送在下；
- 收件人是自由文本，虽有联系人下拉补全，但缺少胶囊化、实时校验、重复提示和通讯录多选；
- 纯文本/HTML 切换会直接转换并丢失格式，没有确认；
- 关闭面板直接丢弃内容，没有脏数据保护；
- 标签与说明混排、抄送/密送常驻、正文区偏小、附件区空白、技术说明占据底栏、发件人徽标过重；
- 占位符重复、保存草稿用铅笔图标、提示语对比度偏低、附件不支持拖拽、发送失败无内联承载、缺少快捷键和定时选择器的完整定义。

目标：在保持现有本地草稿、附件、发送、定时与安全边界不变的前提下，把面板改成**围绕回复/转发设计的快捷写邮件面板**，一次完成已确认的 P0、P1、P2 全部项。

### 1.1 已确认的决策

| 项目 | 决策 |
| --- | --- |
| 默认编辑模式 | **HTML 富文本模式**；纯文本作为次要模式，可在“更多选项”中切换；已有内容切换时二次确认 |
| 底部动作栏 | 单行、有分区：左侧 `[发送] │ [定时发送时钟图标]`，右侧 `[保存草稿] [取消]` |
| 定时发送按钮 | 只显示时钟图标 + tooltip/ARIA，不占文字宽度；使用应用内时间选择浮层 |
| 引用块 | 回复/转发默认**展开**，可折叠；折叠不影响发送内容；发送/保存草稿时始终包含 |
| 转发原附件 | 不自动转入转发 |
| 关闭保护 | ×、取消、点击遮罩、Esc 统一规则：有内容先自动保存草稿再关闭；保存失败才提供“重试 / 放弃 / 继续” |
| 发件账号 | 当前不支持切换；改为标题下方/右侧的次级文字，去掉彩色圆点和 pill |
| 列表快捷操作 | 回复、回复全部、转发（hover/键盘聚焦显示） |
| 通讯录选择 | 收件人/抄送/密送字段右侧 `+` 按钮打开应用内通讯录多选弹窗 |
| 实施范围 | P0 + P1 + P2 一次全部完成 |

### 1.2 不在本次范围

- 自动把原邮件附件带入转发（需要额外下载原附件并写入新草稿；如需要另立任务）。
- 在编辑器中切换发件账号（当前草稿账号归属由现有后端约束决定）。
- 重新打开草稿后保留引用块的折叠状态；引用在保存时进入正文，重新打开按普通正文显示。
- Outlook 级别的完整富文本能力（字体、字号、颜色、对齐等）；沿用并完善现有 B/I/U、列表、链接、清除格式工具栏。
- 在引用内容中保留远程图片、脚本、样式或表单等活跃内容。
- 修改后端协议、草稿 JSON schema、通讯录 API、发送/定时 API。

## 2. 总体界面与布局

### 2.1 面板结构

仍使用当前右侧抽屉（`section.composer`，宽度 `min(560px, 100%)`，`role="dialog"`，`aria-modal="true"`）。内部改为：

```
┌──────────────────────────────────────────────────────────────┐
│ 回复 / 写邮件 / 转发                                    ×    │
│ 发件人：you@example.com（次级文字）                          │
├──────────────────────────────────────────────────────────────┤
│ 收件人  [已添加地址胶囊 ×] [输入地址…]                   (+)  │
│         多处错误提示（内联）                                 │
│         抄送 | 密送                                           │
│ 抄送    [地址胶囊…]                                     (+)  │
│ 密送    [地址胶囊…]                                     (+)  │
│ 主题    […………………………………………………………………………]              │
│                                                              │
│ ┌ 格式工具栏：B  I  U  列表  链接  清除格式        ⋯ 更多 ┐ │
│ ├──────────────────────────────────────────────────────────┤ │
│ │                                                          │ │
│ │ 正文 HTML 编辑区（flex 撑满剩余高度，光标默认在这里）    │ │
│ │                                                          │ │
│ └──────────────────────────────────────────────────────────┘ │
│                                                              │
│ ┌ 引用原文 · you@example.com · 2026/12/22 08:51  [收起] ┐ │
│ │ 只读原文内容 / 安全 HTML                                 │ │
│ └──────────────────────────────────────────────────────────┘ │
│                                                              │
│ 附件区（有附件/上传时显示，可拖入文件，列表独立滚动）        │
│                                                              │
│ [内联状态/错误区，role="alert"]                              │
├──────────────────────────────────────────────────────────────┤
│ [发送] │ [🕒] [ⓘ]                         [保存草稿] [取消]  │
└──────────────────────────────────────────────────────────────┘
```

### 2.2 布局规则

- `.composer` 保持纵向 flex：header 固定，`.cbody` `flex: 1; min-height: 0`，footer 固定。
- `.cbody` 内部也改为纵向 flex，使正文编辑器可以撑满剩余高度。
- 收件人/抄送/密送/主题行采用统一的两列布局：**左侧固定宽度字段名（约 52–56px，加粗） + 右侧控件**，解决标签长短不齐；窄屏（≤ 520px）可退回上下堆叠。
- Cc/Bcc 默认收起；展开后才显示对应行及 `+` 通讯录按钮；已有内容时保持展开，收起时显示数量摘要。
- 附件区在无附件/上传时只占按钮高度；出现附件后列表 `max-height` 限制并内部滚动，不挤压正文。
- 引用块位于编辑器下方，展开时 `max-height` 约 220px 并内部滚动；折叠时只保留标题条。
- 顶部、分隔线、底部动作栏使用 DSH 语义 token，主题自动跟随；不许新增 `position: fixed`、原生 `select`、原生弹窗或额外依赖。

## 3. 顶部标题与发件人

### 3.1 标题

按打开来源显示：

- 新写邮件：`写邮件` / `Compose`
- 回复：`回复` / `Reply`
- 回复全部：`回复全部` / `Reply all`
- 转发：`转发` / `Forward`
- 编辑本地草稿：沿用现有 `编辑草稿` / `Edit draft`，或按保存来源仍显示通用写邮件标题（编辑草稿保持“编辑草稿”最清楚）。

标题使用 16px 字号，关闭按钮 `.iconbtn` 居右。

### 3.2 发件人

- 去掉现有蓝色 pill、无定义圆点。
- 发件账号改为标题下方或同一标题栏右侧的次级文字：`发件人：you@example.com`（11–12px、次级颜色）。
- 当前不支持切换；不使用下拉、箭头或 hover 暗示，避免误以为可切换。
- 回复/转发时发件账号取当前会话账号（沿用 `composerDraft.accountId` 的当前逻辑）。

## 4. 收件人字段（To / Cc / Bcc）

### 4.1 胶囊（token）模型

- 每个字段维护：
  - `tokens`：已提交的地址胶囊，包含规范化 email 与可选的联系人姓名；
  - `input`：当前正在输入的文本；
  - `error`：字段级内联错误；
  - 提交分隔符：`,`、`，`、`;`、`；`、Enter、Tab、失焦；
  - 粘贴包含多个地址的文本时，按同一组分隔符拆分为多个胶囊。
- 胶囊展示：头像首字母可省略或保留小圆点，显示邮箱（有姓名时可显示姓名 + 邮箱），右侧 `×` 删除；Backspace 在空输入时删除最后一个胶囊。
- 一个字段最多 50 个地址（与后端限制一致）；达到上限时阻止继续添加并显示错误。
- 现有联系人自动补全下拉保留并整合：输入时请求 `/api/contacts` 对应接口/现有建议状态，下拉 keyboard 操作沿用现有 `suggest` 机制；点击/Enter 选中联系人后转为胶囊，而不是只把文本留在输入框。
- 回复、回复全部、转发、草稿、通讯录选择器填入的地址在打开时立即转成胶囊；保留顺序。

### 4.2 校验与内联反馈

- 输入过程中做格式校验，失焦/提交时最终校验；错误地址保留在输入框（红色边框），显示格式错误，不静默丢弃。
- 同一字段内重复地址：
  - 不重复添加；
  - 输入/选择时提示“该地址已添加”，可选择保留原有胶囊。
- 字段下方显示 `role="alert"` 的内联错误，并用 `aria-invalid`、`aria-describedby` 关联。
- 发送、保存草稿、定时发送前：
  - 校验所有字段的胶囊和未提交输入；
  - 存在非法/重复/超限地址时阻止提交，聚焦第一个错误字段；
  - 原有后端校验保持不动，客户端不替代服务端校验。
- 空字段允许（但发送/定时至少 To/Cc/Bcc 有一个有效地址）。

### 4.3 字段提示与占位符

- 标签只保留字段名：`收件人`、`抄送`、`密送`，统一加粗/颜色/宽度。
- 提示语不当标签后缀：
  - 收件人 placeholder：`name@example.com`
  - 抄送 placeholder：`cc@example.com`
  - 密送 placeholder：`bcc@example.com`
  - “多个地址用逗号分隔”“其他收件人不可见”等可放到输入框旁 `?` 图标 tooltip，或在首次聚焦时提示。
- “可选”不单独作为 placeholder 文本。

### 4.4 Cc/Bcc 收起交互

- 初始只渲染收件人行；收件人行右侧显示 `抄送 | 密送` 文字按钮。
- 点击后展开对应字段；两个字段都展开后仍保留收起入口（标题上或字段行旁）。已有地址时收起只隐藏 UI，不清空数据；显示摘要如 `抄送 (2)`。
- 回复全部/预填 Cc/Bcc 时自动展开对应字段。
- `+` 通讯录按钮只存在于已展开的 Cc/Bcc 行和始终可见的 To 行。

### 4.5 通讯录选择器（`+` 按钮）

- 位置：每个收件人字段右侧，输入框内右侧或紧邻的 28–32px 圆形/方形 `+` 图标按钮；使用 accent 语义 token，title/ARIA 按字段显示“从通讯录选择收件人 / 抄送 / 密送”。
- 打开方式：点击 `+` 打开应用内弹窗（`role="dialog"`，`aria-modal="true"`，不再是原生 select / alert / prompt）。
- 弹窗结构：

```
从通讯录选择收件人                              ×
[搜索姓名或邮箱…]
☐ 张三  zhangsan@example.com
☑ 李四  lisi@example.com
…（列表滚动）
已选择 2 个                       [取消] [添加到收件人（2）]
```

- 数据复用现有 `GET /api/contacts?q=&limit=`：
  - 打开时加载；搜索框 150–200ms 防抖；
  - 加载中显示 loading；无联系人、无搜索结果、请求失败分别显示空态/错误态，并提供重试；
  - 已存在于当前目标字段的地址显示为已添加/禁用，不能重复选中。
- 支持多选（复选框或整行点击切换）；显示当前已选数量；确认按钮 `添加（N）` 在 N=0 时禁用。
- 确认后把选中联系人追加为当前字段的胶囊，忽略重复地址；不关闭整个写邮件面板；焦点返回收件人输入框或 `+` 按钮。
- 关闭方式：取消、右上 ×、Esc、遮罩；焦点返回触发按钮，Esc 只在弹窗层拦截，不关闭写邮件面板。
- 空联系人时的提示应引导用户到“通讯录”手动添加；选择器内不需要嵌入通讯录编辑器（保持轻量）。
- 不需要新增后端接口。

## 5. 主题与 HTML/纯文本正文

### 5.1 主题

- 统一行布局：`主题` 标签 + 单行输入，placeholder 保留 `compose.subjectPlaceholder`。
- 回复/转发拼装主题的现有逻辑保留（`回复：` / `转发：` 前缀，避免不必要的重复前缀可按现有实现）。
- 发送/定时前主题必须非空；错误内联提示并聚焦主题输入。

### 5.2 默认 HTML 模式

- 新邮件、回复、回复全部、转发默认 `composeMode = 'html'`。
- 打开本地草稿时按保存时的模式恢复；若草稿只有纯文本则纯文本模式，否则 HTML。
- HTML 模式使用现有 `contentEditable` 编辑器 + 工具栏，工具栏保留现有能力：加粗 B、斜体 I、下划线 U、无序列表、链接、清除格式；样式与 DSH token 对齐，紧凑排布。
- HTML 编辑区空时显示 placeholder `写点什么……`（CSS/覆盖层实现，不影响输入）。
- 富文本只接受现有白名单净化规则，发送/保存前仍调用 `sanitizeOutgoingHtml()`。

### 5.3 纯文本切换保护

- “切换为纯文本 / 切换为 HTML”收进工具栏右侧的 `⋯ 更多` 菜单或标题栏菜单，默认不占主要空间。
- 切换规则：
  - 编辑器为空：直接切换；
  - 有内容：弹出应用内确认对话框，说明“切换格式会丢失当前格式，但会保留文字内容”，提供“取消 / 继续切换”；
  - 取消：模式、内容、光标完全不变；
  - 确认：HTML → 纯文本取编辑器 `innerText`/回退文本；纯文本 → HTML 使用现有 `plainToHtml` 安全转换；内容不清空。
- 切换确认属于普通表单确认，不自动关闭面板；切换后焦点落在新编辑器。

## 6. 引用块

### 6.1 生成规则

- 回复（`reply`）：
  - 顶部引用说明：`在 {日期时间}，{发件人姓名} <{邮箱}> 写道：`
  - 原文正文放在引用块中。
- 回复全部（`reply-all`）：引用格式同回复，额外沿用现有 `replyAllRecipients` 计算 To/Cc。
- 转发（`forward`）：
  - 使用标准转发头：
    ```
    ---------- 转发邮件 ----------
    发件人：Alice <alice@example.com>
    日期：2026/12/22 08:51
    主题：...
    收件人：...
    ```
  - 后接原文正文。
- 原文正文为空时仍保留说明/转发头，并显示占位说明“原邮件没有正文”，不能生成空转发；若用户自己输入正文则正常发送。
- 引用来源为刚获取的完整原邮件 `GET /api/message?id=`，列表快捷操作与阅读区按钮使用同一套构建函数。

### 6.2 内容格式与安全

- **HTML 模式**：
  - 引用保留安全的基础格式与链接（加粗、斜体、下划线、段落、列表、链接等），不保留脚本、事件属性、内联样式、表单、iframe、远程图片或 `cid:` 资源；
  - 使用现有 HTML 净化逻辑生成只读引用预览。预览复用现有唯一的 `FormattedBody` 渲染路径（全客户端只允许一处 `dangerouslySetInnerHTML`），不得为引用新增第二处；
  - 发送/保存草稿时可附带净化后的安全 HTML 引用（`<blockquote>` + 说明/转发头）。
- **纯文本模式**：
  - 使用纯文本引用格式（说明/转发头 + `> ` 缩进或分隔块），不解析 HTML。
- 引用数据视为不可信内容，仅作为文本/安全 HTML 展示和发送，不做任何指令执行、脚本、远程加载或自动行为。

### 6.3 交互

- 引用块标题栏：`引用原文 · {发件人} · {日期}`（转发可显示原主题），右侧 `收起/展开` 按钮或 `⋯` 折叠控件；
- **默认展开**；折叠时只显示标题栏和“已折叠，发送时仍会包含”提示，不丢失内容；再次展开恢复显示；
- 正文编辑区在引用块上方；打开回复/转发面板时焦点落在正文编辑器（HTML 编辑区或 textarea），而不是主题/收件人；新写邮件仍聚焦收件人；
- 引用不可直接编辑；用户可在上方编辑自己的回复/附言；
- 发送、保存草稿、定时发送时，自动把引用块内容拼到用户输入正文之后；折叠状态不影响输出；
- 草稿持久化：保存草稿时把用户正文 + 引用合并写入现有 `text`/`html` 字段（向后兼容，不改 `drafts.js` schema）。重新打开草稿后引用按普通正文显示；本次不持久化折叠状态；
- 转发不带原附件。

## 7. 附件区

- 仅有一个“添加附件”按钮也可；有附件或上传中时显示列表：
  - 每项显示文件名、大小、上传状态（上传中/排队/失败）、重试或删除按钮；
  - 列表最大高度约 140px，内部滚动，不压缩正文编辑区。
- 整块写邮件面板支持拖拽文件：
  - dragenter 显示拖放覆盖提示和高亮边框；dragleave/drop 收敛计数；离开后恢复；
  - 不允许在发送/定时/保存进行中拖入；
  - 拖入多个文件按现有 `addComposerAttachments` 逻辑处理。
- 校验与内联错误：
  - 单文件 > 25MB、附件数 > 20、总大小超限时，在附件区显示内联错误并由客户端阻止提交；不静默丢弃文件；
  - 服务端限制保留为最终校验，上传失败项显示错误和重试；
  - 失败时保留有效的已添加附件。
- 附件元数据/字节仍只通过现有草稿上传、删除、发送流程处理；不新增附件访问路径。

## 8. 底部动作栏、提示与定时发送

### 8.1 单行分区

```
左侧主操作组                         右侧辅助操作组
[发送] │ [🕒] [ⓘ]        ······      [保存草稿]  [取消]
```

- DOM 顺序与视觉顺序一致，便于 Tab 顺序：发送 → 定时（图标）→ 信息 → 保存草稿 → 取消。
- **发送**：primary 按钮，始终主视觉；显示纸飞机图标 + “发送”。
- **定时发送**：仅显示时钟图标（约 34–36px 的次级按钮），位于发送右侧，中间有竖向分隔或独立分区；title/ARIA 为“定时发送”；hover/focus 显示 tooltip；不使用文字标签。
- **信息 ⓘ**：小图标按钮，hover/focus 打开 tooltip，显示用户语言说明：“发送后是否在‘已发送’保留副本，由邮箱服务决定”；不再占底栏一行。
- **保存草稿**：次级按钮，使用保存/草稿箱语义图标（非铅笔）或纯文字。
- **取消**：次级/文字按钮，右侧。
- 所有按钮在对应 busy 状态下禁用；发送中按钮显示 spinner + “发送中…”，定时/保存中显示各自状态。
- 小屏下允许按组分两行，但组内不拆散：主操作组一行、辅助组一行；不得回到当前对角错位。

### 8.2 发送/保存/定时的状态与错误

- 在底栏上方增加固定内联状态区：
  - 发送/保存/定时错误使用 `role="alert"`，展示本地化可读错误（SMTP、网络、草稿保存、上传阻塞等）；
  - 成功操作仍可 toast，但错误不能只存在 toast/页脚 hint；
  - 错误显示后草稿和正文保持，不关闭面板，可重试；
  - 保存/发送期间禁用重复提交和关闭（发送/定时中），保存失败恢复可操作。
- 快捷键：`Ctrl + Enter`（Windows/Linux）/`⌘ + Enter`（macOS）触发发送；仅在没有其他对话框/选择器打开、未处于输入法组合态（`isComposing`）时触发；按钮 tooltip 显示对应快捷键。
- 发送/定时校验失败先聚焦并滚动到对应字段，不发起请求。

### 8.3 定时发送浮层

- 点击时钟图标后在底栏上方打开应用内浮层（绝对定位在 composer 内，不使用 `position: fixed`、不使用原生 prompt/select）：
  - 标题“定时发送”；
  - 快捷选项：`10 分钟后`、`1 小时后`、`明天 09:00`、`自定义`；
  - 自定义使用 `datetime-local` 输入；
  - 显示本地时区说明、允许范围（至少晚于当前 30 秒、最多一年）提示；
  - 输入时/确认前校验，非法/过近/过远显示内联错误；确认按钮仅在合法时可用；
  - 按钮：`取消` / `确认定时`；
  - Esc 或点击外部关闭，焦点回到时钟图标；发送/定时进行中禁用。
- 提交时继续使用现有 `performComposerSchedule(new Date(value).toISOString())`，保持 30 秒到一年的服务端校验、定时队列、不自动重试等约束。

## 9. 关闭与脏数据保护

所有关闭入口统一：右上 ×、取消、点击遮罩、Esc（MailPanel 快捷键处理器中当前直接调用 `closeComposer` 的路径也要改为统一处理）。

规则：

1. 发送或定时发送进行中：忽略关闭（按钮禁用）。
2. 空白且没有历史草稿：直接关闭，不请求保存。
3. 没有任何未保存修改（例如刚打开且无新输入，或编辑已保存草稿但未修改）：直接关闭。
4. 有内容且有未保存修改：
   - 自动保存为本地草稿（沿用现有 `saveComposerDraft({ silent: true })`/persist 流程），保存期间显示“正在保存草稿…”；
   - 保存成功后关闭面板，并 toast/内联提示“草稿已保存”；
   - 保存失败则**保持面板打开**，在内联状态区显示错误，并提供 `重试保存`、`放弃编辑`、`继续编辑`：
     - 重试保存：再次尝试保存，成功即关闭；
     - 放弃编辑：明确确认丢弃当前修改并关闭（不删除已存在草稿文件，仅放弃本次编辑内容）；
     - 继续编辑：关闭错误操作条，回到编辑。
5. 关闭时的自动保存不会改变草稿可见行为；保存后的草稿进入现有本地草稿列表。
6. 自动保存失败时不得静默关闭面板或丢正文/附件/引用。

脏判定：

- 任意收件人胶囊/输入、主题、正文、引用（回复/转发默认带引用即视为有内容）、附件选择/上传中、或模式切换后有内容，视为 dirty；
- 载入已有草稿时以打开时的快照为基线，发生变化才算 dirty；
- 保存成功或发送/定时成功后清除 dirty。

## 10. 邮件列表快捷操作

### 10.1 交互

- `MessageRow` 增加快捷操作按钮：**回复、回复全部、转发**（tooltip/ARIA 含邮件主题或按钮含义）。
- 桌面端默认隐藏，行 hover 或键盘 `focus-within` 时显示在行右侧操作区（保留星标，星标仍独立可点）；操作区不引起列表跳动，可覆盖在右侧信息区域或预留固定宽度。
- 触屏/无 hover 设备或窄屏：在用户聚焦/选中行时显示，或使用行尾操作区；确保键盘 Tab 可以到达所有三个按钮。
- 点击任一快捷按钮必须 `stopPropagation()`，不打开邮件、不切换当前阅读区/选中项；不标记已读。
- 按钮显示各自的 busy spinner，同一时间只允许该行一个快捷操作，操作期间禁用该行其他快捷按钮；失败 toast 并恢复。
- 行内文本/ARIA 与按钮不出现原生 `select`/`alert`/`confirm`。

### 10.2 行为

- 点击后通过 `GET /api/message?id=` 获取完整原邮件（不调用 `selectMessage`，避免改变阅读区或触发已读标记），期间显示行内 loading；成功后使用与阅读区相同的回复/回复全部/转发构建函数打开快捷面板；失败不打开半成品面板。
- 回复：To = 原 From（排除自己账号的规则沿用现有逻辑），主题前缀、`In-Reply-To`/`References` 沿用现有线程头；带引用块，编辑器聚焦。
- 回复全部：沿用 `replyAllRecipients`（原发件人进 To，其余 To/Cc 去重后进 Cc，排除自己、不加 Bcc）；带引用块。
- 转发：不填收件人，主题 `转发：...`，带转发头引用块；不建立 In-Reply-To/References；不自动带原附件。
- 快捷操作与阅读区底部按钮共用同一构建函数，保证收件人、主题、引用和线程头一致。

## 11. 状态模型与数据流

> 以下是实现时的状态划分建议，可在编码阶段结合现有代码微调名称。

### 11.1 模块级状态（`lib/client.js`）

- `composerDraft`（现有模块级对象）保留 `to/cc/bcc/subject/text/html/draftId/accountId/inReplyTo/references/attachments`；
- 新增 `composerRecipients`（或等价结构）：按字段保存 `tokens`、当前 `input`、`error`；与现有 `to/cc/bcc` 序列化值双向同步，以便复用现有草稿保存/发送 API；
- 新增 `composerQuote`：`{ kind, collapsed, text, html, meta }`；`kind` 为 `reply`/`reply-all`/`forward`，`meta` 保存原始发件人、日期、主题等用于标题和输出；
- `composerDraft`/UI store 增加 dirty 基线与标记；
- `ui` store 增加：
  - `composeMode`（默认 `html`）；
  - `composeCcOpen`、`composeBccOpen`；
  - `composeNotice`（内联错误/状态）；
  - `composePicker`（open/field/query/loading/error/items/selected）；
  - `composeSchedule`（open/value/error）——或局部状态但保持测试可观察；
  - `composeCloseConfirm`/关闭失败操作状态；
  - `rowActionBusy`（按 messageId/action）与 `composePreparing`（列表快捷操作获取原邮件时）。
- `composerDraft.subject`、body、recipient 修改时更新 dirty。

### 11.2 关键数据流

1. **打开回复/转发（阅读区或列表快捷操作）**
   - 获取原邮件（列表快捷操作显式 fetch；阅读区已有 `state.message`）；
   - `buildReplyContext(kind, message, ownAccountEmails)` 生成：
     - 标题 kind；
     - 收件人（reply/reply-all）、主题、线程头；
     - `composerQuote`（text + safe html + meta）；
   - `openComposer({ mode:'html', ..., quote })`；
   - 默认 HTML，引用展开，光标聚焦正文编辑器；Cc/Bcc 按需展开；引用不包含原附件。
2. **发送/定时**
   - 校验收件人 tokens/输入、主题、附件上传、定时时间；
   - `composerFields()` 组装：用户正文 + 引用（按当前模式生成 text/html）；保留引用始终包含；
   - 现有 `persistComposerFields` → `POST /api/drafts/save` → uploads → `POST /api/drafts/send` / `POST /api/scheduled/schedule` 流程不变；
   - 失败内联显示并保留面板；成功清理状态并刷新列表/草稿/定时。
3. **保存草稿**
   - 同样的正文 + 引用组装；写入现有草稿字段；
   - 重新打开本地草稿时按草稿 text/html 恢复，引用按普通正文显示（不折叠）。
4. **关闭**
   - 统一 `requestCloseComposer()` 校验 dirty；自动保存成功再关闭，失败停留并提供重试/放弃/继续。
5. **通讯录选择**
   - `openComposerPicker(field)` → 设置 picker 状态 → `GET /api/contacts?q=&limit=` → 多选 → `addPickedContacts(field, contacts)` → 去重追加 tokens → 关闭 picker，保留 composer。

### 11.3 兼容性

- `POST /api/drafts/save`、`POST /api/drafts/send`、`POST /api/scheduled/schedule` 的请求/响应与 `data/drafts.json` 字段保持不变。
- 已有本地草稿打开时，`to/cc/bcc` 字符串转换为胶囊；引用不在草稿 schema 中单独存储。
- 旧静态 demo 面板（`public/index.html`、`public/mail.js`、`public/i18n.js`）不改造；仅维护共享 i18n 对齐要求；当前实时 React 面板是唯一目标。
- 现有 `sendMessage` / `sendDraft` / 定时发送 / 审计 / Bcc envelope 安全规则不变。

## 12. 文案（i18n）

- 所有新用户可见字符串都加入 `lib/client.js` 内嵌 `MESSAGES` 的 en 与 zh，键集完全一致；新增键同步加入 `test/client-react.test.mjs` 的 extras 列表。
- 不修改 `legacy public/i18n.js`；与旧键共享的文案保持字节一致。
- 拟新增/调整的键分组：
  - `compose.titleReply`, `compose.titleReplyAll`, `compose.titleForward`, `compose.fromLabel`
  - `compose.recipients`, `compose.to`, `compose.cc`, `compose.bcc`, `compose.addFromContacts`, `compose.fieldMoreHint`
  - `compose.addressInvalid`, `compose.addressDuplicate`, `compose.addressLimit`, `compose.needValidRecipient`
  - `compose.pickerTitle.*`, `compose.pickerSearchPlaceholder`, `compose.pickerEmpty`, `compose.pickerLoadFailed`, `compose.pickerAlreadyAdded`, `compose.pickerAddCount`, `compose.pickerRetry`
  - `compose.modeMenu`, `compose.switchPlain`, `compose.switchHtml`, `compose.modeSwitchTitle`, `compose.modeSwitchBody`, `compose.modeSwitchConfirm`
  - `compose.quoteTitle`, `compose.quoteCollapsed`, `compose.quoteShow`, `compose.quoteHide`, `compose.quoteNoBody`, `compose.quoteReplyHeader`, `compose.quoteForwardHeader`, `compose.quoteForwardFields.*`
  - `compose.footerInfo`, `compose.footerInfoTitle`
  - `compose.attachDragHint`, `compose.attachDrop`, `compose.attachSizeError`, `compose.attachCountError`, `compose.attachTotalError`
  - `compose.scheduleButton`, `compose.schedulePopoverTitle`, `compose.schedulePreset10m`, `compose.schedulePreset1h`, `compose.schedulePresetTomorrow`, `compose.scheduleCustom`, `compose.scheduleTimezone`, `compose.scheduleRangeHint`, `compose.scheduleInvalid`, `compose.scheduleConfirm`, `compose.scheduleCancel`
  - `compose.sending`, `compose.savingDraft`, `compose.errorRegion`, `compose.retrySave`, `compose.discardEdit`, `compose.continueEdit`, `compose.draftAutoSaved`, `compose.closeBlockedBySend`
  - `compose.shortcutSendHint`
  - `message.quickReply`, `message.quickReplyAll`, `message.quickForward`, `message.quickActionFailed`
  - 选项/占位符文案调整：`compose.toPlaceholder`、`compose.ccPlaceholder`、`compose.bccPlaceholder` 等。
- 以上键名是设计建议，编码时可按现有命名风格调整，但必须 en/zh 同步并更新测试。

## 13. 安全、可访问性与约束

### 13.1 安全

- 引用内容和邮件原文是不可信数据：HTML 引用走白名单净化，去掉脚本、事件属性、表单、iframe、样式、远程图片；纯文本引用不执行 HTML。
- 面板内保持唯一一处 `dangerouslySetInnerHTML`（现有 `FormattedBody`），引用预览复用该路径；测试与 `scripts/verify.mjs` 继续强制该限制。
- 不在日志、错误文案、草稿响应中暴露密码/授权码/正文到非预期位置；错误信息仍使用现有 `localizeError`/plain error。
- 任何 HTML 发送/保存继续调用 `sanitizeOutgoingHtml`；附件仍走现有草稿限制与服务端最终校验。
- 不新增依赖、外部资源加载或原生对话框。

### 13.2 可访问性

- 收件人胶囊容器提供 `role="combobox"`/field label/`aria-invalid`/`aria-describedby`，错误 `role="alert"`；
- 通讯录选择器为应用内 modal dialog：标题关联、焦点进入、Tab 循环/关闭后返回触发按钮、Esc 只关闭选择器；
- 列表快捷按钮有可读的 `aria-label`/tooltip，键盘可聚焦；hover-only 不能是唯一入口；
- 定时浮层支持键盘、Esc、焦点返回；所有图标按钮有 title/aria-label；
- 提示文字对比度目标 ≥ 4.5:1（WCAG AA），包括 placeholder 与次级说明；深浅主题同时检查；
- 按钮禁用与实际 busy 状态同步，避免重复提交。

### 13.3 样式

- 全部 CSS scoped 在 `.dsh-flash-mail-root`；使用 `--dsw-alias-*`、`--dsw-font-family`/`--dsw-font-mono` 和现有 13/12/11/14/16 字号体系；
- 不新增 hex 色、根级变量、`position: fixed`、原生 select 或未作用域规则；
- 继续通过 CSS 括号平衡、`@media(max-width:1180px)` 闭合及响应式检查；窄屏/深色/英文布局均需适配。

## 14. 测试与验证计划

编码完成后至少新增/扩展以下测试（具体文件可按现有 `test/client-*.test.mjs` 划分）：

1. **Composer 基础布局与默认值**
   - 新写/回复/转发默认 HTML 模式；HTML 工具栏存在；原有草稿按保存模式打开；
   - 底栏单行顺序与分区：发送、定时图标、信息、保存草稿、取消；在窄屏也不出现对角错位；
   - 发送主按钮/定时图标/保存/取消的 busy/disabled/loading；
   - 发件人作为次级文字，无旧 pill/圆点；标题按 kind 显示；
   - 占位符 To/Cc/Bcc 各不相同；标签只含字段名；Cc/Bcc 默认收起、预填自动展开。
2. **收件人胶囊与校验**
   - 分隔符提交、粘贴多地址、删除/Backspace、联系人补全转胶囊；
   - 非法地址内联报错、失焦校验、重复地址阻止、50 地址上限；
   - 存在非法地址时 send/schedule 被阻止并聚焦第一个错误字段；
   - 现有联系人建议键盘操作与新 token 输入兼容。
3. **通讯录选择器**
   - To/Cc/Bcc 右侧 `+` 打开对应字段选择器；
   - 搜索、多选、确认添加、去重、保持 composer 打开、焦点返回；
   - 空状态/加载/错误重试/Esc/遮罩/取消；
   - 已添加地址不会重复出现/被选中；无需真实通讯录/网络（fake fetch）。
4. **HTML/纯文本与引用**
   - 空内容切换无确认；有内容切换弹确认，取消不丢内容，确认后文字保留；
   - 回复/回复全部/转发生成正确引用头与正文；
   - 引用默认展开、收起只影响显示；折叠后发送/保存仍包含引用；
   - 引用 HTML 只通过唯一净化渲染路径，去掉脚本/样式/远程图片；纯文本模式引用为文本；
   - 列表快捷操作与阅读区按钮回复/转发结果一致；原邮件无正文、无附件时行为正确；
   - 转发不自动附带原附件。
5. **关闭保护**
   - 空面板/无修改直接关闭；有内容自动保存成功关闭并提示；保存失败保持打开并显示重试/放弃/继续；
   - ×、取消、遮罩、Esc 行为一致；
   - 发送/定时进行中不可关闭；save/send/schedule 失败保持内容。
6. **列表快捷操作**
   - 行 hover/focus 显示回复/回复全部/转发，点击不触发打开/选中/已读；
   - 获取原邮件时相应按钮 loading/busy，失败 toast 且不打开 composer；
   - 触屏/窄屏可见性规则、键盘可操作、stopPropagation。
7. **附件、拖拽与状态**
   - 拖入附件、dragenter/leave 高亮、超 25MB/超 20 个/总大小超限内联错误；
   - 附件列表滚动、删除/重试/上传失败保留有效项；
   - 发送失败/保存失败内联提示、不关闭面板。
8. **定时发送与快捷键**
   - 时钟图标打开浮层；快捷选项/自定义/校验/确认/取消/Esc/焦点返回；
   - 少于 30 秒、超过一年、非法填写被阻止；合法值调用现有 schedule 接口；
   - Ctrl/⌘+Enter 在允许上下文发送、输入法组合态/弹窗打开时不触发。
9. **静态约束与文档**
   - 更新 `scripts/verify.mjs`：Composer/快捷操作/引用/通讯录选择器/按钮布局/HTML 安全/唯一 dangerouslySetInnerHTML/样式 token 与括号/CDP 约束；
   - `test/client-react.test.mjs` 词典键集与 extras；en/zh 文案一致；
   - 更新 README 中英、AGENTS.md、架构文档、CHANGELOG、detail、FORK_NOTES；
   - 运行 `npm run check`（原 287 项 + 新增全通过）与 `npm pack --dry-run`。
10. **可选的实机冒烟（编码完成后、用户同意）**
    - 使用测试 163 账号给自己发一封带引用的回复/转发草稿并发送到本人邮箱，验证本地草稿、定时、审计、附件限制；不向其他真实地址发送；操作前确认。

## 15. 实现顺序（P0/P1/P2 一次完成）

1. 读取现有 Composer、RecipientField、MessageRow、reply/forward、草稿/发送/定时函数及 CSS/测试，保持工作区干净。
2. 先搭建状态与纯函数：收件人 token/校验/序列化、引用构建与安全格式化、dirty 判定、排序后的 footer 结构、联系人选择器数据流、定时浮层校验。
3. 重构 Composer 结构与 CSS：标题/发件人、字段行、折叠 Cc/Bcc、正文 flex、附件区、状态区、footer 分区与图标。
4. 实现收件人胶囊、校验、联系人 `+` 选择器和联系人补全整合。
5. 实现默认 HTML 模式、模式切换确认、引用块（展开/折叠、安全 HTML/纯文本）以及发送/保存时的正文拼装。
6. 实现列表快捷回复/回复全部/转发，并统一阅读区按钮的引用构建。
7. 实现统一关闭保护、自动保存失败三操作、内联错误、发送/定时 busy 状态、Ctrl/⌘+Enter、拖拽附件和内联超限错误、定时浮层与快捷预设。
8. 完成 P2 打磨（placeholder、保存图标、对比度、tooltip、tooltip 技术说明），检查 light/dark/zh/en/窄屏。
9. 补测试与 `scripts/verify.mjs`，更新文档，运行 `npm run check`、`npm pack --dry-run`；复核后提交并推送 GitHub。

## 16. 验收标准

- [x] 新写/回复/转发默认 HTML；纯文本可切换，已有内容切换前确认且不丢文字。
- [x] 回复/回复全部/转发均含可折叠、默认展开的原文引用；折叠后发送/保存仍包含引用；转发不带原附件。
- [x] 底栏单行为 `[发送] │ [时钟图标] [ⓘ] …… [保存草稿] [取消]`，分区明确，窄屏不出现对角错位。
- [x] 收件人/抄送/密送为胶囊输入，有实时/失焦校验、重复与数量限制；每字段右侧 `+` 打开通讯录多选并正确追加/去重。
- [x] Cc/Bcc 默认收起，可展开/收起且不丢数据；标签与提示分离。
- [x] 正文区随面板高度伸缩，附件区出现时独立滚动，无大片固定空白。
- [x] ×、取消、遮罩、Esc 统一关闭保护：有修改自动保存成功再关闭，失败才提供重试/放弃/继续。
- [x] 列表行可直接回复/回复全部/转发，不打开阅读区、不标记已读；失败不打开半成品。
- [x] 发送/保存/上传失败在内联错误区显示；发送/定时中 busy 禁用；快捷键和定时浮层校验符合规格。
- [x] 安全与架构约束保持：唯一 `dangerouslySetInnerHTML`、引用净化、无原生对话框/select、DSH token/字体、CSS 作用域、既有 287 项及新增测试全部通过（当前 298 项）。
