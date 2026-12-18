// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin

/**
 * The single IMAP/SMTP mail path used by the panel and the CLI.
 *
 * Provider presets only supply hostnames and ports. This module has no
 * per-provider branches: every mailbox is read with IMAP, sent with SMTP, and
 * addressed by an opaque message id bound to the account and IMAP UIDVALIDITY.
 */
import { ImapFlow } from 'imapflow';
import nodemailer from 'nodemailer';
import { simpleParser } from 'mailparser';
import { MailError, publicError } from './errors.js';

const CONNECT_TIMEOUT_MS = 20000;
const SOCKET_TIMEOUT_MS = 120000;
const MAX_MESSAGE_BYTES = 50 * 1024 * 1024;
const ATTACHMENT_CACHE_MAX_BYTES = 32 * 1024 * 1024;
const ATTACHMENT_CACHE_TTL = 10 * 60 * 1000;
const CONNECTION_IDLE_MS = 5 * 60 * 1000;
// Keep the socket alive longer than the idle-logout timer. Otherwise a quiet
// pooled connection emits an asynchronous timeout while it is still in the pool.
const IMAP_SOCKET_TIMEOUT_MS = CONNECTION_IDLE_MS + 60 * 1000;
const FOLDER_CACHE_TTL = 5 * 60 * 1000;
const FOLDER_KEYS = new Set(['inbox', 'sentitems', 'drafts', 'deleteditems']);

const FALLBACK_FOLDERS = {
  sentitems: ['sent', 'sent mail', 'sent messages', 'sent items', '已发送', '[gmail]/sent mail'],
  drafts: ['drafts', 'draft', '草稿箱', '草稿', '[gmail]/drafts'],
  deleteditems: ['trash', 'deleted', 'deleted items', 'deleted messages', '已删除', '[gmail]/trash', '[gmail]/bin'],
};

const ATTACHMENT_CACHE = new Map();
let attachmentCacheBytes = 0;
const IMAP_POOL = new Map();

function clearMessageCache() {
  ATTACHMENT_CACHE.clear();
  attachmentCacheBytes = 0;
}

function cacheGet(key) {
  const hit = ATTACHMENT_CACHE.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > ATTACHMENT_CACHE_TTL) {
    ATTACHMENT_CACHE.delete(key);
    attachmentCacheBytes -= hit.size;
    return null;
  }
  return hit.attachments;
}

function cacheSet(key, attachments) {
  const size = attachments.reduce((total, file) => total + (file.content?.length || 0), 0);
  if (!size || size > ATTACHMENT_CACHE_MAX_BYTES) return;
  if (ATTACHMENT_CACHE.has(key)) {
    attachmentCacheBytes -= ATTACHMENT_CACHE.get(key).size;
    ATTACHMENT_CACHE.delete(key);
  }
  while (attachmentCacheBytes + size > ATTACHMENT_CACHE_MAX_BYTES && ATTACHMENT_CACHE.size) {
    const [oldestKey, oldest] = ATTACHMENT_CACHE.entries().next().value;
    ATTACHMENT_CACHE.delete(oldestKey);
    attachmentCacheBytes -= oldest.size;
  }
  ATTACHMENT_CACHE.set(key, { attachments, size, at: Date.now() });
  attachmentCacheBytes += size;
}

export function createImapClient(account) {
  const client = new ImapFlow({
    host: account.imapHost,
    port: account.imapPort,
    secure: Boolean(account.imapSecure),
    // Plaintext ports (143/993 variants) require STARTTLS rather than silently
    // sending credentials over a cleartext socket.
    ...(account.imapSecure ? {} : { doSTARTTLS: true }),
    auth: { user: account.email, pass: account.password },
    clientInfo: { name: 'dsh-exchange-mail', vendor: 'dsh-exchange-mail' },
    logger: false,
    disableAutoIdle: true,
    connectionTimeout: CONNECT_TIMEOUT_MS,
    greetingTimeout: 15000,
    socketTimeout: IMAP_SOCKET_TIMEOUT_MS,
    maxResponseSize: 128 * 1024 * 1024,
    tls: { rejectUnauthorized: !account.insecureTls },
  });
  // A pooled client can report an asynchronous socket error while no command
  // is awaiting it. Keep a listener on every client so Node never treats such
  // an event as an uncaught exception; the pool attaches its own cleanup.
  client.on('error', () => {});
  return client;
}

export function createSmtpTransport(account) {
  return nodemailer.createTransport({
    host: account.smtpHost,
    port: account.smtpPort,
    secure: Boolean(account.smtpSecure),
    ...(account.smtpSecure ? {} : { requireTLS: true }),
    auth: { user: account.email, pass: account.password },
    tls: { rejectUnauthorized: !account.insecureTls },
    connectionTimeout: CONNECT_TIMEOUT_MS,
    greetingTimeout: 15000,
    socketTimeout: SOCKET_TIMEOUT_MS,
  });
}

function mapMailError(error, context = 'IMAP') {
  if (error instanceof MailError) return error;
  const mapped = publicError(error).error;
  if (mapped.code !== 'INTERNAL') return new MailError(mapped.code, mapped.message, { cause: error });
  return new MailError(context === 'SMTP' ? 'SMTP_ERROR' : 'IMAP_ERROR', error?.message || String(error), { cause: error });
}

function poolKey(account) {
  return account.id || `${account.imapHost}:${account.imapPort}:${account.email}`;
}

function disposePooledClient(entry) {
  if (entry.idle) {
    clearTimeout(entry.idle);
    entry.idle = null;
  }
  const client = entry.client;
  entry.client = null;
  if (!client) return;
  try {
    Promise.resolve(client.logout()).catch(() => {
      try { client.close(); } catch { /* already closed */ }
    });
  } catch {
    try { client.close(); } catch { /* already closed */ }
  }
}


export async function closeConnections() {
  const closing = [];
  for (const entry of IMAP_POOL.values()) {
    if (entry.idle) {
      clearTimeout(entry.idle);
      entry.idle = null;
    }
    const client = entry.client;
    entry.client = null;
    if (!client) continue;
    closing.push(Promise.resolve().then(() => client.logout()).catch(() => {
      try { client.close(); } catch { /* already closed */ }
    }));
  }
  IMAP_POOL.clear();
  await Promise.allSettled(closing);
}

function wirePooledClient(entry, client) {
  const detach = () => {
    if (entry.client !== client) return;
    entry.client = null;
    if (entry.idle) {
      clearTimeout(entry.idle);
      entry.idle = null;
    }
    if (IMAP_POOL.get(entry.key) === entry) IMAP_POOL.delete(entry.key);
  };
  // ImapFlow emits asynchronous errors (for example a socket timeout while the
  // connection is idle). Without a listener Node treats that as a fatal
  // uncaught exception and takes the whole DSH Host down.
  client.on('error', () => {
    detach();
    try { client.close(); } catch { /* already closed */ }
  });
  client.on('close', detach);
}

function acquirePoolEntry(account) {
  const key = poolKey(account);
  let entry = IMAP_POOL.get(key);
  if (!entry) {
    entry = { key, client: null, queue: Promise.resolve(), active: 0, idle: null };
    IMAP_POOL.set(key, entry);
  }
  return entry;
}

function armIdleTimer(entry) {
  if (entry.idle) clearTimeout(entry.idle);
  entry.idle = setTimeout(() => {
    entry.idle = null;
    if (entry.active > 0) return;
    if (IMAP_POOL.get(entry.key) === entry) IMAP_POOL.delete(entry.key);
    disposePooledClient(entry);
  }, CONNECTION_IDLE_MS);
  entry.idle.unref?.();
}

async function withImap(account, operation, { retry = true } = {}) {
  const entry = acquirePoolEntry(account);
  const run = entry.queue.then(async () => {
    if (entry.idle) {
      clearTimeout(entry.idle);
      entry.idle = null;
    }
    let retried = !retry;
    for (;;) {
      let client = entry.client;
      if (!client || !client.usable) {
        if (client) {
          try { client.close(); } catch { /* already closed */ }
          entry.client = null;
        }
        client = createImapClient(account);
        entry.client = client;
        wirePooledClient(entry, client);
        try {
          await client.connect();
        } catch (error) {
          entry.client = null;
          try { client.close(); } catch { /* already closed */ }
          throw mapMailError(error, 'IMAP');
        }
      }
      entry.active += 1;
      try {
        return await operation(client);
      } catch (error) {
        if (client.usable || retried) throw mapMailError(error, 'IMAP');
        retried = true;
        entry.client = null;
        try { client.close(); } catch { /* already closed */ }
        continue;
      } finally {
        entry.active -= 1;
      }
    }
  });
  entry.queue = run.then(() => undefined, () => undefined);
  try {
    return await run;
  } finally {
    armIdleTimer(entry);
  }
}

export function resolveFolders(mailboxes = []) {
  const findSpecial = (flag) =>
    mailboxes.find((entry) => String(entry.specialUse || '').toLowerCase() === flag.toLowerCase())?.path;
  const findName = (key) =>
    mailboxes.find((entry) => {
      const name = String(entry.name || entry.path || '').toLowerCase();
      const path = String(entry.path || '').toLowerCase();
      return FALLBACK_FOLDERS[key].some((alias) => alias === name || alias === path || path.endsWith(`/${alias}`));
    })?.path;
  return {
    inbox: 'INBOX',
    sentitems: findSpecial('\\Sent') || findName('sentitems') || null,
    drafts: findSpecial('\\Drafts') || findName('drafts') || null,
    deleteditems: findSpecial('\\Trash') || findName('deleteditems') || null,
  };
}

export function encodeMessageId({ accountId, folder, uid, uidValidity }) {
  return Buffer.from(
    JSON.stringify({ a: accountId, f: folder, u: uid, v: String(uidValidity) }),
  ).toString('base64url');
}

export function decodeMessageId(id) {
  try {
    const parsed = JSON.parse(Buffer.from(String(id), 'base64url').toString('utf8'));
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      typeof parsed.a !== 'string' ||
      !parsed.a ||
      !FOLDER_KEYS.has(parsed.f) ||
      !Number.isInteger(parsed.u) ||
      parsed.u < 1 ||
      typeof parsed.v !== 'string'
    ) {
      throw new Error('invalid shape');
    }
    return { accountId: parsed.a, folder: parsed.f, uid: parsed.u, uidValidity: parsed.v };
  } catch {
    throw new MailError('MAIL_INVALID', '邮件 ID 无效', { status: 400 });
  }
}

function assertMessageForAccount(decoded, account) {
  if (!account.id || decoded.accountId !== account.id) {
    throw new MailError('MESSAGE_NOT_FOUND', '邮件不属于当前邮箱', { status: 404 });
  }
}

export function hasAttachments(bodyStructure) {
  if (!bodyStructure) return false;
  if (Array.isArray(bodyStructure.childNodes) && bodyStructure.childNodes.length) {
    return bodyStructure.childNodes.some(hasAttachments);
  }
  if (String(bodyStructure.disposition || '').toLowerCase() === 'attachment') return true;
  if (String(bodyStructure.disposition || '').toLowerCase() === 'inline') return false;
  const filename = bodyStructure.dispositionParameters?.filename || bodyStructure.parameters?.name;
  return Boolean(filename);
}

function cleanContentId(value) {
  return String(value || '').trim().replace(/^<|>$/g, '');
}

function normalizeAddresses(value) {
  const list = Array.isArray(value?.value) ? value.value : Array.isArray(value) ? value : [];
  return list
    .filter((item) => item && typeof item === 'object' && item.address)
    .map((item) => ({ name: String(item.name || ''), email: String(item.address) }))
    .slice(0, 100);
}

function isoDate(value) {
  if (!value) return '';
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toISOString();
}

function normalizeBodyType(value) {
  return String(value || '').toUpperCase();
}

function summaryOf(message, account, folder, uidValidity) {
  const envelope = message.envelope || {};
  const from = normalizeAddresses(envelope.from)[0] || null;
  return {
    id: encodeMessageId({ accountId: account.id, folder, uid: message.uid, uidValidity }),
    subject: String(envelope.subject || ''),
    preview: '',
    receivedAt: isoDate(message.internalDate || envelope.date),
    isRead: Boolean(message.flags?.has('\\Seen')),
    hasAttachments: hasAttachments(message.bodyStructure),
    from,
  };
}

function searchQuery({ query, filter }) {
  const criteria = {};
  if (filter === 'unread') criteria.seen = false;
  if (query) criteria.or = [{ subject: query }, { from: query }];
  if (!Object.keys(criteria).length) criteria.all = true;
  return criteria;
}

async function foldersFor(client, { refresh = false } = {}) {
  const cached = client.__dshFolders;
  if (!refresh && cached && Date.now() - cached.at < FOLDER_CACHE_TTL) return cached.folders;
  const folders = resolveFolders(await client.list());
  client.__dshFolders = { at: Date.now(), folders };
  return folders;
}

async function folderLock(client, folderKey, { readOnly }) {
  let folders = null;
  let path = folderKey === 'inbox' ? 'INBOX' : null;
  if (!path) {
    folders = await foldersFor(client);
    path = folders[folderKey];
    if (!path) {
      folders = await foldersFor(client, { refresh: true });
      path = folders[folderKey];
    }
  }
  if (!path) throw new MailError('FOLDER_NOT_FOUND', '邮箱中找不到对应的文件夹', { status: 404 });
  const lock = await client.getMailboxLock(path, { readOnly });
  return { folderKey, folders, lock, mailbox: client.mailbox };
}
function assertUidValidity(decoded, mailbox) {
  if (String(mailbox?.uidValidity ?? '') !== decoded.uidValidity) {
    throw new MailError('MESSAGE_NOT_FOUND', '邮件已不存在或邮箱已重新同步', { status: 404 });
  }
}

export async function status(account) {
  return withImap(account, async (client) => {
    const inbox = await client.status('INBOX', { messages: true, unseen: true });
    return {
      displayName: 'INBOX',
      totalCount: Number(inbox?.messages || 0),
      unreadCount: Number(inbox?.unseen || 0),
    };
  });
}

export async function verifyAccount(account) {
  const folder = await status(account);
  const transporter = createSmtpTransport(account);
  try {
    await transporter.verify();
  } catch (error) {
    throw mapMailError(error, 'SMTP');
  } finally {
    transporter.close?.();
  }
  return { folder, smtp: { verified: true } };
}

export async function listMessages(account, { folder = 'inbox', offset = 0, limit = 30, query = '', filter = 'all' } = {}) {
  const folderKey = FOLDER_KEYS.has(folder) ? folder : 'inbox';
  const safeOffset = Math.max(0, Number.parseInt(offset, 10) || 0);
  const safeLimit = Math.min(100, Math.max(1, Number.parseInt(limit, 10) || 30));
  const safeQuery = String(query || '').trim().slice(0, 200);
  const safeFilter = ['all', 'unread', 'attach'].includes(filter) ? filter : 'all';

  return withImap(account, async (client) => {
    const opened = await folderLock(client, folderKey, { readOnly: true });
    try {
      const uidValidity = String(client.mailbox.uidValidity ?? '');
      const found = await client.search(searchQuery({ query: safeQuery, filter: safeFilter }), { uid: true });
      if (!Array.isArray(found)) {
        throw new MailError('IMAP_ERROR', '邮箱服务拒绝了当前的搜索条件');
      }
      let uids = found.filter((uid) => Number.isInteger(uid) && uid > 0).sort((a, b) => b - a);
      if (safeFilter === 'attach' && uids.length) {
        const structures = await client.fetchAll(uids, { uid: true, bodyStructure: true }, { uid: true });
        const withAttachments = new Set(
          structures.filter((message) => hasAttachments(message.bodyStructure)).map((message) => message.uid),
        );
        uids = uids.filter((uid) => withAttachments.has(uid));
      }
      const total = uids.length;
      const pageUids = uids.slice(safeOffset, safeOffset + safeLimit);
      if (!pageUids.length) {
        return { items: [], total, offset: safeOffset, limit: safeLimit, folder: folderKey };
      }
      const messages = await client.fetchAll(
        pageUids,
        { uid: true, envelope: true, flags: true, internalDate: true, bodyStructure: true, size: true },
        { uid: true },
      );
      const byUid = new Map(messages.map((message) => [message.uid, message]));
      const items = pageUids
        .map((uid) => {
          const message = byUid.get(uid);
          return message ? summaryOf(message, account, folderKey, uidValidity) : null;
        })
        .filter(Boolean);
      return { items, total, offset: safeOffset, limit: safeLimit, folder: folderKey };
    } finally {
      opened.lock.release();
    }
  });
}

async function fetchParsed(account, id, decoded) {
  assertMessageForAccount(decoded, account);
  const result = await withImap(account, async (client) => {
    const opened = await folderLock(client, decoded.folder, { readOnly: true });
    try {
      assertUidValidity(decoded, client.mailbox);
      const meta = await client.fetchOne(
        String(decoded.uid),
        { uid: true, flags: true, internalDate: true, envelope: true, size: true },
        { uid: true },
      );
      if (!meta) throw new MailError('MESSAGE_NOT_FOUND', '邮件不存在或已被移动', { status: 404 });
      if ((meta.size || 0) > MAX_MESSAGE_BYTES) {
        throw new MailError('MAIL_INVALID', '邮件超过 50 MB，当前版本不支持读取', { status: 400 });
      }
      const source = await client.fetchOne(String(decoded.uid), { uid: true, source: true }, { uid: true });
      if (!source?.source) throw new MailError('MESSAGE_NOT_FOUND', '邮件正文不存在', { status: 404 });
      const parsed = await simpleParser(source.source);
      return { meta, parsed };
    } finally {
      opened.lock.release();
    }
  });
  cacheSet(`${account.id}:${id}`, result.parsed.attachments || []);
  return result;
}

function buildAttachments(parsed) {
  return (parsed.attachments || []).map((file, index) => {
    const contentId = cleanContentId(file.contentId);
    const disposition = String(file.contentDisposition || '').toLowerCase();
    return {
      id: String(index),
      name: String(file.filename || `attachment-${index + 1}`),
      contentType: String(file.contentType || 'application/octet-stream'),
      size: Number(file.size || file.content?.length || 0),
      contentId,
      isInline: Boolean(file.related || (contentId && disposition !== 'attachment')),
      content: file.content,
    };
  });
}

function embedInline(html, attachments, { inlineImages, attachmentUrl }) {
  const inline = attachments.filter((file) => file.isInline && /^image\//i.test(file.contentType) && file.contentId);
  if (!inline.length || !inlineImages) return { html, inlineCount: inline.length };
  let body = html;
  let total = 0;
  for (const file of inline.slice(0, 8)) {
    if (total > 4 * 1024 * 1024) break;
    let replacement;
    if (inlineImages === 'url' && typeof attachmentUrl === 'function') {
      replacement = attachmentUrl(file);
    } else {
      if (!file.content || file.content.length > 2 * 1024 * 1024) continue;
      total += file.content.length;
      replacement = `data:${file.contentType};base64,${file.content.toString('base64')}`;
    }
    for (const cid of [file.contentId, encodeURIComponent(file.contentId)]) {
      body = body.split(`cid:${cid}`).join(replacement);
    }
  }
  return { html: body, inlineCount: inline.length };
}

export async function getMessage(account, id, { inlineImages = false, attachmentUrl = null } = {}) {
  const decoded = decodeMessageId(id);
  const { meta, parsed } = await fetchParsed(account, id, decoded);
  const attachments = buildAttachments(parsed);
  const html = typeof parsed.html === 'string' ? parsed.html : '';
  const text = typeof parsed.text === 'string' ? parsed.text : '';
  const embedded = html ? embedInline(html, attachments, { inlineImages, attachmentUrl }) : { html: '', inlineCount: 0 };
  const inline = attachments.filter((file) => file.isInline);
  return {
    id,
    subject: String(parsed.subject || meta.envelope?.subject || ''),
    preview: '',
    receivedAt: isoDate(parsed.date || meta.internalDate || meta.envelope?.date),
    isRead: Boolean(meta.flags?.has('\\Seen')),
    hasAttachments: attachments.some((file) => !file.isInline),
    from: normalizeAddresses(parsed.from)[0] || normalizeAddresses(meta.envelope?.from)[0] || null,
    to: normalizeAddresses(parsed.to),
    cc: normalizeAddresses(parsed.cc),
    bodyType: html ? 'HTML' : text ? 'TEXT' : normalizeBodyType(''),
    body: html ? embedded.html : text,
    attachments: attachments
      .filter((file) => !file.isInline)
      .map((file) => ({
        id: file.id,
        name: file.name,
        contentType: file.contentType,
        size: file.size,
        contentId: file.contentId,
      })),
    inlineImages: inline.filter((file) => /^image\//i.test(file.contentType) && file.contentId).length,
  };
}

export async function getAttachment(account, id, attachmentId) {
  const decoded = decodeMessageId(id);
  assertMessageForAccount(decoded, account);
  const key = `${account.id}:${id}`;
  let attachments = cacheGet(key);
  if (!attachments) {
    const fetched = await fetchParsed(account, id, decoded);
    attachments = fetched.parsed.attachments;
  }
  const index = Number.parseInt(String(attachmentId), 10);
  if (!Number.isInteger(index) || index < 0 || !attachments[index]) {
    throw new MailError('MESSAGE_NOT_FOUND', '附件不存在', { status: 404 });
  }
  const file = attachments[index];
  return {
    name: file.filename || `attachment-${index + 1}`,
    contentType: file.contentType || 'application/octet-stream',
    content: file.content || Buffer.alloc(0),
  };
}

export async function markRead(account, id, isRead = true) {
  const decoded = decodeMessageId(id);
  assertMessageForAccount(decoded, account);
  await withImap(account, async (client) => {
    const opened = await folderLock(client, decoded.folder, { readOnly: false });
    try {
      assertUidValidity(decoded, client.mailbox);
      const ok = isRead
        ? await client.messageFlagsAdd(String(decoded.uid), ['\\Seen'], { uid: true })
        : await client.messageFlagsRemove(String(decoded.uid), ['\\Seen'], { uid: true });
      if (!ok) throw new MailError('MESSAGE_NOT_FOUND', '邮件不存在或已被移动', { status: 404 });
    } finally {
      opened.lock.release();
    }
  }, { retry: false });
  return true;
}

export async function deleteMessage(account, id, { hard = false } = {}) {
  const decoded = decodeMessageId(id);
  assertMessageForAccount(decoded, account);
  await withImap(account, async (client) => {
    const folders = await foldersFor(client);
    if (hard) {
      const opened = await folderLock(client, decoded.folder, { readOnly: false });
      try {
        assertUidValidity(decoded, client.mailbox);
        const ok = await client.messageDelete(String(decoded.uid), { uid: true });
        if (!ok) throw new MailError('MESSAGE_NOT_FOUND', '邮件不存在或已被移动', { status: 404 });
      } finally {
        opened.lock.release();
      }
    } else {
      if (decoded.folder === 'deleteditems') {
        throw new MailError('MAIL_INVALID', '邮件已在已删除中，彻底删除请使用 hard 删除', { status: 400 });
      }
      if (!folders.deleteditems) {
        throw new MailError('FOLDER_NOT_FOUND', '邮箱中找不到已删除文件夹', { status: 404 });
      }
      const opened = await folderLock(client, decoded.folder, { readOnly: false });
      try {
        assertUidValidity(decoded, client.mailbox);
        const result = await client.messageMove(String(decoded.uid), folders.deleteditems, { uid: true });
        if (!result) throw new MailError('MESSAGE_NOT_FOUND', '邮件不存在或已被移动', { status: 404 });
      } finally {
        opened.lock.release();
      }
    }
  }, { retry: false });
  ATTACHMENT_CACHE.delete(`${account.id}:${id}`);
  return true;
}

export async function sendMessage(account, { to = [], cc = [], subject = '', text = '', html = '' } = {}) {
  const transporter = createSmtpTransport(account);
  try {
    const info = await transporter.sendMail({
      from: account.displayName
        ? { name: account.displayName, address: account.email }
        : account.email,
      to,
      cc,
      subject: String(subject || '').replace(/[\r\n]+/g, ' ').slice(0, 500),
      text,
      html,
    });
    if (Array.isArray(info.rejected) && info.rejected.length) {
      throw new MailError('SMTP_ERROR', `SMTP 拒绝收件人：${info.rejected.join(', ')}`, { status: 502 });
    }
    return {
      accepted: Array.isArray(info.accepted) ? info.accepted.length : 0,
      messageId: info.messageId || '',
    };
  } catch (error) {
    throw mapMailError(error, 'SMTP');
  } finally {
    transporter.close?.();
  }
}

export {
  ATTACHMENT_CACHE_TTL,
  FALLBACK_FOLDERS,
  MAX_MESSAGE_BYTES,
  clearMessageCache,
  mapMailError,
};
