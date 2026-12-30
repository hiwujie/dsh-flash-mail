// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin
// Modified 2026-12-23: read-only POP3 inbox transport built on node-pop3 + mailparser.

/**
 * POP3 is receive-only INBOX. It never sends DELE, never exposes server flags,
 * folders, move/restore/empty operations or an unread total. Messages are
 * addressed by UIDL bound to the account id; UIDL is required and duplicates
 * are rejected so message numbers can shift without redirecting old ids.
 */
import Pop3Command from 'node-pop3';
import { simpleParser } from 'mailparser';
import { MailError } from './errors.js';

const CONNECT_TIMEOUT_MS = 20_000;
const MAX_MAIL_SIZE = 32 * 1024 * 1024;
const SEARCH_SCAN_MAX = 200;
const MAX_PAGE = 100;

function addressList(input) {
  const value = input?.value;
  if (!Array.isArray(value)) return [];
  return value.map((entry) => ({
    name: String(entry?.name || ''),
    email: String(entry?.address || ''),
  })).filter((entry) => entry.email || entry.name);
}

function primaryAddress(input) {
  return addressList(input)[0] || null;
}

function messageId(accountId, uidl) {
  return `pop3:${Buffer.from(JSON.stringify({ a: accountId, u: uidl })).toString('base64url')}`;
}

function decodeMessageId(account, id) {
  const token = String(id || '');
  if (!token.startsWith('pop3:')) throw new MailError('MAIL_INVALID', '邮件 ID 无效', { status: 400 });
  let parsed;
  try {
    parsed = JSON.parse(Buffer.from(token.slice(5), 'base64url').toString('utf8'));
  } catch {
    throw new MailError('MAIL_INVALID', '邮件 ID 无效', { status: 400 });
  }
  if (!parsed || parsed.a !== account.id || typeof parsed.u !== 'string' || !parsed.u) {
    throw new MailError('MESSAGE_NOT_FOUND', '邮件不属于当前邮箱', { status: 404 });
  }
  return parsed.u;
}

function createClient(account) {
  if (!account?.pop3Host || !Number.isInteger(account.pop3Port)) {
    throw new MailError('INVALID_CONFIG', 'POP3 服务器地址或端口无效', { status: 400 });
  }
  if (account.pop3Secure === false) {
    throw new MailError('MAIL_UNSUPPORTED', 'POP3 仅支持隐式 TLS（推荐端口 995），不支持明文 POP3', { status: 400 });
  }
  return new Pop3Command({
    host: account.pop3Host,
    port: account.pop3Port,
    tls: true,
    user: account.email,
    password: account.password,
    timeout: CONNECT_TIMEOUT_MS,
    maxMailSize: MAX_MAIL_SIZE,
    streamReadTimeout: 30_000,
    tlsOptions: { rejectUnauthorized: !account.insecureTls },
  });
}

let clientFactory = createClient;

/** Test seam: inject a fake POP3 client without opening a socket. */
export function setPop3ClientFactory(factory) {
  clientFactory = typeof factory === 'function' ? factory : createClient;
}

async function withPop3(account, fn) {
  const client = clientFactory(account);
  try {
    return await fn(client);
  } catch (error) {
    if (error instanceof MailError) throw error;
    const text = String(error?.message || 'POP3 连接失败');
    const code = error?.eventName === 'timeout' ? 'MAIL_TIMEOUT' : (/auth|login|pass/i.test(text) ? 'AUTH_FAILED' : 'POP3_ERROR');
    throw new MailError(code, text.slice(0, 500), { status: code === 'MAIL_TIMEOUT' ? 504 : code === 'AUTH_FAILED' ? 401 : 502, cause: error });
  } finally {
    try { await client.QUIT(); } catch { /* connection may already be closed */ }
  }
}

async function uidlEntries(client, account) {
  let rows;
  try {
    rows = await client.UIDL();
  } catch (error) {
    throw new MailError('MAIL_UNSUPPORTED', `POP3 服务未提供 UIDL，无法安全标识邮件：${String(error?.message || '').slice(0, 160)}`, { status: 400, cause: error });
  }
  const seen = new Set();
  const entries = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    const number = Number.parseInt(String(row?.[0] ?? ''), 10);
    const uidl = String(row?.[1] ?? '').trim();
    if (!Number.isInteger(number) || number < 1 || !uidl) throw new MailError('POP3_ERROR', 'POP3 UIDL 响应无效', { status: 502 });
    if (seen.has(uidl)) throw new MailError('POP3_ERROR', 'POP3 返回重复 UIDL，已拒绝继续操作', { status: 502 });
    seen.add(uidl);
    entries.push({ number, uidl, id: messageId(account.id || account.email, uidl) });
  }
  return entries.sort((left, right) => right.number - left.number);
}

async function collectText(client, account, number) {
  try {
    return await client.TOP(number, 40);
  } catch {
    // TOP is optional; RETR is the bounded fallback (node-pop3 enforces maxMailSize).
    return await client.RETR(number);
  }
}

async function parsedOf(raw) {
  return simpleParser(raw, { skipImageLinks: true, skipTextLinks: true });
}

function summaryFrom(parsed, account, entry, { full = false } = {}) {
  const from = primaryAddress(parsed.from);
  const text = String(parsed.text || '').replace(/\s+/g, ' ').trim();
  const htmlText = String(parsed.html || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  return {
    id: entry.id,
    subject: String(parsed.subject || ''),
    from,
    preview: (text || htmlText).slice(0, 240),
    receivedAt: parsed.date instanceof Date && Number.isFinite(parsed.date.getTime()) ? parsed.date.toISOString() : '',
    // POP3 exposes no server read/star flags. Use read=true so the UI does not
    // invent an unread marker for every message.
    isRead: true,
    isStarred: false,
    hasAttachments: Array.isArray(parsed.attachments) && parsed.attachments.length > 0,
    ...(full ? { full: true } : {}),
  };
}

function filterMatches(parsed, { query, from, to, subject, body, text, attachmentName, since, until, filter }) {
  const values = (input) => addressList(input).map((entry) => `${entry.name} ${entry.email}`).join(' ').toLowerCase();
  const subjectText = String(parsed.subject || '').toLowerCase();
  const plainText = `${parsed.text || ''} ${String(parsed.html || '').replace(/<[^>]+>/g, ' ')}`.toLowerCase();
  if (from && !values(parsed.from).includes(String(from).toLowerCase())) return false;
  if (to && !values(parsed.to).includes(String(to).toLowerCase())) return false;
  if (subject && !subjectText.includes(String(subject).toLowerCase())) return false;
  if (query) {
    const haystack = `${subjectText} ${values(parsed.from)} ${values(parsed.to)} ${values(parsed.cc)}`.toLowerCase();
    if (!haystack.includes(String(query).toLowerCase())) return false;
  }
  if (filter === 'attach' && !(parsed.attachments || []).length) return false;
  if (body) {
    if (!plainText.includes(String(body).toLowerCase())) return false;
  }
  if (text) {
    const haystack = `${subjectText} ${values(parsed.from)} ${values(parsed.to)} ${values(parsed.cc)} ${plainText}`;
    if (!haystack.includes(String(text).toLowerCase())) return false;
  }
  if (attachmentName) {
    const names = (parsed.attachments || []).map((entry) => String(entry.filename || '').toLowerCase());
    if (!names.some((name) => name.includes(String(attachmentName).toLowerCase()))) return false;
  }
  if (since || until) {
    const date = parsed.date instanceof Date ? parsed.date.getTime() : NaN;
    if (!Number.isFinite(date)) return false;
    if (since && date < new Date(since).getTime()) return false;
    if (until && date >= new Date(until).getTime()) return false;
  }
  return true;
}

export async function status(account) {
  return withPop3(account, async (client) => {
    const entries = await uidlEntries(client, account);
    // POP3 has no server unread count. The client hides unread badges for POP3;
    // 0 here is a placeholder, not a claim that every message was read.
    return { displayName: 'INBOX', totalCount: entries.length, unreadCount: 0, readOnly: true };
  });
}

export async function verifyAccount(account) {
  const folder = await status(account);
  return { folder, smtp: null, receiveProtocol: 'pop3' };
}

export async function listFolders(account) {
  return {
    delimiter: '/',
    folders: [{ path: 'inbox', name: 'INBOX', delimiter: '/', specialUse: '\\Inbox', protected: true, key: 'inbox', totalCount: null }],
  };
}

function unsupported(operation) {
  throw new MailError('MAIL_UNSUPPORTED', `POP3 账号不支持${operation}`, { status: 400 });
}

export async function listMessages(account, options = {}) {
  const folder = String(options.folder || 'inbox');
  if (folder !== 'inbox') throw new MailError('FOLDER_NOT_FOUND', 'POP3 账号只有收件箱', { status: 404 });
  const filter = ['all', 'unread', 'attach', 'starred'].includes(options.filter) ? options.filter : 'all';
  if (filter === 'unread' || filter === 'starred') unsupported('未读/星标筛选');
  const safeOffset = Math.max(0, Number.parseInt(options.offset, 10) || 0);
  const safeLimit = Math.min(MAX_PAGE, Math.max(1, Number.parseInt(options.limit, 10) || 30));
  const safeQuery = String(options.query || '').trim().slice(0, 200);
  const safeFrom = String(options.from || '').trim().slice(0, 200);
  const safeTo = String(options.to || '').trim().slice(0, 200);
  const safeSubject = String(options.subject || '').trim().slice(0, 200);
  const safeBody = String(options.body || '').trim().slice(0, 200);
  const safeText = String(options.text || '').trim().slice(0, 200);
  const safeAttachmentName = String(options.attachmentName || '').trim().slice(0, 200);
  const since = String(options.since || '').trim();
  const until = String(options.until || '').trim();
  const searching = Boolean(
    safeQuery ||
      safeFrom ||
      safeTo ||
      safeSubject ||
      safeBody ||
      safeText ||
      safeAttachmentName ||
      since ||
      until ||
      filter === 'attach',
  );

  return withPop3(account, async (client) => {
    const entries = await uidlEntries(client, account);
    if (!searching) {
      const page = entries.slice(safeOffset, safeOffset + safeLimit);
      const items = [];
      for (const entry of page) {
        const parsed = await parsedOf(await collectText(client, account, entry.number));
        items.push(summaryFrom(parsed, account, entry));
      }
      return { items, total: entries.length, offset: safeOffset, limit: safeLimit, hasMore: safeOffset + items.length < entries.length, folder: 'inbox', readOnly: true };
    }
    const scan = entries.slice(0, SEARCH_SCAN_MAX);
    const matched = [];
    for (const entry of scan) {
      const raw = safeBody || safeText || safeAttachmentName || filter === 'attach'
        ? await client.RETR(entry.number)
        : await collectText(client, account, entry.number);
      const parsed = await parsedOf(raw);
      if (
        filterMatches(parsed, {
          query: safeQuery,
          from: safeFrom,
          to: safeTo,
          subject: safeSubject,
          body: safeBody,
          text: safeText,
          attachmentName: safeAttachmentName,
          since,
          until,
          filter,
        })
      ) {
        matched.push(summaryFrom(parsed, account, entry));
      }
    }
    const items = matched.slice(safeOffset, safeOffset + safeLimit);
    return {
      items,
      total: matched.length,
      offset: safeOffset,
      limit: safeLimit,
      hasMore: safeOffset + items.length < matched.length,
      folder: 'inbox',
      readOnly: true,
      searchScanned: scan.length,
      searchLimit: SEARCH_SCAN_MAX,
    };
  });
}

async function fetchParsedByUidl(client, account, uidl) {
  const entries = await uidlEntries(client, account);
  const entry = entries.find((item) => item.uidl === uidl);
  if (!entry) throw new MailError('MESSAGE_NOT_FOUND', '邮件不存在或已被 POP3 服务商删除', { status: 404 });
  const parsed = await parsedOf(await client.RETR(entry.number));
  return { entry, parsed };
}

export async function getMessage(account, id) {
  const uidl = decodeMessageId(account, id);
  return withPop3(account, async (client) => {
    const { parsed } = await fetchParsedByUidl(client, account, uidl);
    const from = primaryAddress(parsed.from);
    const html = String(parsed.html || '');
    const text = String(parsed.text || '');
    const attachments = (Array.isArray(parsed.attachments) ? parsed.attachments : []).map((file, index) => ({
      id: String(index),
      name: String(file.filename || `attachment-${index + 1}`),
      contentType: String(file.contentType || 'application/octet-stream'),
      size: Number(file.size) || Buffer.byteLength(file.content || ''),
    }));
    return {
      id,
      subject: String(parsed.subject || ''),
      from,
      to: addressList(parsed.to),
      cc: addressList(parsed.cc),
      bcc: addressList(parsed.bcc),
      receivedAt: parsed.date instanceof Date && Number.isFinite(parsed.date.getTime()) ? parsed.date.toISOString() : '',
      isRead: true,
      isStarred: false,
      hasAttachments: attachments.length > 0,
      bodyType: html ? 'HTML' : 'TEXT',
      body: html || text,
      text,
      html,
      attachments,
      messageId: String(parsed.messageId || ''),
      inReplyTo: String(parsed.inReplyTo || ''),
      references: Array.isArray(parsed.references) ? parsed.references.map(String) : (parsed.references ? [String(parsed.references)] : []),
      readOnly: true,
    };
  });
}

export async function getAttachment(account, id, attachmentId) {
  const uidl = decodeMessageId(account, id);
  const index = Number.parseInt(String(attachmentId), 10);
  if (!Number.isInteger(index) || index < 0) throw new MailError('MESSAGE_NOT_FOUND', '附件不存在', { status: 404 });
  return withPop3(account, async (client) => {
    const { parsed } = await fetchParsedByUidl(client, account, uidl);
    const file = (Array.isArray(parsed.attachments) ? parsed.attachments : [])[index];
    if (!file) throw new MailError('MESSAGE_NOT_FOUND', '附件不存在', { status: 404 });
    return {
      name: String(file.filename || `attachment-${index + 1}`),
      contentType: String(file.contentType || 'application/octet-stream'),
      content: file.content || Buffer.alloc(0),
    };
  });
}

/** The POP3 reader shows every parsed attachment; ZIP creation uses that same set. */
export async function getAttachments(account, id, { signal } = {}) {
  const uidl = decodeMessageId(account, id);
  return withPop3(account, async (client) => {
    const { parsed } = await fetchParsedByUidl(client, account, uidl);
    signal?.throwIfAborted();
    return {
      subject: String(parsed.subject || ''),
      attachments: (Array.isArray(parsed.attachments) ? parsed.attachments : []).map((file, index) => ({
        name: String(file.filename || `attachment-${index + 1}`),
        contentType: String(file.contentType || 'application/octet-stream'),
        content: Buffer.isBuffer(file.content) ? file.content : Buffer.from(file.content || []),
      })),
    };
  });
}

export async function markRead() { unsupported('标记已读/未读'); }
export async function setStarred() { unsupported('星标'); }
export async function deleteMessage() { unsupported('删除'); }
export async function moveMessage() { unsupported('移动'); }
export async function emptyTrash() { unsupported('清空已删除'); }
export async function createFolder() { unsupported('创建文件夹'); }
export async function renameFolder() { unsupported('重命名文件夹'); }
export async function deleteFolder() { unsupported('删除文件夹'); }
export async function emptyFolder() { unsupported('清空文件夹'); }
export function clearMessageCache() {}
export async function closeConnections() {}
