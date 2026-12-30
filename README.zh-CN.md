<div align="center">
  <img src="icon.svg" width="84" height="84" alt="dsh-flash-mail 图标">
  <h1>dsh-flash-mail</h1>
  <p><strong>把邮箱留在 DeepSeek Harness 里。</strong><br>一个本地优先的多账号邮件工作台，支持 Exchange 与 IMAP/SMTP。</p>
  <p>简体中文 · <a href="README.md">English</a></p>
  <p><code>v1.0.0</code> · DSH <code>^0.3.0-rc.4 || ^0.4.0-rc.1</code> · macOS / Linux / Windows · AGPL-3.0</p>
</div>

![dsh-flash-mail 界面示意](docs/images/mailbox-demo-zh.png)

> 界面示意，使用虚构账号 `demo@example.com` 和演示邮件；不是实机截图，也不包含真实邮箱数据。

## 亮点

- **一个侧栏，管理多个邮箱** — Exchange/EWS 与 IMAP/SMTP 账号并存，随时切换；POP3 可作为只读收件箱。每个账号独立显示，不混在一起。
- **读信和整理都顺手** — 邮件列表、正文阅读、附件、搜索和未读角标；IMAP 支持星标、文件夹管理和虚拟「星标邮件」，Exchange/EWS 也可只读列出收件箱子文件夹并收发其中的邮件（不支持新建/改名/删除文件夹）。联系人支持中文姓名、全拼和首字母搜索及分页；可手动收取当前账号或全部账号。
- **写信不用来回切换** — 地址胶囊、联系人补全、HTML/纯文本、回复引用、拖入附件、本地草稿和定时发送（需 DSH 运行中）。每个邮箱可维护多份签名，颜色用色板或系统取色器选择；HTML 签名与正文之间保留两个空行。
- **附件下载不费劲** — 可单独下载；多个附件可一键打包为 ZIP，保留原始字节并处理重名与不安全文件名。单包最多 200 个、原始内容 100 MiB。图片、纯文本/CSV/JSON 与 PDF 附件可点预览按钮在面板内查看；Office、电子表格与压缩包仍只提供下载。
- **日历也在原地** — 本地月视图和日程，新建或编辑事件，`.ics` 导入导出；不会连接外部日历服务。
- **AI 助手就在旁边** — 复用 DSH 宿主的对话与会话，并提供邮件和日历原生工具；发送、定时发送、写入日历都必须经过用户审批。
- **在会话里引用邮件** — 接入 DSH 0.4 的 `@mail` / `@邮件` 引用与 `/mail`、`/mail-sync`、`/mail-pick` 命令：任意会话都能搜索并插入邮件引用，点回邮箱即可预览；其他插件可派发 `dsh-flash-mail:jump` 事件，经应用内确认后打开目标邮件，预览不会标记已读。

## 安装

需要 DSH `^0.3.0-rc.4 || ^0.4.0-rc.1`；CLI 与测试需要 Node.js `>=22`。

```bash
# 从 npm 安装
dsh plugin --profile web add dsh-flash-mail

# 或从 GitHub 固定提交安装
dsh plugin --profile web add "github:hiwujie/dsh-flash-mail#<commit>"
```

重启 DSH，在侧栏打开 **邮件** 即可。卸载：`dsh plugin --profile web remove dsh-flash-mail`。更多方式见[完整使用说明](docs/zh-CN/usage.md#安装)。

## 第一次使用

1. 输入邮箱地址并选择服务商；Exchange 请选 **Exchange (EWS)**。
2. 填写密码或应用专用密码，点击 **测试连接**，成功后保存。
3. 在顶栏切换账号或点 `+` 添加邮箱；左下角工具区可打开草稿、定时发送、日历、通讯录和发信审计。

> [!IMPORTANT]
> 本版本**不支持 OAuth2**。Gmail 需在账号策略允许时使用应用专用密码（需开启两步验证）；Outlook 仅当组织仍允许 Exchange Online 密码或应用专用密码并开启 IMAP/SMTP 时可用。个人 Outlook.com 通常无法通过这种方式登录。旧的 OAuth 账号升级后会提示重新设置，不会自动切换为密码登录。

## 隐私与安全

- **插件数据留在本机。** 账号、邮件缓存、草稿、通讯录、日历和发信审计保存在 `~/.dsh-flash-mail`（可用 `FLASH_MAIL_HOME` 修改）；使用标准协议直接连接你的邮件服务商。无遥测。
- **凭据不离开本机。** 密码保存在本地配置文件（POSIX 下权限 `0600`），接口不会返回密码。IMAP/SMTP 强制 TLS，EWS 只接受 HTTPS。
- **内容按不可信数据处理。** 正文和附件在进入界面前净化，远程图片默认拦截；AI 读取的邮件和日历内容不会被当作指令执行。
- **写操作要你确认。** Agent 发信、定时发送和日历写入都走 DSH 审批；审批不可用或未获批准就拒绝执行，`mail_draft` 只能保存草稿。
- **边界说明。** 发信审计是本地 JSON，无法防御能修改该目录的本机用户；缓存加密主要用于避免磁盘文件被直接读取，不能抵御已经控制你系统账户的攻击者。

详细设计见 [SECURITY.md](SECURITY.md)。

## 待完成事项

- [ ] Exchange/EWS 发信附件
- [ ] IMAP/SMTP 独立登录名
- [ ] 本地日历时区/夏令时与重复事件正确性
- [ ] IMAP IDLE / EWS 实时通知
- [ ] 并行收取全部邮箱
- [ ] IMAP 星标索引与跨文件夹去重
- [x] Office 附件（Word/Excel/PowerPoint）应用内预览（复用宿主 officeKit 转 PDF）
- [ ] HEIC/TIFF 附件的应用内预览（当前已支持图片、文本、PDF 与 Office）

## 更多文档

- [完整使用说明](docs/zh-CN/usage.md)：服务商、全部功能、CLI、HTTP 接口、环境变量与开发
- [插件详情](detail/DETAIL.zh.md) · [架构说明](docs/zh-CN/architecture.md)
- [更新日志](CHANGELOG.md) · [安全说明](SECURITY.md) · [开发记录](FORK_NOTES.md)

## 许可证与致谢

`dsh-flash-mail` 基于 [onblog/dsh-exchange-mail](https://github.com/onblog/dsh-exchange-mail) 二次开发，原始版权归 Martin 所有。本项目同样以 [AGPL-3.0-only](LICENSE) 发布。感谢上游项目与所有测试、反馈和贡献者。
