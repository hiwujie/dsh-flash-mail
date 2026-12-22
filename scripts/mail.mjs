#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin
// Modified 2026-12-21: mail operations go through the shared service layer.
// Modified 2026-12-21: send accepts --bcc and repeatable --attach.

// dsh-flash-mail CLI: read and send Exchange/EWS and IMAP/SMTP mail from a terminal.
import { readFile, writeFile } from 'node:fs/promises';
import { basename, extname } from 'node:path';
import * as config from '../lib/config.js';
import * as mail from '../lib/mail.js';
import { createMailService } from '../lib/service.js';
import { MailError } from '../lib/errors.js';
import { CLI_LANGUAGES, cliError, cliText, cliUsage, detectLanguage } from '../lib/cli-i18n.js';

const VERSION = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')).version;
const active = { lang: detectLanguage(), json: false };
// A CLI invocation is one-shot: bypass the caches so every command reads fresh mail.
const service = createMailService({ cache: false });
const ATTACHMENT_TYPES = {
  '.txt': 'text/plain',
  '.html': 'text/html',
  '.htm': 'text/html',
  '.csv': 'text/csv',
  '.json': 'application/json',
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.zip': 'application/zip',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};
const BOOLEAN_OPTIONS = new Set([
  'help',
  'version',
  'json',
  'password-stdin',
  'no-test',
  'insecure-tls',
  'reset',
  'html',
  'inline',
  'stdin',
  'unread',
  'hard',
]);

function parseArgs(argv) {
  const options = {};
  const positional = [];
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === '-h') {
      options.help = true;
      continue;
    }
    if (token === '-v') {
      options.version = true;
      continue;
    }
    if (token === '--') {
      positional.push(...argv.slice(index + 1));
      break;
    }
    if (!token.startsWith('--')) {
      positional.push(token);
      continue;
    }
    const equals = token.indexOf('=');
    if (equals > 2) {
      const name = token.slice(2, equals);
      const value = token.slice(equals + 1);
      if (name === 'attach') options.attach = [...(Array.isArray(options.attach) ? options.attach : []), value];
      else options[name] = value;
      continue;
    }
    const name = token.slice(2);
    if (BOOLEAN_OPTIONS.has(name)) {
      options[name] = true;
      continue;
    }
    const next = argv[index + 1];
    if (next === undefined || next.startsWith('--')) {
      if (name === 'attach') options.attach = [...(Array.isArray(options.attach) ? options.attach : []), true];
      else options[name] = true;
    } else {
      if (name === 'attach') options.attach = [...(Array.isArray(options.attach) ? options.attach : []), next];
      else options[name] = next;
      index += 1;
    }
  }
  return { command: positional[0] || '', positionals: positional.slice(1), options };
}

function readStdin() {
  return new Promise((resolve, reject) => {
    const chunks = [];
    process.stdin.on('data', (chunk) => chunks.push(chunk));
    process.stdin.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    process.stdin.on('error', reject);
  });
}

function integerOption(value, fallback, minimum, maximum) {
  const parsed = Number.parseInt(String(value ?? ''), 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(minimum, Math.min(maximum, parsed));
}

function requireOption(value, label) {
  if (!value || value === true) throw new MailError('MAIL_INVALID', `缺少 ${label}`);
  return String(value);
}

function addresses(value) {
  return String(value || '')
    .split(/[,，;；\s]+/)
    .map((item) => item.trim())
    .filter((item) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(item));
}

function htmlToText(html) {
  return String(html || '')
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n')
    .replace(/<li[^>]*>/gi, '· ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function printJson(payload) {
  process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
}

function printList(result) {
  const lang = active.lang;
  const offset = result.offset ? cliText(lang, 'list.offset', { start: result.offset + 1 }) : '';
  console.log(cliText(lang, 'list.header', { total: result.total, shown: result.items.length, offset }));
  for (const item of result.items) {
    const read = item.isRead ? cliText(lang, 'list.read') : cliText(lang, 'list.unread');
    const clip = item.hasAttachments ? '📎' : '  ';
    const date = String(item.receivedAt || '').replace('T', ' ').slice(0, 16);
    const from = (item.from?.name || item.from?.email || '').slice(0, 18).padEnd(18);
    const subject = (item.subject || cliText(lang, 'read.empty')).slice(0, 46);
    console.log(cliText(lang, 'list.row', { read, clip, date, from, subject, id: item.id }));
  }
}

function printAccounts(configInfo) {
  const lang = active.lang;
  if (!configInfo.accounts.length) {
    console.log(cliText(lang, 'config.noAccounts'));
    return;
  }
  for (const account of configInfo.accounts) {
    const marker = account.id === configInfo.activeId ? '* ' : '  ';
    const provider = account.providerLabel || account.provider;
    const email = account.email || `(${account.username || account.id})`;
    if (account.kind === 'ews') {
      console.log(cliText(lang, 'config.accountRowEws', { marker, provider, email, endpoint: account.endpoint || '', username: account.username || '' }));
    } else {
      console.log(
        cliText(lang, 'config.accountRow', {
          marker,
          provider,
          email,
          imapHost: account.imapHost,
          imapPort: account.imapPort,
          smtpHost: account.smtpHost,
          smtpPort: account.smtpPort,
        }),
      );
    }
  }
}

async function selectedAccount(options) {
  if (options.account === true) throw new MailError('MAIL_INVALID', '--account 需要一个账号 ID 或邮箱');
  const selector = typeof options.account === 'string' ? options.account : '';
  const account = await config.loadAccount(selector);
  if (!account.configured) {
    throw new MailError('NOT_CONFIGURED', '尚未配置邮箱账号');
  }
  return account;
}

async function main() {
  const { command, positionals, options } = parseArgs(process.argv.slice(2));
  if (options.lang && CLI_LANGUAGES.includes(String(options.lang))) active.lang = String(options.lang);
  active.json = Boolean(options.json);
  const lang = active.lang;

  if (options.version) {
    console.log(cliText(lang, 'version', { version: VERSION }));
    return;
  }
  if (!command || command === 'help' || options.help) {
    process.stdout.write(cliUsage(lang));
    return;
  }

  if (command === 'accounts') {
    const configInfo = config.publicConfig(await config.loadConfig());
    if (active.json) {
      printJson(configInfo);
      return;
    }
    console.log(cliText(lang, 'accounts.header', { count: configInfo.accounts.length }));
    printAccounts(configInfo);
    return;
  }

  if (command === 'use') {
    const selector = positionals[0] || (typeof options.id === 'string' ? options.id : '');
    if (!selector) throw new MailError('MAIL_INVALID', '缺少账号 ID 或邮箱');
    const configInfo = config.publicConfig(await config.selectAccount(selector));
    if (active.json) printJson(configInfo);
    else console.log(cliText(lang, 'use.selected', { email: configInfo.account?.email || selector }));
    return;
  }

  if (command === 'setup') {
    if (options.password) {
      throw new MailError('INVALID_CONFIG', 'Do not pass --password; use --password-stdin or FLASH_MAIL_PASSWORD');
    }
    let existing = null;
    if (typeof options.id === 'string') existing = await config.loadAccount(options.id);
    if (options.reset) {
      const target = typeof options.id === 'string' ? options.id : '';
      const current = target ? existing : await config.loadAccount();
      if (!current?.id) throw new MailError('ACCOUNT_NOT_FOUND', '找不到要删除的邮箱账号');
      await config.deleteAccount(target);
      if (active.json) printJson({ ok: true, cleared: true });
      else console.log(cliText(lang, 'setup.cleared', { email: current.email }));
      return;
    }
    if (!options.email && !existing) throw new MailError('MAIL_INVALID', '缺少 --email 邮箱地址');
    let password = String(process.env.FLASH_MAIL_PASSWORD || '');
    if (options['password-stdin']) password = (await readStdin()).trim();
    else if (!password && !process.stdin.isTTY) password = (await readStdin()).trim();
    if (!password && existing) password = existing.password;
    if (!password) {
      throw new MailError('MISSING_PASSWORD', '缺少密码：用 --password-stdin 从 stdin 读，或设置 FLASH_MAIL_PASSWORD 环境变量');
    }
    const provider = options.provider || (options.endpoint ? 'exchange' : existing?.provider) || undefined;
    const candidate = config.normalizeAccount(
      {
        id: existing?.id || '',
        email: options.email || existing?.email,
        provider,
        password,
        displayName: options['display-name'] || existing?.displayName,
        endpoint: options.endpoint || existing?.endpoint,
        username: options.username || existing?.username,
        domain: options.domain || existing?.domain,
        imapHost: options['imap-host'] || existing?.imapHost,
        imapPort: options['imap-port'] || existing?.imapPort,
        smtpHost: options['smtp-host'] || existing?.smtpHost,
        smtpPort: options['smtp-port'] || existing?.smtpPort,
        insecureTls: options['insecure-tls'] || existing?.insecureTls,
      },
      { passwordFallback: existing?.password || '' },
    );
    const problems = config.validateAccount(candidate);
    if (problems.length) throw new MailError('INVALID_CONFIG', problems.join('；'));
    if (!options['no-test']) {
      const result = await mail.verifyAccount(candidate);
      if (!active.json) {
        console.log(
          cliText(lang, 'setup.testOk', {
            folder: result.folder.displayName,
            total: result.folder.totalCount,
            unread: result.folder.unreadCount,
          }),
        );
      }
    }
    const saved = await config.saveAccount(candidate);
    const info = saved.active || saved.accounts.find((account) => account.id === candidate.id);
    if (active.json) printJson({ ok: true, account: info ? config.publicAccount(info, saved.activeId) : null });
    else console.log(cliText(lang, 'setup.saved', { email: info?.email || candidate.email, provider: info?.providerLabel || candidate.provider, path: config.configPath() }));
    return;
  }

  if (command === 'config') {
    const configInfo = config.publicConfig(await config.loadConfig());
    if (active.json) {
      printJson(configInfo);
      return;
    }
    console.log(cliText(lang, 'config.title', { path: config.configPath() }));
    console.log(cliText(lang, 'config.active', { email: configInfo.account?.email || cliText(lang, 'config.none') }));
    console.log(cliText(lang, 'config.accounts', { count: configInfo.accounts.length }));
    printAccounts(configInfo);
    return;
  }

  if (command === 'status') {
    const account = await selectedAccount(options);
    const folder = await service.folderStatus({ account });
    const payload = { account: config.publicAccount(account, account.id), folder };
    if (active.json) printJson(payload);
    else console.log(cliText(lang, 'status.line', { email: account.email, folder: folder.displayName, total: folder.totalCount, unread: folder.unreadCount }));
    return;
  }

  if (command === 'list') {
    const account = await selectedAccount(options);
    const result = await service.listMessages({
      account,
      folder: String(options.folder || 'inbox'),
      limit: integerOption(options.limit, 20, 1, 100),
      offset: integerOption(options.offset, 0, 0, 100000),
      filter: String(options.filter || 'all'),
      query: String(options.query || ''),
    });
    if (active.json) printJson(result);
    else printList(result);
    return;
  }

  if (command === 'read') {
    const id = requireOption(options.id, '--id');
    const account = await selectedAccount(options);
    const message = await service.getMessage({ account, id, inlineImages: Boolean(options.inline) });
    if (active.json) {
      printJson(message);
      return;
    }
    console.log(cliText(lang, 'read.subject', { value: message.subject || cliText(lang, 'read.empty') }));
    console.log(cliText(lang, 'read.from', { name: message.from?.name || '', email: message.from?.email || '' }));
    console.log(cliText(lang, 'read.date', { value: message.receivedAt }));
    const cc = message.cc.length ? cliText(lang, 'read.cc', { value: message.cc.map((item) => item.email).join(', ') }) : '';
    console.log(cliText(lang, 'read.to', { to: message.to.map((item) => item.email).join(', '), cc }));
    if (message.attachments.length) {
      console.log(cliText(lang, 'read.attachments', {
        value: message.attachments.map((file) => `${file.name}（${Math.round(file.size / 1024)} KB，${file.id}）`).join('；'),
      }));
    }
    console.log('');
    if (options.html) console.log(message.body || '');
    else console.log(String(message.bodyType).toUpperCase() === 'HTML' ? htmlToText(message.body) : message.body || '');
    return;
  }

  if (command === 'send') {
    const account = await selectedAccount(options);
    const to = addresses(options.to);
    if (!to.length) throw new MailError('MAIL_INVALID', '缺少 --to 收件人');
    const cc = addresses(options.cc);
    const bcc = addresses(options.bcc);
    const subject = String(options.subject || '');
    if (!subject) throw new MailError('MAIL_INVALID', '缺少 --subject 主题');
    let html = '';
    let text = '';
    if (typeof options['html-file'] === 'string') html = await readFile(options['html-file'], 'utf8');
    else if (typeof options.html === 'string') html = options.html;
    else if (options.html === true && options.stdin) html = await readStdin();
    if (typeof options.text === 'string') text = options.text;
    if (options.stdin && !html) text = await readStdin();
    if (!html && !text) throw new MailError('MAIL_INVALID', '缺少正文：用 --text / --html / --html-file / --stdin');
    const requested = options.attach === undefined ? [] : Array.isArray(options.attach) ? options.attach : [options.attach];
    const attachments = [];
    for (const item of requested) {
      if (!item || item === true) throw new MailError('MAIL_INVALID', '缺少 --attach 文件');
      const filename = basename(String(item));
      attachments.push({
        filename,
        content: await readFile(String(item)),
        contentType: ATTACHMENT_TYPES[extname(filename).toLowerCase()] || 'application/octet-stream',
      });
    }
    const result = await service.sendMessage({
      account,
      to,
      cc,
      bcc,
      subject,
      text,
      html,
      ...(attachments.length ? { attachments } : {}),
    });
    if (active.json) printJson({ ok: true, to, cc, ...(bcc.length ? { bcc } : {}), subject, ...result });
    else console.log(cliText(lang, 'send.sent', { to: to.join(', '), subject, html: html ? cliText(lang, 'send.html') : '' }));
    return;
  }

  if (command === 'download') {
    const item = requireOption(options.item, '--item');
    const attachment = requireOption(options.attachment, '--attachment');
    const out = requireOption(options.out, '--out');
    const account = await selectedAccount(options);
    const file = await service.getAttachment({ account, item, attachment });
    await writeFile(out, file.content);
    if (active.json) printJson({ ok: true, path: out, bytes: file.content.length, contentType: file.contentType });
    else console.log(cliText(lang, 'download.saved', { bytes: file.content.length, path: out, type: file.contentType }));
    return;
  }

  if (command === 'delete') {
    const id = requireOption(options.id, '--id');
    const account = await selectedAccount(options);
    await service.deleteMessage({ account, id, hard: Boolean(options.hard) });
    if (active.json) printJson({ ok: true, hard: Boolean(options.hard) });
    else console.log(cliText(lang, options.hard ? 'delete.hard' : 'delete.soft'));
    return;
  }

  if (command === 'mark') {
    const id = requireOption(options.id, '--id');
    const account = await selectedAccount(options);
    await service.markRead({ account, id, read: !options.unread });
    if (active.json) printJson({ ok: true, unread: Boolean(options.unread) });
    else console.log(cliText(lang, options.unread ? 'mark.unread' : 'mark.read'));
    return;
  }

  process.stderr.write(`Unknown command: ${command}\n\n${cliUsage(lang)}`);
  process.exitCode = 2;
}

main().catch((error) => {
  const code = error instanceof MailError ? error.code : 'ERROR';
  const message = cliError(active.lang, error);
  if (active.json) {
    process.stderr.write(`${JSON.stringify({ ok: false, error: { code, message: error.message } })}\n`);
  } else {
    process.stderr.write(`${cliText(active.lang, 'error.prefix', { code, message })}\n`);
  }
  process.exitCode = 1;
}).finally(async () => {
  await mail.closeConnections?.().catch(() => {});
});
