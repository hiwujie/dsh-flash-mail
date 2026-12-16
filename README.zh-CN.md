<div align="center">

<img src="icon.svg" width="76" height="76" alt="dsh-exchange-mail 图标">

# dsh-exchange-mail · Exchange 邮箱

**DeepSeek Harness 里的公司 Exchange 邮箱：读信、搜索、写信，还能把同一个账号交给 Agent。**

🇨🇳 中文 · 🇺🇸 <a href="README.md">English</a>

`dsh-exchange-mail` 0.1.2 · DSH `>=0.2.0-rc.2 <0.3.0` · macOS / Linux / Windows · AGPL-3.0-only

<img src="https://raw.githubusercontent.com/onblog/dsh-exchange-mail/main/docs/images/mailbox-zh.png" alt="Exchange 邮箱面板：文件夹、邮件列表与阅读区" width="960">

</div>

---

`dsh-exchange-mail` 在 DSH 侧栏加一个「邮件」入口。它用 NTLMv2 直连 EWS，适合那些关闭了 IMAP / SMTP 基础认证的公司 Exchange。面板、初始化向导和 CLI 共用同一份本地账号。

纯 Node 实现：NTLMv2（`lib/ntlm.js` + `lib/md4.js`）与 SOAP（`lib/ews.js`）都在仓库内，没有 Python、原生模块或运行时依赖。

## 功能

- **邮箱文件夹**：收件箱、已发送、草稿、已删除；每页 30 封，滚到底自动加载。
- **服务端搜索与筛选**：主题 / 发件人搜索、未读与带附件筛选都在 Exchange 侧完成，不在浏览器里过滤。
- **可读的阅读区**：先移除脚本、样式、SVG/MathML 与表现型颜色，再由面板统一排版，明暗主题都可读。`cid:` 内嵌图片走认证后的附件接口，外链图片自动加载，失效图片降级成一行说明。
- **未读角标**：服务端精确数字；读信后本地立即减 1，两秒后与服务端核对。
- **侧栏未读角标**：宿主侧栏的「邮件」图标上显示未读总数；读信或删除后立即同步，其余时间每 60 秒与服务端对齐（宿主侧缓存 45 秒）。
- **写信**：纯文本或 HTML（加粗、斜体、下划线、列表、链接），支持抄送，发送后保存到「已发送」。
- **附件**：点击下载，带实时百分比与「已保存」状态，失败可重试。
- **删除**：普通删除进「已删除」，在「已删除」里再删是彻底删除，两种都使用应用内确认弹窗。
- **首次向导**：先测试连接再保存；顶栏齿轮随时可修改，密码留空表示沿用旧密码。
- **Agent CLI**：`scripts/mail.mjs`，`setup / config / status / list / read / send / download / mark / delete` 全部支持 `--json`。
- **中英双语**：侧栏名称与整个面板跟随宿主语言；CLI 跟随 `--lang` 或 `LANG`。
- **主题跟随宿主**：不提供手动明暗切换。
- **移动端布局**：窄于 1024 px 时列表与阅读区切换；点开邮件进入全宽阅读页，左上角可返回列表。
- **Star 快捷入口**：顶栏五角星打开一句简短说明，确认后跳转 GitHub 项目主页。

## 环境要求

| 项目 | 要求 |
| --- | --- |
| 宿主 | DSH `>=0.2.0-rc.2 <0.3.0`（`engines.dsh` 与 `dsh.engines.dsh` 同时声明） |
| Node.js | `>=22` |
| 操作系统 | macOS、Linux、Windows（`dsh.bundle.platforms`） |
| Exchange | 暴露 HTTPS EWS 的 Exchange 或 Exchange Online |
| 安装期构建脚本 | 无 |

EWS 地址必须是 `https://`。NTLM 每次调用都会发送由密码派生的响应，因此明文 HTTP 会被直接拒绝，而不是静默降级。内网自签 CA 可以显式勾选「跳过证书校验」，或把 CA 装进宿主信任链。

## 安装

### 从 npm 安装（推荐）

```bash
dsh plugin --profile web add dsh-exchange-mail
dsh --profile web --dump-config   # 能看到 dsh-exchange-mail 这一层即安装成功
dsh --profile web                 # 重启宿主，侧栏出现「邮件」
```

### 从 GitHub 安装（锁定 commit）

```bash
dsh plugin --profile web add "github:onblog/dsh-exchange-mail#<commit>"
```

仓库里是可直接运行的 JavaScript，git 安装不需要 `prepare` 构建。

### 从本地目录安装

```bash
dsh plugin --profile web add ./dsh-exchange-mail
```

### 卸载

```bash
dsh plugin --profile web remove dsh-exchange-mail
```

## 首次配置

在侧栏打开「邮件」，填写初始化卡片：

| 字段 | 示例 | 说明 |
| --- | --- | --- |
| 邮箱地址 | `you@company.com` | 展示用，也用于推断账号 |
| EWS 地址 | `https://mail.company.com/EWS/Exchange.asmx` | Exchange 的 EWS 端点 |
| 域名 | `COMPANY` | NTLM 域，也可在用户名里写 `COMPANY\you` |
| 用户名 | `you` | 域账号或邮箱前缀 |
| 密码 | `••••••••` | 保存在本机，见下文 |
| 跳过证书校验 | 关闭 | 仅内网自签证书时打开 |

「测试连接」只验证 NTLM 握手并读取收件箱计数，不保存任何东西；「保存并进入」写入账号并打开邮箱。顶栏齿轮可再次修改，密码留空表示沿用旧密码；「清除配置」会弹应用内确认后删除。

配置文件在 `~/.dsh-exchange-mail/config.json`（POSIX 下权限 `0600`），可用 `EXCHANGE_MAIL_HOME` 改目录。接口从不返回密码，只返回 `hasPassword` 与脱敏值。

## 使用

1. 侧栏点「邮件」。没有账号时先显示初始化向导。
2. 左侧是文件夹，中间是邮件列表，右侧是阅读区。
3. 顶栏搜索框（`/` 聚焦）按主题与发件人搜索；「全部 / 未读 / 带附件」在服务端筛选。
4. 选中邮件即可阅读；阅读区底部有「回复 / 转发 / 删除」，删除会先确认。
5. 「写邮件」从右侧打开，可切换纯文本 / HTML、填写抄送并发送；发送后保存到 Exchange「已发送」。
6. 附件点击下载，按钮显示进度百分比；失败可重试。

### 命令行

```bash
node scripts/mail.mjs setup --endpoint https://mail.company.com/EWS/Exchange.asmx \
  --email you@company.com --domain COMPANY --username you --password-stdin
node scripts/mail.mjs config --json
node scripts/mail.mjs status
node scripts/mail.mjs list --filter unread --limit 10
node scripts/mail.mjs read --id <邮件ID>
node scripts/mail.mjs send --to someone@example.com --subject "进度" --text "你好"
node scripts/mail.mjs send --to someone@example.com --subject "进度" --html '<p>你好</p>'
node scripts/mail.mjs download --item <邮件ID> --attachment <附件ID> --out ./文件
node scripts/mail.mjs mark --id <邮件ID> [--unread]
node scripts/mail.mjs delete --id <邮件ID> [--hard]
```

`setup` 默认先验证再保存，`--no-test` 可跳过探测。密码只从 `--password-stdin` 或 `EXCHANGE_MAIL_PASSWORD` 读取，不接受明文命令行参数。所有命令支持 `--json`；`--lang zh|en` 选择 CLI 语言。

宿主会注册 `DSH_EXCHANGE_MAIL_CLI` 与 `DSH_EXCHANGE_MAIL_CONFIG`，并把简短用法注入 Agent 的动态上下文，Agent 可以自行发现 CLI、完成初始化并读写邮件。

### 环境变量

环境变量优先于配置文件：

| 变量 | 含义 |
| --- | --- |
| `EXCHANGE_MAIL_ENDPOINT` | EWS 地址（必须是 `https://`） |
| `EXCHANGE_MAIL_USERNAME` | 登录名（`user` 或 `DOMAIN\user`） |
| `EXCHANGE_MAIL_PASSWORD` | 密码 |
| `EXCHANGE_MAIL_DOMAIN` | NTLM 域 |
| `EXCHANGE_MAIL_EMAIL` | 展示用邮箱 |
| `EXCHANGE_MAIL_DISPLAY_NAME` | 展示名 |
| `EXCHANGE_MAIL_INSECURE_TLS` | `true` 跳过证书校验 |
| `EXCHANGE_MAIL_HOME` | 配置目录，默认 `~/.dsh-exchange-mail` |
| `DSH_EXCHANGE_MAIL_CLI` | CLI 绝对路径，宿主注册给工具与 Agent |
| `DSH_EXCHANGE_MAIL_CONFIG` | 当前账号配置文件路径，宿主注册 |

## HTTP 接口

所有路由都挂在宿主端口的 `/dsh-exchange-mail` 下。`/api/` 下的路径需要宿主登录态；面板 HTML 不做邮箱检查，方便 iframe 在 fetch 读到会话 cookie 前先加载。

| 方法与路径 | 说明 |
| --- | --- |
| `GET /dsh-exchange-mail` | 跳转到面板 |
| `GET /dsh-exchange-mail/panel/` | 邮箱面板（`?theme=dark&lang=en`） |
| `GET /dsh-exchange-mail/api/setup` | 账号公开信息 |
| `POST /dsh-exchange-mail/api/setup/test` | 验证候选账号，不保存 |
| `POST /dsh-exchange-mail/api/setup/save` | 保存并验证账号 |
| `POST /dsh-exchange-mail/api/setup/reset` | 删除账号配置与附件缓存 |
| `GET /dsh-exchange-mail/api/status` | 连接状态与收件箱计数 |
| `GET /dsh-exchange-mail/api/unread?refresh=1` | 侧栏未读数；缓存 45 秒，`refresh=1` 强制回源 |
| `GET /dsh-exchange-mail/api/messages?folder=&offset=&limit=&q=&filter=` | 列出邮件 |
| `GET /dsh-exchange-mail/api/message?id=` | 读一封邮件 |
| `POST /dsh-exchange-mail/api/read` | `{ id, read }` |
| `POST /dsh-exchange-mail/api/delete` | `{ id, hard }` |
| `POST /dsh-exchange-mail/api/send` | `{ to, cc, subject, text, html }` |
| `GET /dsh-exchange-mail/api/attachment?item=&attachment=` | 下载附件 |

错误统一为 `{ "ok": false, "error": { "code": "...", "message": "..." } }`。面板与 CLI 自己翻译 code，`message` 只作兜底。

## 安全边界

- **每个 `/dsh-exchange-mail/api/*` 请求都需要宿主登录态**（`ctx.connection.requestRejection`）。接口不发任何 CORS 头，只服务同源面板。
- **EWS 只允许 HTTPS**。`insecureTls` 是显式开关，只影响证书校验，不是全局静默设置。
- **凭据只留在本机**：POSIX 下 `0600` 文件，或环境变量。接口从不返回密码，只给脱敏值与 `hasPassword`。
- **正文先净化再渲染**：脚本、样式、SVG/MathML、表单、媒体、事件属性、表现型颜色、`class`、`id`、`srcset` 与 `javascript:` 链接都会被移除；链接以 `noopener noreferrer` 打开。
- **外链图片是跟踪风险**：正文里的远程图片会自动加载。如果在意，请在代理层去掉图片，或使用专用账号。
- **NTLMv2 是旧协议**：Exchange Online 正在转向 Modern Auth / OAuth。本插件面向仍暴露 EWS + NTLM 的部署，且必须走 TLS。
- **无遥测**：插件不向任何第三方上报，也不把邮件发到 EWS 之外的地方。
- **附件缓存**：附件在内存里保留十分钟（总量 32 MB），避免内嵌图片重复握手；账号变更、重置与插件卸载时清空。

## 常见问题

| 现象 | 排查 |
| --- | --- |
| `401` / `EWS_CREDENTIALS` | 检查域名、用户名与密码；可在用户名里写 `DOMAIN\user`；确认账号未被锁定。 |
| `EWS_AUTH` | 服务器没有返回 NTLM 挑战。该端点可能需要 Modern Auth/OAuth，或指向了错误的虚拟目录。 |
| `502` / `EWS_UNREACHABLE` / 超时 | 检查 VPN 或网络、EWS 地址（包含 `/EWS/Exchange.asmx`）以及 TLS 证书链。 |
| 内网自签证书 | 只为该账号打开「跳过证书校验」，或把内网 CA 装进宿主信任链；不要退回明文 HTTP。 |
| `409` / `NOT_CONFIGURED` | 重新走初始化向导或 `mail.mjs setup`；检查环境变量是否完整。 |
| 英文界面出现中文服务端错误 | 未识别的 EWS Fault 会按 Exchange 原文透传，需要看服务端返回的具体原因。 |

## 目录结构

```text
lib/
  index.js       宿主入口：路由、登录检查、Agent 提示、shell 环境
  api.js         HTTP 层：面板资源、setup/status/mail 接口、附件缓存
  config.js      账号存储（0600）与 EXCHANGE_MAIL_* 覆盖
  ews.js         EWS SOAP 调用与 NTLM 握手
  ntlm.js        NTLMv2 Type 1/2/3 报文
  md4.js         NT 哈希需要的 MD4
  xml.js         极简、忽略命名空间前缀的 XML 解析器
  errors.js      稳定错误码与 HTTP 映射
  cli-i18n.js    CLI 字典与语言检测
  client.js      侧栏入口、iframe、主题/语言桥接
public/
  index.html     邮箱面板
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

插件只使用宿主公开扩展点：`webServer.register`、`connection.requestRejection`、`slots`、`locale`、`shellEnv`、`systemPrompt`。

NTLM/EWS 握手、请求生命周期与模块边界见 [docs/zh-CN/architecture.md](docs/zh-CN/architecture.md)。

## 开发与测试

```bash
npm test          # Node 测试：NTLM、SOAP、EWS、配置、接口、i18n、CLI
npm run verify    # 清单 / 语言包 / 详情 / 图标 / 截图 / 仓库卫生
npm run check     # 以上两项
npm pack --dry-run
```

没有 Exchange 账号时，可以用任意静态服务器打开 `public/` 做界面检查：

```text
http://127.0.0.1:8080/index.html?demo=1&lang=zh
http://127.0.0.1:8080/index.html?demo=1&lang=en
```

demo 模式不会调用接口。真实账号需要手动验证：初始化、列表、阅读、写信、附件下载、删除与语言切换。

CI 在 Ubuntu、macOS、Windows 上跑 Node 22 与 24，并检查打包文件清单。

改包名时必须同步改三处：`package.json` 的 `name`、`lib/client.js` 里 `__ModuleLoader__.load` 的 `id`、`cordis.patch.yml` 中插件行的 `name`。

## 尚未实现

- 草稿编辑：草稿箱只读。
- 发信附件；写信里的内嵌图片不会上传。
- 日历、共享邮箱与代理邮箱。
- 正文全文搜索与任意 Exchange 文件夹搜索。
- Modern Auth / OAuth、IMAP、SMTP。
- EWS 代理设置；插件走 Node 直连 HTTPS。

## 第三方组件

运行时没有第三方依赖。NTLMv2、MD4、SOAP 与面板都在本仓库实现，图标为原创。

## 许可证

Copyright (C) 2026 Martin。

本项目以 [GNU Affero General Public License v3.0 only](LICENSE)（`AGPL-3.0-only`）发布。你可以自由使用、修改和再分发；通过网站提供修改版时，必须同时以同一许可证提供源代码，且不提供任何担保。

如果无法遵守 AGPL（例如闭源分发，或托管修改版但不公开源码），可以单独洽谈商业授权。请通过 [GitHub](https://github.com/onblog) 联系作者。
