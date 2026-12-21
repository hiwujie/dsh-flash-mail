# @hiwujie/dsh-exchange-mail

DSH 侧栏里的 **Exchange（EWS）+ IMAP/SMTP 通用邮箱**。可以保存多个账号，在顶栏下拉切换，面板与 Agent CLI 共用同一份本地账号。界面只显示当前邮箱，不做聚合。

## 首次使用

首次打开是初始化卡片：

- **服务商** — Gmail、QQ / Foxmail、163、126、Yeah、Outlook、iCloud、Yahoo、Exchange（EWS）或自定义 IMAP/SMTP。预设只填服务器主机与端口；邮箱域名会推断服务商，Exchange 需要手动选择。
- **IMAP/SMTP** — 邮箱、密码或授权码、IMAP/SMTP 主机与端口、可选的跳过证书校验。
- **Exchange** — EWS 地址（如 `https://mail.company.com/EWS/Exchange.asmx`）、NTLM 域名、用户名与密码。
- 「测试连接」只验证 EWS 或 IMAP+SMTP，不保存。
- 「保存并进入」写入 `~/.dsh-exchange-mail/config.json`（POSIX 下 0600）并进入邮箱。
- 齿轮编辑当前账号；「添加其他邮箱」新增；「删除当前邮箱」只删除当前账号。编辑时密码留空表示沿用旧密码。顶栏下拉切换账号。

旧版单 Exchange 配置会在首次读取时自动迁移为账号列表。

## 界面

- **文件夹**：收件箱、已发送、草稿、已删除。IMAP 优先特殊用途标记，缺失时按常见名称回退；EWS 使用 Exchange 保留文件夹。
- **列表**：未读标记、发件人、主题、摘要、附件标记、时间；全部 / 未读 / 带附件与搜索都在服务端完成。
- **阅读区**：发件人、主题与时间；正文净化后展示，`cid:` 内嵌图片走附件接口，外链图片自动加载，失效图片降级为占位。
- **附件**：名称、大小、类型；点击下载，显示进度，失败可重试。
- **写信**：纯文本或 HTML，支持抄送。Exchange 发送后保存到「已发送」；IMAP 是否保存由服务商决定。
- **删除**：普通删除进「已删除」；在「已删除」里再删会彻底删除（EWS）或硬删除（IMAP），都使用应用内确认。
- **未读角标**：宿主侧栏显示当前账号未读数；面板读信/删除后立即回推，宿主每 60 秒轮询一个 45 秒缓存接口。角标增加或切回面板时会核对邮箱计数，旧列表会被刷新。
- **中英双语与响应式**：跟随宿主语言与主题；窄屏下列表与阅读区切换，左上角返回列表。
- **不重复加载**：切换到 DSH 其他面板时只是隐藏邮箱；切回来会保留账号、文件夹、搜索、选中邮件、滚动位置和未写完的邮件。
- **再次打开更快**：列表与正文同时缓存在内存和加密磁盘缓存中（列表 5 分钟、正文 30 天），DSH 重启后热缓存仍在。IMAP 账号在使用期间复用一条已认证连接；手动刷新仍获取最新列表。空闲连接会正常登出；异步 socket 错误会被捕获并丢弃，不会导致宿主退出。

## Agent CLI

`scripts/mail.mjs` 提供同样的操作：

- `accounts`、`use <id|email>`
- `setup --provider ... --password-stdin`（Exchange 另需 `--endpoint`、`--domain`、`--username`）
- `config`、`status`
- `list`、`read`、`send`、`download`、`mark`、`delete`
- `--account <id|email>`、`--json`、`--lang zh|en`

宿主会注册 `DSH_EXCHANGE_MAIL_CLI` / `DSH_EXCHANGE_MAIL_CONFIG`，并注入简短用法提示。

## 配置

配置文件为 `~/.dsh-exchange-mail/config.json`，可用 `EXCHANGE_MAIL_HOME` 改目录。账号列表与当前账号只保存在本机；接口只返回脱敏地址与 `hasPassword`。

无界面 Exchange 场景可用 `EXCHANGE_MAIL_ENDPOINT`、`EXCHANGE_MAIL_USERNAME`、`EXCHANGE_MAIL_PASSWORD`、`EXCHANGE_MAIL_DOMAIN`、`EXCHANGE_MAIL_EMAIL`、`EXCHANGE_MAIL_DISPLAY_NAME`、`EXCHANGE_MAIL_INSECURE_TLS` 覆盖当前 Exchange 账号。CLI `setup` 也读取 `EXCHANGE_MAIL_PASSWORD`。

## 安全与限制

- `/dsh-exchange-mail/api/*` 需要宿主登录态。Exchange 只允许 HTTPS；IMAP/SMTP 要求 TLS/STARTTLS。`insecureTls` 只关闭证书校验。
- 正文先净化再渲染：脚本、样式、SVG/MathML、表单、事件属性与 `javascript:` 链接都会被移除。
- 正文外链图片可能构成跟踪像素。
- 附件在内存里缓存十分钟，总量 32 MB，按账号隔离。列表与正文还会写入 `~/.dsh-exchange-mail/cache`，使用 AES-256-GCM + gzip 加密；文件与本地密钥权限为 0600，目录为 0700。删除该目录即可清空缓存。
- 不支持 OAuth2 / Modern Auth、日历、共享邮箱和跨账号聚合。
- 草稿只读；发信不支持附件；搜索只覆盖主题与发件人。
- IMAP 带附件筛选需要读取 BODYSTRUCTURE，超大邮箱可能较慢。

## 许可证

`AGPL-3.0-only`，无法遵守 AGPL 的场景可另行洽谈商业授权。
