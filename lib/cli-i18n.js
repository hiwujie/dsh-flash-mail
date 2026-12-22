// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin

/**
 * CLI dictionary. The CLI follows `--lang`, then DSH_LANGUAGE, LC_ALL, LANG;
 * Chinese only when the resolved locale starts with `zh`, English otherwise.
 */
const MESSAGES = {
  en: {
    'usage': `dsh-flash-mail · Exchange/EWS + IMAP/SMTP mail CLI

Usage: node mail.mjs <command> [options]

Accounts are stored in ~/.dsh-flash-mail/config.json. The active account is used
unless --account <account-id|email> is given. Each account is either an Exchange
EWS mailbox or an IMAP/SMTP mailbox; views never aggregate accounts.

Commands:
  accounts                         List saved accounts and the active one
  use <account-id|email>           Switch the active account
  setup                            Add or update an account (verify, then save)
      --email you@example.com
      --provider exchange|gmail|qq|163|126|yeah|outlook|icloud|yahoo|custom
      --imap-host host [--imap-port 993]
      --smtp-host host [--smtp-port 465]
      --endpoint https://mail.company.com/EWS/Exchange.asmx  (exchange only)
      --domain COMPANY --username you                    (exchange only)
      --password-stdin             Read the password from stdin (or FLASH_MAIL_PASSWORD)
      --no-test                    Save without verifying IMAP and SMTP
      --insecure-tls               Skip certificate verification
      --reset                      Remove the active account (with --id for a specific one)
  config                           Show saved accounts (never passwords)
  status                           Show the active account and inbox counters
  list                             List messages
      --folder inbox|sentitems|drafts|deleteditems   default inbox
      --limit 20 --offset 0                          pagination, default 20
      --filter all|unread|attach                     default all
      --query keyword                                search subject and sender
  read --id <message-id>           Read one message (plain text by default)
      --html                                         print the HTML source
      --inline                                       inline cid: images as data: URLs
  send                             Send a message
      --to a@example.com,b@example.com [--cc ...] [--bcc ...] --subject subject
      --text body | --html fragment | --html-file file | --stdin
      --attach file [--attach file ...]            attach local files (IMAP/SMTP only)
  download                         Download an attachment
      --item <message-id> --attachment <attachment-id> --out path
  mark --id <message-id> [--unread]  Mark read or unread
  delete --id <message-id> [--hard]  Move to Deleted Items, or delete permanently

Common options:
  --account <id|email>             Use this saved account for this command
  --json                           Machine-readable JSON output
  --lang zh|en                     Force the CLI language (default: LANG)

Examples:
  node mail.mjs setup --email alice@example.com --provider gmail --password-stdin
  node mail.mjs setup --email you@company.com --provider exchange \
      --endpoint https://mail.company.com/EWS/Exchange.asmx --domain COMPANY --username you --password-stdin
  node mail.mjs setup --email you@company.com --provider exchange \
      --endpoint https://mail.company.com/EWS/Exchange.asmx --domain COMPANY --username you --password-stdin
  node mail.mjs accounts
  node mail.mjs list --account alice@example.com --filter unread --limit 10
  node mail.mjs send --to someone@example.com --subject Test --text "Hello"
  node mail.mjs send --to someone@example.com --bcc archive@example.com --subject Report \\
      --text "See attached" --attach ./report.pdf --attach ./notes.txt
`,
    'version': 'dsh-flash-mail {version}',
    'setup.saved': 'Saved account {email} ({provider}) in {path}',
    'setup.cleared': 'Removed the saved account {email}',
    'setup.testOk': 'Connected: {folder}, {total} messages, {unread} unread',
    'config.title': 'Configuration: {path}',
    'config.active': 'Active: {email}',
    'config.accounts': 'Saved accounts: {count}',
    'config.accountRow': '{marker}{provider}  {email}  IMAP {imapHost}:{imapPort}  SMTP {smtpHost}:{smtpPort}',
    'config.accountRowEws': '{marker}{provider}  {email}  EWS {endpoint}  user {username}',
    'config.none': '(not set)',
    'config.noAccounts': 'No account configured.',
    'accounts.header': 'Saved accounts ({count}):',
    'accounts.active': 'active',
    'use.selected': 'Active account is now {email}',
    'status.line': '{email} · {folder}, {total} messages ({unread} unread)',
    'list.header': '{total} messages, showing {shown}{offset}',
    'list.offset': ' (starting at {start})',
    'list.row': '{read} {clip} {date}  {from}  {subject}  {id}',
    'list.unread': 'unread',
    'list.read': '  read',
    'read.subject': 'Subject: {value}',
    'read.from': 'From: {name} <{email}>',
    'read.date': 'Date: {value}',
    'read.to': 'To: {to}{cc}',
    'read.cc': '; Cc: {value}',
    'read.attachments': 'Attachments: {value}',
    'read.empty': '(no subject)',
    'send.sent': 'Sent to {to}{html}: {subject}',
    'send.html': ' (HTML body)',
    'download.saved': 'Saved {bytes} bytes to {path} ({type})',
    'delete.soft': 'Moved to Deleted Items',
    'delete.hard': 'Deleted permanently',
    'mark.read': 'Marked read',
    'mark.unread': 'Marked unread',
    'error.prefix': 'dsh-flash-mail failed [{code}]: {message}',
    'error.NOT_CONFIGURED': 'No mailbox account is configured. Run setup first, or complete the panel wizard.',
    'error.AUTH_FAILED': 'The mail server rejected these credentials. Use the provider app password or authorization code.',
    'error.MAIL_TIMEOUT': 'Connecting to the mail server timed out.',
    'error.MAIL_UNREACHABLE': 'The mail server could not be reached. Check the server address, network and certificate.',
    'error.MAIL_TLS': 'The mail server certificate could not be verified.',
    'error.MAIL_INVALID': 'The request is incomplete or invalid.',
    'error.INVALID_CONFIG': 'The account configuration is incomplete.',
    'error.MISSING_PASSWORD': 'Missing password. Use --password-stdin or FLASH_MAIL_PASSWORD.',
    'error.IMAP_ERROR': 'The IMAP server returned an error.',
    'error.SMTP_ERROR': 'The SMTP server returned an error.',
    'error.MESSAGE_NOT_FOUND': 'The message or attachment no longer exists.',
    'error.FOLDER_NOT_FOUND': 'The requested mailbox folder does not exist.',
    'error.ACCOUNT_NOT_FOUND': 'The requested mailbox account does not exist.',
    'error.EWS_CREDENTIALS': 'Exchange rejected these credentials. Check the account and password.',
    'error.EWS_TIMEOUT': 'Connecting to Exchange timed out.',
    'error.EWS_UNREACHABLE': 'The EWS endpoint could not be reached. Check the URL, network and certificate.',
    'error.EWS_INVALID': 'The request is incomplete or invalid.',
    'error.EWS_AUTH': 'Exchange did not accept NTLM authentication.',
    'error.EWS_HTTP': 'Exchange returned an error status.',
    'error.EWS_FAULT': 'Exchange rejected the request: {message}',
    'error.EWS_NOT_FOUND': 'The message or attachment no longer exists.',
    'error.NOT_FOUND': 'The requested resource was not found.',
    'error.INTERNAL': 'Internal error.',
    'error.fallback': 'Unexpected error.',
  },
  zh: {
    'usage': `dsh-flash-mail · Exchange/EWS + IMAP/SMTP 邮件 CLI

用法：node mail.mjs <命令> [选项]

账号保存在 ~/.dsh-flash-mail/config.json；未指定 --account <账号ID或邮箱>
时使用当前账号。每个账号是 Exchange EWS 或 IMAP/SMTP 邮箱，不做账号聚合。

命令：
  accounts                         列出已保存账号与当前账号
  use <账号ID或邮箱>               切换当前账号
  setup                           新增/修改账号（先验证再保存）
      --email you@example.com
      --provider exchange|gmail|qq|163|126|yeah|outlook|icloud|yahoo|custom
      --imap-host 主机 [--imap-port 993]
      --smtp-host 主机 [--smtp-port 465]
      --endpoint https://mail.company.com/EWS/Exchange.asmx  （仅 exchange）
      --domain COMPANY --username you                     （仅 exchange）
      --password-stdin             从 stdin 读密码（也读 FLASH_MAIL_PASSWORD）
      --no-test                    只保存，不验证 IMAP 与 SMTP
      --insecure-tls               跳过证书校验
      --reset                      删除当前账号（配合 --id 删除指定账号）
  config                           查看账号配置（不显示密码）
  status                           查看当前账号与收件箱概况
  list                             列出邮件
      --folder inbox|sentitems|drafts|deleteditems   默认 inbox
      --limit 20 --offset 0                           分页，默认 20 条
      --filter all|unread|attach                      默认 all
      --query 关键词                                  按主题/发件人搜索
  read --id <邮件ID>               读一封邮件（默认输出纯文本正文）
      --html                                           输出正文 HTML 源码
      --inline                                         把正文内嵌图片转成 data: 一并输出
  send                             发邮件
      --to a@example.com,b@example.com [--cc ...] [--bcc ...] --subject 标题
      --text 正文 | --html 正文片段 | --html-file 文件 | --stdin
      --attach 文件 [--attach 文件 ...]              本地附件（仅 IMAP/SMTP；EWS 会拒绝）
  download                         下载附件
      --item <邮件ID> --attachment <附件ID> --out 文件路径
  mark --id <邮件ID> [--unread]    标记已读/未读
  delete --id <邮件ID> [--hard]    默认移入「已删除」，--hard 彻底删除

通用选项：
  --account <账号ID或邮箱>          本次命令使用指定账号
  --json                           输出 JSON，便于程序处理
  --lang zh|en                     强制 CLI 语言（默认跟随 LANG）

示例：
  node mail.mjs setup --email alice@example.com --provider gmail --password-stdin
  node mail.mjs setup --email you@company.com --provider exchange \
      --endpoint https://mail.company.com/EWS/Exchange.asmx --domain COMPANY --username you --password-stdin
  node mail.mjs setup --email you@company.com --provider exchange \
      --endpoint https://mail.company.com/EWS/Exchange.asmx --domain COMPANY --username you --password-stdin
  node mail.mjs accounts
  node mail.mjs list --account alice@example.com --filter unread --limit 10
  node mail.mjs send --to someone@example.com --subject 测试 --text 你好
  node mail.mjs send --to someone@example.com --bcc archive@example.com --subject 报告 \\
      --text "见附件" --attach ./report.pdf --attach ./notes.txt
`,
    'version': 'dsh-flash-mail {version}',
    'setup.saved': '已保存账号 {email}（{provider}），配置文件 {path}',
    'setup.cleared': '已删除账号 {email}',
    'setup.testOk': '连接成功：{folder} {total} 封，未读 {unread} 封',
    'config.title': '配置文件：{path}',
    'config.active': '当前账号：{email}',
    'config.accounts': '已保存账号：{count} 个',
    'config.accountRow': '{marker}{provider}  {email}  IMAP {imapHost}:{imapPort}  SMTP {smtpHost}:{smtpPort}',
    'config.accountRowEws': '{marker}{provider}  {email}  EWS {endpoint}  用户 {username}',
    'config.none': '(未设置)',
    'config.noAccounts': '尚未配置账号。',
    'accounts.header': '已保存账号（{count} 个）：',
    'accounts.active': '当前',
    'use.selected': '当前账号已切换为 {email}',
    'status.line': '{email} · {folder} {total} 封（未读 {unread}）',
    'list.header': '共 {total} 封，本次返回 {shown} 封{offset}',
    'list.offset': '（从第 {start} 封起）',
    'list.row': '{read} {clip} {date}  {from}  {subject}  {id}',
    'list.unread': '未读',
    'list.read': '  ',
    'read.subject': '主题：{value}',
    'read.from': '发件人：{name} <{email}>',
    'read.date': '时间：{value}',
    'read.to': '收件人：{to}{cc}',
    'read.cc': '；抄送：{value}',
    'read.attachments': '附件：{value}',
    'read.empty': '(无主题)',
    'send.sent': '已发送给 {to}{html}：{subject}',
    'send.html': '（HTML 正文）',
    'download.saved': '已保存 {bytes} 字节到 {path}（{type}）',
    'delete.soft': '已移到「已删除」',
    'delete.hard': '已彻底删除',
    'mark.read': '已标记为已读',
    'mark.unread': '已标记为未读',
    'error.prefix': 'dsh-flash-mail 失败 [{code}]：{message}',
    'error.NOT_CONFIGURED': '尚未配置邮箱账号：先执行 setup，或在插件设置页完成初始化。',
    'error.AUTH_FAILED': '邮箱服务拒绝了当前凭据，请使用授权码或应用专用密码。',
    'error.MAIL_TIMEOUT': '连接邮箱服务超时。',
    'error.MAIL_UNREACHABLE': '无法连接邮箱服务器，请检查服务器地址、网络与证书。',
    'error.MAIL_TLS': '邮箱服务证书校验失败。',
    'error.MAIL_INVALID': '请求参数不完整或格式不正确。',
    'error.INVALID_CONFIG': '账号配置不完整。',
    'error.MISSING_PASSWORD': '缺少密码：用 --password-stdin 从 stdin 读，或设置 FLASH_MAIL_PASSWORD 环境变量。',
    'error.IMAP_ERROR': 'IMAP 服务器返回错误。',
    'error.SMTP_ERROR': 'SMTP 服务器返回错误。',
    'error.MESSAGE_NOT_FOUND': '邮件或附件已不存在。',
    'error.FOLDER_NOT_FOUND': '邮箱中找不到对应的文件夹。',
    'error.ACCOUNT_NOT_FOUND': '找不到指定的邮箱账号。',
    'error.EWS_CREDENTIALS': 'Exchange 拒绝了当前凭据，请检查账号与密码。',
    'error.EWS_TIMEOUT': '连接 Exchange 超时。',
    'error.EWS_UNREACHABLE': '无法连接 EWS 地址，请检查地址、网络与证书。',
    'error.EWS_INVALID': '请求参数不完整或格式不正确。',
    'error.EWS_AUTH': 'Exchange 未接受 NTLM 认证。',
    'error.EWS_HTTP': 'Exchange 返回了错误状态。',
    'error.EWS_FAULT': 'Exchange 拒绝了请求：{message}',
    'error.EWS_NOT_FOUND': '邮件或附件已不存在。',
    'error.NOT_FOUND': '请求的资源不存在。',
    'error.INTERNAL': '服务器内部错误。',
    'error.fallback': '未知错误。',
  },
};

export function detectLanguage(env = process.env) {
  const explicit = String(env.DSH_LANGUAGE || '').trim();
  const raw = explicit || String(env.LC_ALL || env.LANG || '').trim();
  return /^zh/i.test(raw) ? 'zh' : 'en';
}

export function cliText(lang, key, vars = {}) {
  const language = lang === 'zh' ? 'zh' : 'en';
  const template = MESSAGES[language][key] ?? MESSAGES.en[key] ?? key;
  return String(template).replace(/\{(\w+)\}/g, (match, name) => {
    const value = vars[name];
    return value === undefined || value === null ? match : String(value);
  });
}

export function cliUsage(lang) {
  return cliText(lang, 'usage');
}

export function cliError(lang, error) {
  const language = lang === 'zh' ? 'zh' : 'en';
  const key = `error.${error?.code}`;
  if (Object.hasOwn(MESSAGES[language], key) || Object.hasOwn(MESSAGES.en, key)) {
    return cliText(language, key, { message: error?.message });
  }
  return error?.message || cliText(language, 'error.fallback');
}

export const CLI_LANGUAGES = ['en', 'zh'];
