# 架构

`dsh-exchange-mail` 是一个 DSH 组合包，在同一套 EWS 客户端之上提供三个入口：

1. 侧边栏面板，以同源普通页面提供。
2. 面板使用的 JSON 接口，挂在 `/dsh-exchange-mail/api/*`。
3. 终端与 Agent 使用的 CLI（`scripts/mail.mjs`）。

没有构建步骤，也没有运行时依赖。仓库里就是可直接运行的 ESM 与浏览器 JavaScript。

## 模块划分

| 文件 | 作用 |
| --- | --- |
| `lib/index.js` | 宿主入口：注册路由前缀、登录态检查、Agent 提示与 `DSH_EXCHANGE_MAIL_CLI`。 |
| `lib/api.js` | HTTP 层：面板静态资源、setup/status/mail 接口、附件缓存、CSP。 |
| `lib/config.js` | 账号存储：`~/.dsh-exchange-mail/config.json`（0600）、`EXCHANGE_MAIL_*` 覆盖、原子写入。 |
| `lib/ews.js` | EWS SOAP 调用与 NTLM 握手。 |
| `lib/ntlm.js` | NTLM Type 1/2/3 报文（NTLMv2）。 |
| `lib/md4.js` | NT 哈希需要的 MD4；Node 的 OpenSSL 3 已不再提供。 |
| `lib/xml.js` | 极简、忽略命名空间前缀的 XML 解析器与转义。 |
| `lib/errors.js` | 稳定错误码与 HTTP 错误响应。 |
| `lib/cli-i18n.js` | CLI 字典与语言检测。 |
| `lib/client.js` | 浏览器侧栏入口：挂载面板 iframe，转发主题与语言。 |
| `public/index.html` | 面板结构。 |
| `public/mail.css` | 面板设计 token 与布局。 |
| `public/i18n.js` | 中英文字典与静态文案绑定。 |
| `public/mail.js` | 面板运行时：列表、阅读、写信、初始化、弹窗、附件。 |

## NTLM 与 EWS

NTLM 认证的是 TCP/TLS 连接，而不是单个请求。因此客户端固定单 socket keep-alive（`maxSockets: 1`）、强制 HTTP/1.1，并在每次逻辑调用中完成握手：

1. 发送 `Authorization: NTLM <Type 1>`，请求体为空。
2. 读取 `WWW-Authenticate: NTLM <Type 2>` 挑战。
3. 用 NTLMv2 生成 Type 3：MD4 口令哈希、`UPPER(user) + domain` 的 HMAC-MD5、随机客户端挑战，以及服务器提供时的 `AV_TIMESTAMP`。
4. 在同一 socket 上重新发送 SOAP 正文。

每次调用新建并销毁 agent。这样实现简单，也不会在账号之间共享可变的认证状态；代价是每个请求都要重新握手（局域网约 100–200 毫秒）。

SOAP 响应由仓库内的 XML 解析器处理：命名空间前缀被剥掉，调用方按本地名匹配。`ResponseClass` 非 `Success` 与 SOAP Fault 都会转成 `MailError`。

## HTTP 边界

宿主适配层只注册一个前缀 `/dsh-exchange-mail`。面板 HTML 是公开静态资源；`/dsh-exchange-mail/api/` 下的每个请求先调用 `ctx.connection.requestRejection`，没有宿主登录态时直接返回它的状态码。

面板与接口同源。接口不发任何 CORS 头，统一 `cache-control: no-store` 与 `x-content-type-options: nosniff`；HTML 带严格 CSP（`frame-ancestors 'self'`、禁止内联脚本）。正文需要外链图片，所以图片源放开；`referrer-policy: no-referrer` 避免把宿主地址带给图片服务器。

## 账号存储

`lib/config.js` 延迟解析路径，因此第一次调用前设置 `EXCHANGE_MAIL_HOME` 就能生效。环境变量优先于文件。保存时先写 0600 临时文件，再 rename 覆盖，最后再 `chmod` 一次。`publicAccount()` 不返回密码，面板与 CLI 只拿到 `hasPassword` 与脱敏值。

CLI 需要在宿主进程之外读取同一账号，所以文件是便携的落点。容器可以完全不用文件，只用 `EXCHANGE_MAIL_*` 环境变量。

## 面板

宿主把 `public/index.html` 装进 iframe。`lib/client.js` 把当前主题与语言放进查询参数，之后通过 `postMessage` 转发变化。面板所有可见文案来自 `public/i18n.js`，语言切换时重绘动态区域。

宿主侧栏图标每 60 秒轮询 `/api/unread`，服务端缓存 45 秒；读信或删除会使缓存失效。面板在读写后还会通过 `postMessage` 把当前未读数回推给宿主，侧栏角标不必等下一次轮询。

正文净化后再进 DOM：脚本、样式、SVG/MathML、表单、媒体、事件属性、表现型颜色、`class`、`id`、`srcset` 与 `javascript:` 链接都会被移除。链接以 `noopener noreferrer` 在新标签打开。外链图片保留；加载失败或 12 秒超时后替换成一行说明。

删除确认与插入链接都走 `openDialog()`——面板自绘的模态框，不使用原生 `confirm()` / `prompt()`。

## 失败模型

`MailError` 带稳定错误码，如 `NOT_CONFIGURED`、`EWS_CREDENTIALS`、`EWS_TIMEOUT`、`EWS_INVALID`。面板与 CLI 按当前语言翻译错误码；未知码回退到服务端原始消息。HTTP 状态码在 `lib/errors.js` 映射：未配置 `409`、凭据被拒 `401`、资源不存在 `404`、地址不可达 `502`。

## 测试

`npm test` 使用 Node 内置测试运行器，覆盖：

- NTLM 测试向量与合成的 Type 2 报文。
- SOAP 解析、XML 转义与 Fault 提取。
- EWS 请求结构、分页收敛与响应解析。
- 配置存储、0600 权限、环境变量优先级与损坏文件。
- 接口路由、CSP、方法校验、路径越界与错误响应。
- 中英文字典键一致、面板文案键与「禁用原生弹窗」规则。
- CLI 帮助、版本、配置与错误输出。

`npm run verify` 另外检查清单、语言包、详情文档、图标、截图与仓库卫生。
