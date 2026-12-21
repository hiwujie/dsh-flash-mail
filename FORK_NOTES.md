# 二次开发说明（FORK_NOTES）

本仓库是 [onblog/dsh-exchange-mail](https://github.com/onblog/dsh-exchange-mail) 的二次开发衍生版本。

- 上游基线：`main` 分支 commit `fc62b35`（版本 `0.2.7`），完整历史已拉取。
- 许可证：`AGPL-3.0-only`，与上游一致，`LICENSE` 未改动。
- 原始版权：Martin（上游作者）；衍生修改部分版权归本仓库维护者。
- Git remote：`upstream` 指向 `https://github.com/onblog/dsh-exchange-mail.git`；`origin` 指向本 fork `https://github.com/hiwujie/dsh-exchange-mail.git`。

## 包名与仓库

2026-12-21 已将占位符替换为真实值：

| 项目 | 当前值 |
| --- | --- |
| `@hiwujie/dsh-exchange-mail` | npm 包名 / DSH 插件 id |
| `hiwujie/dsh-exchange-mail` | GitHub 仓库（README 链接、`package.json` 的 repository / homepage / bugs、面板里的项目链接等） |

如果以后要再次改名或迁移仓库（脚本读取当前 `package.json` 的 `name` 与 `repository` 作为旧值）：

```bash
npm run rename -- --name @新scope/dsh-exchange-mail --repo https://github.com/新用户名/dsh-exchange-mail
npm run check
npm pack --dry-run
```

`scripts/rename.mjs` 会改写 `package.json`、`package-lock.json`、`cordis.patch.yml`、`lib/index.js`、`lib/client.js`、`public/mail.js`、`test/index.test.mjs`、`scripts/verify.mjs`、`README*.md`、`detail/`、`docs/`、`locale/en.json`、`SECURITY.md`、`AGENTS.md`、`CHANGELOG.md` 与本文件中的包名/仓库引用，不会动 `scripts/rename.mjs` 自身和上游署名链接。改名后记得同步 `git remote set-url origin` 与 GitHub 仓库地址。

## 与上游共用的标识（重要）

以下标识**有意保留与上游一致**，因此本 fork 不能和上游 `dsh-exchange-mail` 在同一个 DSH profile 里同时启用（路由前缀会冲突，配置目录也会共用）：

- 路由前缀 `/dsh-exchange-mail`（`lib/index.js`、`lib/api.js`、`lib/client.js`、`public/mail.js`、`public/index.html`）
- 配置/缓存目录 `~/.dsh-exchange-mail` 与 `EXCHANGE_MAIL_HOME`
- 环境变量 `DSH_EXCHANGE_MAIL_CLI`、`DSH_EXCHANGE_MAIL_CONFIG`、`EXCHANGE_MAIL_*`
- CLI 命令名 `dsh-exchange-mail`（`package.json` 的 `bin`）
- 内部槽位 key `dsh-exchange-mail` 与 iframe id

测试本 fork 前，先从目标 profile 卸载或停用上游 `dsh-exchange-mail`。只有确实需要两者并存或彻底去品牌化时，才统一改这些标识（改动范围见 `AGENTS.md` 的 Metadata 一节）。`package.json` 的 `name`、`lib/client.js` 的模块 `id`、`cordis.patch.yml` 插件行的 `name` 三处必须始终一致。

## 本地开发与验证

```bash
npm ci
npm test            # Node 测试：EWS、NTLM、SOAP、IMAP、配置、接口、i18n、CLI 等
npm run verify      # 清单、许可证、locale、README、图标、打包元数据检查
npm run check       # 以上两步
npm pack --dry-run  # 确认实际打包文件
```

开发期可以不发布：`npm pack` 后用本地目录/压缩包安装到 DSH 验证。

## 发布到 npm 清单（AGPL-3.0-only）

- [ ] 确认包名 `@hiwujie/dsh-exchange-mail` 与仓库 `hiwujie/dsh-exchange-mail` 在所有位置一致（三处插件 id 同步）；如需再改名用 `npm run rename`。
- [ ] 更新 `package.json` 的 `version`（当前 `0.2.7`）和 `CHANGELOG.md`。
- [ ] 确认 `README.md` / `README.zh-CN.md` 的安装命令、截图地址、仓库链接都指向新仓库，且**保留**上游署名链接和 fork 说明。
- [ ] 确认 `LICENSE` 未改动、`license` 字段仍是 `AGPL-3.0-only`；给继续修改的源文件补上带日期的修改说明。
- [ ] `npm run check`、`npm pack --dry-run` 全绿；未新增 install 脚本（`verify` 会拒绝）。
- [ ] `npm login` 后执行 `npm publish --access public`（scoped 包默认私有，必须显式 `--access public`；`publishConfig.access` 已设为 `public`）。
- [ ] 打 tag 并推送：`git tag vX.Y.Z && git push origin main --tags`。
- [ ] 发布后保持完整对应源码可获取（AGPL 的要求）；通过网站提供修改版时还要向用户提供源码地址。
- [ ] 不要改为闭源或添加禁止商用等额外限制。上游作者 Martin 的商业授权只覆盖上游项目；本 fork 无权授予商业授权，需要闭源请直接联系上游作者。

## 本次初始化修改（2026-12-21）

- `package.json` / `package-lock.json`：`name` 改为 `@hiwujie/dsh-exchange-mail`，`repository` / `homepage` / `bugs` 与 `dsh.*` 元数据指向 fork 仓库 `hiwujie/dsh-exchange-mail`，新增 `rename` 脚本；`version` 暂保持 `0.2.7`。
- `cordis.patch.yml`：插件行 `name` 改为带引号的 `'@hiwujie/dsh-exchange-mail'`，行 `id` 保持 `dsh-exchange-mail`。
- `lib/client.js`：`__ModuleLoader__.load` 的 `id` 改为 `@hiwujie/dsh-exchange-mail`；`lib/index.js`：导出 `name` 同步改名。
- `test/index.test.mjs`：插件名断言改为新包名。
- `scripts/verify.mjs`：允许 scoped 包名与 fork 仓库地址，并强制要求两份 README 保留新包名和上游署名链接；`cordis.patch.yml` 校验兼容带引号的 YAML 值。
- `public/mail.js`：面板里的项目链接改为 fork 仓库。
- `README.md` / `README.zh-CN.md`：新增衍生版本声明、许可证署名与兼容性说明，安装命令改用新包名；`detail/`、`docs/`、`locale/en.json`、`SECURITY.md`、`AGENTS.md`、`CHANGELOG.md` 相应更新。
- 新增 `scripts/rename.mjs` 与 `FORK_NOTES.md`。
- 功能代码未做行为改动。
