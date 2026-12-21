<div align="center">

<img src="icon.svg" width="76" height="76" alt="@hiwujie/dsh-exchange-mail 图标">

# @hiwujie/dsh-exchange-mail · DSH 邮箱

**DeepSeek Harness 里的 Exchange（EWS）与 IMAP/SMTP 通用邮箱：服务商预设、多账号下拉切换与 Agent CLI。**

🇨🇳 中文 · 🇺🇸 <a href="README.md">English</a>

`@hiwujie/dsh-exchange-mail` 0.2.7 · DSH `^0.3.0-rc.4` · macOS / Linux / Windows · AGPL-3.0-only

<img src="https://raw.githubusercontent.com/hiwujie/dsh-exchange-mail/main/docs/images/mailbox-zh.png" alt="邮箱面板：账号切换、文件夹、邮件列表与阅读区" width="960">

</div>

---

> **二次开发衍生版本**：本项目基于 [onblog/dsh-exchange-mail](https://github.com/onblog/dsh-exchange-mail)（AGPL-3.0-only）修改而来，修改日期 2026-12-21。原始版权归 Martin 所有。衍生版本源码仓库：[hiwujie/dsh-exchange-mail](https://github.com/hiwujie/dsh-exchange-mail)，同样以 AGPL-3.0-only 发布。当前修改：npm 包名与插件 id 改为 `@hiwujie/dsh-exchange-mail`，发布元数据指向本仓库，校验脚本适配 scoped 包名并保留上游署名。开发与发布说明见 [FORK_NOTES.md](https://github.com/hiwujie/dsh-exchange-mail/blob/main/FORK_NOTES.md)。

`@hiwujie/dsh-exchange-mail` 在 DSH 侧栏加一个「邮件」入口。一个账号可以是走 EWS + NTLM 的公司 Exchange，另一个账号可以是 Gmail、QQ/Foxmail、163、126、Yeah、Outlook、iCloud、Yahoo 或任意自定义 IMAP/SMTP 邮箱。多个邮箱保存在同一份本地账号列表里，通过顶栏下拉切换；界面只显示当前邮箱，不做跨账号聚合。

本包沿用上游的路由前缀 `/dsh-exchange-mail`、配置目录 `~/.dsh-exchange-mail` 与 CLI 名 `dsh-exchange-mail`，因此不能与上游 `dsh-exchange-mail` 插件同时启用。旧版单 Exchange 配置文件会在首次读取时自动迁移为多账号结构。

## 功能

- **Exchange/EWS + IMAP/SMTP**：Exchange 使用仓库内的 EWS + NTLMv2（无 Python、无原生模块）；其他服务商统一走一条 IMAP/SMTP 核心路径。
- **服务商预设**：Gmail、QQ / Foxmail、163、126、Yeah、Outlook、iCloud、Yahoo、Exchange（EWS）以及自定义 IMAP/SMTP。预设只提供服务器主机名和端口。
- **多账号下拉**：收件箱、搜索、阅读、附件、未读角标和发信都只使用当前账号，不聚合。
- **文件夹**：收件箱、已发送、草稿、已删除。IMAP 优先使用 special-use 标记，找不到时按常见名称回退；EWS 使用 Exchange 的保留文件夹。
- **服务端搜索与筛选**：主题 / 发件人搜索、未读与带附件筛选都在服务端完成；IMAP 的带附件筛选读取 BODYSTRUCTURE。
- **阅读区**：先移除脚本、样式、SVG/MathML、表单、媒体、事件属性与 `javascript:` 链接，再由面板统一排版，明暗主题都可读。`cid:` 内嵌图片走附件接口，外链图片自动加载，失效图片降级为一行说明。
- **附件**：点击下载，带实时百分比与「已保存」状态，失败可重试。
- **写信**：纯文本或 HTML（加粗、斜体、下划线、列表、链接），支持抄送，通过当前账号发送。Exchange 会保存副本到「已发送」；IMAP 是否保存由服务商决定。
- **删除**：普通删除进「已删除」；在「已删除」里再删是彻底删除（EWS）或硬删除（IMAP），都使用应用内确认弹窗。
- **未读角标**：当前邮箱的精确未读数；宿主侧栏图标显示，面板操作后立即回推，宿主每 60 秒轮询一个 45 秒缓存接口。角标增加或切回邮件面板时会核对邮箱计数，有新邮件就刷新列表，不会出现角标已变但列表还是旧的情况。
- **初始化向导**：选择服务商，填写邮箱与密码 / 授权码，确认服务器端口（或 EWS 地址、域名、用户名），先测试再保存。编辑时密码留空表示沿用旧密码。
- **Agent CLI**：`scripts/mail.mjs` 支持 `accounts / use / setup / config / status / list / read / send / download / mark / delete`，全部支持 `--json`。
- **中英双语**：面板跟随宿主语言；CLI 跟随 `--lang` 或 `LANG`。
- **主题与移动端**：跟随宿主明暗主题；窄屏下列表与阅读区切换显示。
- **不重复加载页面**：在 DSH 各面板之间切换时邮箱页面保持加载；切回来仍保留账号、文件夹、搜索、选中邮件、滚动位置和未写完的邮件。
- **列表和正文打开更快**：列表与正文解析结果同时缓存在内存和 `~/.dsh-exchange-mail/cache` 的加密磁盘缓存中，DSH 重启后热缓存仍在。IMAP 连接按账号复用，不再每次查询状态、列表或读信都重新建连、认证。刷新按钮会跳过列表缓存。
- **Star 快捷入口**：顶栏五角星打开一句简短说明，确认后跳转 GitHub 项目主页。

## 环境要求

| 项目 | 要求 |
| --- | --- |
| 宿主 | DSH `^0.3.0-rc.4` |
| Node.js | `>=22` |
| 操作系统 | macOS、Linux、Windows |
| Exchange | 暴露 HTTPS EWS 的 Exchange 或 Exchange Online |
| 其他邮箱 | 已开启 IMAP/SMTP，并准备好授权码 / 应用专用密码 |
| 安装期构建脚本 | 无 |

运行时依赖为 `imapflow`、`nodemailer`、`mailparser`，从 npm 安装，不需要编译原生模块。EWS + NTLM 在仓库内实现。

## 安装

### 从 npm 安装（推荐）

```bash
dsh plugin --profile web add @hiwujie/dsh-exchange-mail
dsh --profile web --dump-config   # 能看到 @hiwujie/dsh-exchange-mail 这一行即安装成功
dsh --profile web                 # 重启宿主，侧栏出现「邮件」
```

### 从 GitHub 安装（锁定 commit）

```bash
dsh plugin --profile web add "github:hiwujie/dsh-exchange-mail#<commit>"
```

### 从本地目录安装

```bash
dsh plugin --profile web add ./dsh-exchange-mail
```

### 卸载

```bash
dsh plugin --profile web remove @hiwujie/dsh-exchange-mail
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
- 暂不支持 OAuth2 / Modern Auth。禁用了基础认证的 Outlook / Microsoft 365 工作账号无法用 IMAP 登录，可改用 Exchange EWS（如可用）。

## 首次使用

在侧栏打开「邮件」，首次显示初始化向导：

1. 填写邮箱地址，面板会按域名推断服务商；Exchange 需要手动选择 **Exchange (EWS)**。
2. IMAP 服务商确认 IMAP/SMTP 服务器与端口；Exchange 填写 EWS 地址、NTLM 域名和用户名。
3. 「测试连接」只验证 EWS（或 IMAP + SMTP），不保存。
4. 「保存并进入」保存账号并打开邮箱。

顶栏邮箱下拉用于切换账号，并提供「添加邮箱」。

<div align="center">
<img src="docs/images/accounts-zh.png" alt="账号下拉：IMAP 与 Exchange 账号" width="720">
</div>齿轮编辑当前账号；「添加其他邮箱」新增一个账号；「删除当前邮箱」只删除当前账号。编辑时密码留空表示沿用已保存的密码。

账号列表保存在 `~/.dsh-exchange-mail/config.json`（POSIX 下权限 `0600`），可用 `EXCHANGE_MAIL_HOME` 改目录。接口从不返回密码，只返回 `hasPassword` 与脱敏值。

## 使用

1. 侧栏点「邮件」。没有账号时先显示初始化向导。
2. 顶栏下拉切换账号；界面只显示当前账号。
3. 左侧是文件夹，中间是邮件列表，右侧是阅读区；点邮件即可阅读。
4. 顶栏搜索框（`/` 聚焦）按主题与发件人搜索；「全部 / 未读 / 带附件」在服务端筛选。
5. 阅读区底部有「回复 / 转发 / 删除」，删除会先确认。
6. 「写邮件」从右侧打开，可切换纯文本 / HTML、填写抄送并发送。
7. 附件点击下载，按钮显示进度百分比；失败可重试。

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
node scripts/mail.mjs download --account you@example.com --item <邮件ID> --attachment <附件ID> --out ./文件
node scripts/mail.mjs mark --account you@example.com --id <邮件ID> [--unread]
node scripts/mail.mjs delete --account you@example.com --id <邮件ID> [--hard]
```

- `--account` 接受账号 ID 或邮箱；不传时使用当前账号。
- 密码只从 `--password-stdin` 或 `EXCHANGE_MAIL_PASSWORD` 读取，拒绝明文 `--password`。
- `setup` 默认先验证再保存，`--no-test` 可跳过探测；`--id <id>` 可修改已有账号，新密码留空沿用旧密码。
- 所有命令支持 `--json`；`--lang zh|en` 选择 CLI 语言。
- 宿主会注册 `DSH_EXCHANGE_MAIL_CLI` 与 `DSH_EXCHANGE_MAIL_CONFIG`，并把简短用法注入 Agent 上下文。

### 环境变量

环境变量对 Exchange 账号优先于配置文件：

| 变量 | 含义 |
| --- | --- |
| `EXCHANGE_MAIL_ENDPOINT` | EWS 地址（必须是 `https://`） |
| `EXCHANGE_MAIL_USERNAME` | Exchange 登录名（`user` 或 `DOMAIN\user`） |
| `EXCHANGE_MAIL_PASSWORD` | Exchange 密码；CLI `setup` 也会读取 |
| `EXCHANGE_MAIL_DOMAIN` | NTLM 域 |
| `EXCHANGE_MAIL_EMAIL` | 展示用邮箱 |
| `EXCHANGE_MAIL_DISPLAY_NAME` | 展示名 |
| `EXCHANGE_MAIL_INSECURE_TLS` | `true` 跳过证书校验 |
| `EXCHANGE_MAIL_HOME` | 配置目录，默认 `~/.dsh-exchange-mail` |
| `DSH_EXCHANGE_MAIL_CLI` | CLI 绝对路径，宿主注册 |
| `DSH_EXCHANGE_MAIL_CONFIG` | 账号配置文件路径，宿主注册 |

## HTTP 接口

所有路由挂在宿主端口的 `/dsh-exchange-mail` 下。宿主 WebServer 对 `/api/` 路径使用 `auth: 'required'` 策略，对面板与静态资源使用 `auth: 'anonymous'` 策略。

| 方法与路径 | 说明 |
| --- | --- |
| `GET /dsh-exchange-mail` | 跳转到面板 |
| `GET /dsh-exchange-mail/panel/` | 邮箱面板（`?theme=dark&lang=en`） |
| `GET /dsh-exchange-mail/api/setup` | 当前账号、账号列表与服务商预设 |
| `POST /dsh-exchange-mail/api/setup/test` | 验证候选账号（EWS 或 IMAP+SMTP），不保存 |
| `POST /dsh-exchange-mail/api/setup/save` | 新增或修改账号 |
| `POST /dsh-exchange-mail/api/setup/reset` | 删除账号（默认当前账号） |
| `POST /dsh-exchange-mail/api/accounts/select` | 切换当前账号 |
| `GET /dsh-exchange-mail/api/status` | 当前账号连接状态与收件箱计数 |
| `GET /dsh-exchange-mail/api/unread?refresh=1` | 当前账号的侧栏未读数；缓存 45 秒 |
| `GET /dsh-exchange-mail/api/messages?folder=&offset=&limit=&q=&filter=` | 列出邮件 |
| `GET /dsh-exchange-mail/api/message?id=` | 读一封邮件 |
| `POST /dsh-exchange-mail/api/read` | `{ id, read }` |
| `POST /dsh-exchange-mail/api/delete` | `{ id, hard }` |
| `POST /dsh-exchange-mail/api/send` | `{ to, cc, subject, text, html }` |
| `GET /dsh-exchange-mail/api/attachment?item=&attachment=` | 下载附件 |

错误统一为 `{ "ok": false, "error": { "code": "...", "message": "..." } }`；面板与 CLI 按 code 翻译。

## 安全

- `/dsh-exchange-mail/api/*` 每个路由都使用宿主 WebServer 的 `required` 登录策略；不发任何 CORS 头，只服务同源面板。
- Exchange 只允许 HTTPS。IMAP/SMTP 默认要求 TLS；非 993/465 端口强制 STARTTLS。`insecureTls` 是显式的仅证书校验开关。
- 凭据只留在本机 `0600` 文件，或 headless 场景的 `EXCHANGE_MAIL_*` 环境变量；接口从不返回密码。
- 正文先净化再渲染：脚本、样式、SVG/MathML、表单、媒体、事件属性、表现型颜色、`class`、`id`、`srcset` 与 `javascript:` 链接都会被移除；链接以 `noopener noreferrer` 打开。
- 正文外链图片会自动加载，可能构成跟踪像素。
- 附件与内嵌图片在内存里缓存十分钟（总量 32 MB），按账号隔离。
- 磁盘缓存使用 gzip 压缩 + AES-256-GCM 加密；`cache.key` 与缓存文件为 `0600`，目录为 `0700`。随机密钥与缓存放在同一目录，主要用于避免磁盘文件被直接读取，不能防御已经能读取你主目录的攻击者。删除 `~/.dsh-exchange-mail/cache` 即可清空；修改配置也会自动清空。
- 邮件 ID 绑定账号（EWS 包装与 IMAP UIDVALIDITY），一个邮箱的 ID 不能在另一个邮箱重放。
- 无遥测。

## 目录结构

```text
lib/
  index.js       宿主入口：路由与登录策略、Agent 提示、shell 环境
  api.js         HTTP 层：面板资源、账号/设置/邮件接口、未读缓存
  config.js      多账号存储、旧配置迁移、EXCHANGE_MAIL_* 覆盖
  cache.js       加密、容量受限的列表与正文磁盘缓存
  providers.js   服务商预设（Exchange EWS + IMAP/SMTP 服务商）
  mail.js        统一分发：按账号类型走 EWS 或 IMAP/SMTP
  ews.js         EWS SOAP 调用与 NTLM 握手
  imap.js        IMAP 读取、SMTP 发送、附件与邮件 ID
  ntlm.js        NTLMv2 Type 1/2/3 报文
  md4.js         NT 哈希需要的 MD4
  xml.js         极简、忽略命名空间前缀的 XML 解析器
  errors.js      稳定错误码与 HTTP 映射
  cli-i18n.js    CLI 字典与语言检测
  client.js      侧栏入口、iframe、主题/语言桥接、未读角标
public/
  index.html     邮箱面板（账号下拉、服务商选择、初始化向导）
  mail.css       设计 token 与布局
  i18n.js        中英文面板字典
  mail.js        面板运行时
locale/          插件元数据（标题、描述、详情路径）
detail/          插件详情文档（中英）
docs/            架构说明与双语截图
scripts/
  mail.mjs       CLI
  verify.mjs     发布前一致性自检
test/            Node 测试套件
```

插件只使用宿主公开扩展点：`webServer.register`（含 `auth` 策略）、`slots`、`locale`、`shellEnv`、`systemPrompt`。

协议握手与模块边界见 [docs/zh-CN/architecture.md](docs/zh-CN/architecture.md)。

## 开发与测试

```bash
npm test          # Node 测试：EWS、NTLM、SOAP、IMAP 辅助、配置、接口、i18n、CLI
npm run verify    # 清单 / 语言包 / 详情 / 图标 / 截图 / 依赖自检
npm run check     # 以上两项
npm pack --dry-run
```

没有账号时，可以用任意静态服务器打开 `public/` 做界面检查：

```text
http://127.0.0.1:8080/index.html?demo=1&lang=zh
http://127.0.0.1:8080/index.html?demo=1&lang=en
```

demo 模式不会接触真实邮箱。真实账号需要手动验证：初始化、账号切换、列表、阅读、写信、附件下载、删除与语言切换。

CI 在 Ubuntu、macOS、Windows 上跑 Node 22 与 24，并检查打包文件清单。

改包名时必须同步改三处：`package.json` 的 `name`、`lib/client.js` 里 `__ModuleLoader__.load` 的 `id`、`cordis.patch.yml` 中插件行的 `name`。

## 尚未实现

- 草稿编辑：草稿箱只读。
- 发信附件；写信里的内嵌图片不会上传。
- 跨账号聚合与合并未读数。
- 日历、共享邮箱与代理邮箱。
- OAuth2 / Modern Auth。
- IMAP 文件夹管理与自定义文件夹映射；IMAP/SMTP 登录名始终是邮箱地址。
- 正文全文搜索与任意 Exchange 文件夹搜索。
- EWS/IMAP/SMTP 代理设置。

## 第三方组件

| 组件 | 许可证 | 用途 |
| --- | --- | --- |
| [imapflow](https://github.com/postalsys/imapflow) | MIT | IMAP 客户端 |
| [mailparser](https://github.com/nodemailer/mailparser) | MIT | MIME 解析与附件 |
| [nodemailer](https://github.com/nodemailer/nodemailer) | MIT | SMTP 发送 |

这些包从 npm 安装、不随仓库分发。EWS、NTLMv2、MD4、SOAP 与面板都在本仓库实现，图标为原创。

## 许可证

Copyright (C) 2026 Martin；衍生修改部分 Copyright (C) 2026 本仓库维护者。

本衍生版本以 [GNU Affero General Public License v3.0 only](LICENSE)（`AGPL-3.0-only`）发布，与上游相同。你可以自由使用、修改和再分发；通过网站提供修改版时，必须同时以同一许可证提供对应源代码，且不提供任何担保。修改后的完整源码见 [本仓库](https://github.com/hiwujie/dsh-exchange-mail)。

上游作者 Martin 另提供上游项目的商业授权选项（见 [onblog/dsh-exchange-mail](https://github.com/onblog/dsh-exchange-mail)）。本衍生版本不提供额外的商业授权；如无法遵守 AGPL，请直接联系上游作者。
