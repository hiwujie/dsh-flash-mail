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

## 发布（Trusted Publishing / OIDC）

`dsh-flash-mail@0.3.0` 已于 2026-12-21 发布到 npm；Trusted Publishing 已配置（npm 包 → Trusted Publisher：GitHub Actions，仓库 `hiwujie/dsh-flash-mail`，workflow 文件 `publish.yml`，允许 publish）。以后发版走 GitHub Actions 的 OIDC 发布，不需要 `NPM_TOKEN`：

1. 修改 `package.json` 的 `version` 与 `CHANGELOG.md`（当前 `0.3.0`），`npm run check` 确认通过。
2. 提交并推送 `main`。
3. 打 tag 并推送：`git tag vX.Y.Z && git push origin main --tags`。
4. 在 GitHub 创建并发布对应的 Release（tag 选 `vX.Y.Z`）。`.github/workflows/publish.yml` 会校验 tag 与 `package.json` 版本一致，然后 `npm ci` + `npm publish`（OIDC 换取发布权限，自动生成 provenance）。
5. 也可在 GitHub Actions 页面手动 `workflow_dispatch` 发布，但目标版本必须尚未发布过。
6. 发布后确认：`npm view dsh-flash-mail version`。

注意事项：

- 只有首次发布必须手动过 2FA；`dsh-flash-mail@0.3.0` 已完成首发布，OIDC 已实测可用（用已存在的 0.3.0 触发 `workflow_dispatch`，认证通过、仅因版本已存在而失败）。
- `npm trust` 配置操作要求交互式 2FA，带 bypass 2FA 的 granular token 不能操作 trust API。
- 本机 `~/.npmrc` 目前仍是临时 bypass token `dsh-temp`（2026-12-28 过期）。OIDC 生效后可在 npm 网站撤销 `dsh-temp` 与旧的 `dsh` token；本地手动 `npm publish` 仍需要 2FA OTP 或带 bypass 2FA 的 token。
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
