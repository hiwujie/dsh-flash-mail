# dsh-exchange-mail

DSH 侧边栏里的 **Exchange** 邮箱：邮件列表、阅读、写信、附件，外加一套让 Agent 读写同一账号的 CLI。任何暴露 EWS 的 Exchange 或 Exchange Online 都能用，不绑定某一家公司。

## 首次使用

面板打开的是初始化卡片，而不是空邮箱：

- **字段**：邮箱地址、EWS 地址（形如 `https://mail.company.com/EWS/Exchange.asmx`）、NTLM 域名、用户名、密码，以及内网自签证书时用的「跳过证书校验」。
- **测试连接**：只做 NTLM 握手并读取收件箱计数，不保存任何东西。
- **保存并进入**：写入 `~/.dsh-exchange-mail/config.json`（POSIX 下权限 0600）并进入邮箱。
- 顶栏**齿轮**随时可重新打开；密码留空表示沿用已保存的密码，「清除配置」会弹出应用内确认后删除账号。

同样的账号也可以由 CLI 创建：`mail.mjs setup --password-stdin`，默认先验证再保存。

## 界面

- **文件夹**：收件箱、已发送、草稿、已删除。每页 30 封，滚到底自动加载更早的邮件。
- **列表**：未读圆点、发件人、主题、摘要、附件标记、时间；全部 / 未读 / 带附件与搜索都在服务端完成。
- **阅读区**：主题、发件人与时间；正文经净化后由面板统一排版，明暗主题都可读。`cid:` 内嵌图片通过附件接口解析，外链图片自动加载，失效图片替换成一行说明。
- **附件**：正文下方列出文件名、大小与类型；点击即下载，按钮显示实时百分比与「已保存」，失败可重试。
- **写信**：纯文本或 HTML（加粗、斜体、下划线、列表、链接），支持抄送，发送后保存到「已发送」。
- **删除**：普通删除进「已删除」，在「已删除」里再删是彻底删除，两种都使用面板自绘的确认弹窗。
- **未读角标**：服务端精确数字；读信后本地立即减 1，两秒后与服务端核对。
- **侧栏角标**：宿主侧栏的「邮件」图标显示未读总数；面板读信或删除后立即回推，其余时间每 60 秒轮询，宿主侧缓存 45 秒。
- **中英双语**：侧栏名称与整个面板跟随宿主语言（中文 / English）。
- **移动端**：窄于 1024 px 时列表与阅读区变成两个视图；点开邮件进入全宽阅读页，左上角可返回列表。

## 快捷键

| 按键 | 作用 |
| --- | --- |
| `/` | 聚焦搜索框 |
| `Esc` | 关闭写信面板或当前弹窗 |
| 初始化页 `Enter` | 保存并进入 |

## CLI

`scripts/mail.mjs` 把面板能力搬到终端，供人和 Agent 使用：

- `setup`、`config`、`status`
- `list --folder --limit --offset --filter --query`
- `read --id [--html] [--inline]`
- `send --to --cc --subject --text | --html | --html-file | --stdin`
- `download --item --attachment --out`
- `mark --id [--unread]`
- `delete --id [--hard]`

所有命令支持 `--json`；`--lang zh|en` 或 `LANG` 决定 CLI 语言。宿主会注册 `DSH_EXCHANGE_MAIL_CLI` 并注入简短用法，Agent 可以自行发现 CLI、完成初始化并读写邮件。

## 配置优先级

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

## 实现说明

- 纯 Node：NTLMv2 与 SOAP 都在仓库内实现，不依赖 Python 或原生模块。
- NTLM 是按连接认证的，因此每次调用都在固定 `maxSockets=1` 的 keep-alive 连接上完成握手，并强制 HTTP/1.1。
- 正文渲染前会移除脚本、样式、SVG/MathML、事件属性与 `javascript:` 链接。
- `/dsh-exchange-mail/api/*` 需要宿主登录态；面板是同源页面，没有登录态的接口请求会被拒绝。
- 附件与内嵌图片走该认证路由，并在内存里缓存十分钟。

## 限制

- 草稿箱只读；发信暂不支持附件。
- 搜索只覆盖主题与发件人。
- 不支持日历、共享邮箱与代理邮箱。
- 每次请求都重新握手（局域网约 100–200 毫秒）。
- 正文里的外链图片会自动加载，可能构成跟踪像素。

## 许可证

`AGPL-3.0-only`，无法遵守 AGPL 的场景可另行洽谈商业授权。
