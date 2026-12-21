# 二次开发说明（FORK_NOTES）

本仓库是 [onblog/dsh-exchange-mail](https://github.com/onblog/dsh-exchange-mail) 的二次开发衍生版本，现已全面更名为 **dsh-flash-mail**。

- 上游基线：`main` 分支 commit `fc62b35`（版本 `0.2.7`），完整历史已拉取。
- 许可证：`AGPL-3.0-only`，与上游一致，`LICENSE` 未改动。
- 原始版权：Martin（上游作者）；衍生修改部分版权归本仓库维护者。
- Git remote：`upstream` = `https://github.com/onblog/dsh-exchange-mail.git`；`origin` = `https://github.com/hiwujie/dsh-flash-mail.git`。

## 当前包名与全部标识（2026-12-21 已改名）

| 项目 | 当前值 |
| --- | --- |
| npm 包名 / DSH 插件 id | `dsh-flash-mail` |
| GitHub 仓库 | `https://github.com/hiwujie/dsh-flash-mail` |
| 插件行 id 与 name（`cordis.patch.yml`） | `dsh-flash-mail` |
| 客户端模块 id / 槽位 key / NS | `dsh-flash-mail` |
| 路由前缀 | `/dsh-flash-mail`（面板 `/dsh-flash-mail/panel/`，API `/dsh-flash-mail/api/*`） |
| 配置与缓存目录 | `~/.dsh-flash-mail`（`config.json`、`cache/`、`cache.key`） |
| CLI 命令名 / `bin` 键 | `dsh-flash-mail` |
| 环境变量（用户设置） | `FLASH_MAIL_HOME`、`FLASH_MAIL_ENDPOINT`、`FLASH_MAIL_USERNAME`、`FLASH_MAIL_PASSWORD`、`FLASH_MAIL_DOMAIN`、`FLASH_MAIL_EMAIL`、`FLASH_MAIL_DISPLAY_NAME`、`FLASH_MAIL_INSECURE_TLS` |
| 环境变量（宿主注册） | `DSH_FLASH_MAIL_CLI`、`DSH_FLASH_MAIL_CONFIG` |
| 消息 source 标签 / iframe id | `dsh-flash-mail-host`、`dsh-flash-mail-panel` / `dsh-flash-mail-frame` |
| 图标 SVG 内部 id / aria-label | `dsh-flash-mail` |

### 与上游的关系

- 所有插件 id、路由、配置目录、CLI 名与内部标识均已与上游区分，**本 fork 可以与上游 `dsh-exchange-mail` 插件同时启用**（侧栏会出现两个「邮件」入口，各自使用独立的配置与未读状态）。
- 上游的 `~/.dsh-exchange-mail` 配置目录不会被读取；如需复用已有账号，把其中的 `config.json` 复制到 `~/.dsh-flash-mail/config.json`（保持 0600 权限），或在面板里重新初始化。
- 未改名的部分：provider 值（`exchange` 等）、EWS/IMAP 协议实现与功能逻辑。
- 已改名的源文件顶部保留原始版权与修改日期说明。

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

## 发布到 npm 清单（AGPL-3.0-only）

- [ ] 确认包名 `dsh-flash-mail` 与仓库 `hiwujie/dsh-flash-mail` 在 `package.json`、`cordis.patch.yml`、README 与文档中一致；三处插件 id 同步。
- [ ] 更新 `package.json` 的 `version`（当前 `0.2.7`；改名并改动内部标识后建议升到 `0.3.0` 之类）和 `CHANGELOG.md`。
- [ ] 确认两份 README 的安装命令、截图地址、仓库链接指向新仓库，且**保留**上游署名链接和 fork 说明。
- [ ] 确认 `LICENSE` 未改动、`license` 字段仍是 `AGPL-3.0-only`；给继续修改的源文件补上带日期的修改说明。
- [ ] `npm run check`、`npm pack --dry-run` 全绿；未新增 install 脚本（`verify` 会拒绝）。
- [ ] 本机 npm 尚未登录（`npm whoami` 报 `ENEEDAUTH`）：先 `npm login`（或配置 npm 网站的 granular access token，需 publish 权限，不要把 token 发到对话里）。
- [ ] `npm publish`（`dsh-flash-mail` 未加 scope，默认公开；`publishConfig.access` 已设为 `public`；若以后改成 scoped 包名则需 `--access public`）。
- [ ] 打 tag 并推送：`git tag vX.Y.Z && git push origin main --tags`。
- [ ] 发布后保持完整对应源码可获取（AGPL 的要求）；通过网站提供修改版时还要向用户提供源码地址。
- [ ] 不要改为闭源或添加禁止商用等额外限制。上游作者 Martin 的商业授权只覆盖上游项目；本 fork 无权授予商业授权，需要闭源请直接联系上游作者。

## 本次初始化修改（2026-12-21）

- 从 `onblog/dsh-exchange-mail` 克隆（完整历史，上游基线 `fc62b35`）；`upstream` 保留上游 remote，`origin` 指向 `https://github.com/hiwujie/dsh-flash-mail.git`。
- npm 包名、插件 id 改为 `dsh-flash-mail`；GitHub 仓库由 `hiwujie/dsh-exchange-mail` 改名为 `hiwujie/dsh-flash-mail`；`package.json` 元数据同步。
- 内部标识全部改名：路由前缀 `/dsh-flash-mail`、配置目录 `~/.dsh-flash-mail`、CLI `dsh-flash-mail`、环境变量 `FLASH_MAIL_*` / `DSH_FLASH_MAIL_*`、槽位 key、消息 source、iframe id、effect/locale 名称、IMAP clientInfo、图标 SVG id。
- `scripts/verify.mjs` 允许 scoped/未 scoped 包名与 fork 仓库地址，强制两份 README 保留新包名和上游署名链接，`cordis.patch.yml` 校验兼容带引号 YAML 值。
- 新增 `scripts/rename.mjs`（包名/仓库引用替换）；`README*.md` 新增衍生版本声明、许可证署名与共存说明；`detail/`、`docs/`、`locale/en.json`、`SECURITY.md`、`AGENTS.md`、`CHANGELOG.md` 同步更新。
- 未改动功能逻辑。
