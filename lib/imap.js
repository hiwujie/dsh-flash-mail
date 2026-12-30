// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin
// Modified 2026-12-21: outgoing Bcc, attachments and reply threading; messageId on read.
// Modified 2026-12-22: structured search filters (from/subject/body/since/until).
// Modified 2026-12-22: IMAP folder management and custom-folder message operations.
// Modified 2026-12-22: starred messages (\Flagged), starred filter and the virtual 'starred' folder.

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
import { searchDateBoundary } from './search.js';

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
const FOLDER_DELIMITER_FALLBACK = '/';
const MAX_FOLDER_PATH_LENGTH = 500;
const MAX_FOLDER_NAME_LENGTH = 100;
const FOLDER_CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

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
    clientInfo: { name: 'dsh-flash-mail', vendor: 'dsh-flash-mail' },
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

function normalizeMailboxList(mailboxes = []) {
  return (Array.isArray(mailboxes) ? mailboxes : [])
    .filter((entry) => entry && typeof entry.path === 'string' && entry.path)
    .map((entry) => ({
      path: entry.path,
      name: typeof entry.name === 'string' && entry.name ? entry.name : entry.path,
      delimiter: typeof entry.delimiter === 'string' ? entry.delimiter : '',
      specialUse: typeof entry.specialUse === 'string' ? entry.specialUse : '',
    }));
}

function delimiterOf(mailboxes = []) {
  const list = Array.isArray(mailboxes) ? mailboxes : [];
  for (const entry of list) {
    if (entry && typeof entry.delimiter === 'string' && entry.delimiter) return entry.delimiter;
  }
  return FOLDER_DELIMITER_FALLBACK;
}

function parentPathOf(path, delimiter) {
  if (!delimiter) return '';
  const index = String(path).lastIndexOf(delimiter);
  if (index <= 0) return '';
  return String(path).slice(0, index);
}

/** Validate a new folder name: trimmed, 1-100 chars, no controls and no separators. */
export function validateFolderName(value, delimiter = FOLDER_DELIMITER_FALLBACK) {
  const name = typeof value === 'string' ? value.trim() : String(value ?? '').trim();
  if (!name) throw new MailError('MAIL_INVALID', '文件夹名称不能为空', { status: 400 });
  if (name.length > MAX_FOLDER_NAME_LENGTH) {
    throw new MailError('MAIL_INVALID', '文件夹名称过长（最多 100 个字符）', { status: 400 });
  }
  if (FOLDER_CONTROL_CHARS.test(name)) {
    throw new MailError('MAIL_INVALID', '文件夹名称包含非法字符', { status: 400 });
  }
  if (/[\\/]/.test(name) || (delimiter && name.includes(delimiter))) {
    throw new MailError('MAIL_INVALID', '文件夹名称不能包含路径分隔符', { status: 400 });
  }
  if (name === '.' || name === '..') throw new MailError('MAIL_INVALID', '文件夹名称无效', { status: 400 });
  return name;
}

/** Validate a folder path (special key or custom path): trimmed, <=500 chars, no controls. */
export function validateFolderPath(value, { allowEmpty = false } = {}) {
  const path = typeof value === 'string' ? value.trim() : String(value ?? '').trim();
  if (!path) {
    if (allowEmpty) return '';
    throw new MailError('MAIL_INVALID', '缺少文件夹路径', { status: 400 });
  }
  if (path.length > MAX_FOLDER_PATH_LENGTH) {
    throw new MailError('MAIL_INVALID', '文件夹路径过长（最多 500 个字符）', { status: 400 });
  }
  if (FOLDER_CONTROL_CHARS.test(path)) {
    throw new MailError('MAIL_INVALID', '文件夹路径包含非法字符', { status: 400 });
  }
  return path;
}

/**
 * Turn raw IMAP mailbox entries into the folder list contract: INBOX first,
 * then resolved special folders, other special-use folders, then custom
 * folders by path. Special/system folders are marked `protected`.
 */
export function buildFolderList(mailboxes = [], resolved = resolveFolders(mailboxes)) {
  const list = normalizeMailboxList(mailboxes);
  const delimiter = delimiterOf(list);
  const specialPaths = new Set([resolved?.sentitems, resolved?.drafts, resolved?.deleteditems].filter(Boolean));
  const folders = list.map((entry) => {
    const entryDelimiter = entry.delimiter || delimiter;
    const parent = parentPathOf(entry.path, entryDelimiter);
    const isInbox = entry.path.toUpperCase() === 'INBOX';
    const protectedFolder = isInbox || specialPaths.has(entry.path) || Boolean(entry.specialUse);
    return {
      path: entry.path,
      name: entry.name || entry.path,
      delimiter: entryDelimiter,
      specialUse: entry.specialUse || '',
      protected: protectedFolder,
      ...(parent ? { parent } : {}),
    };
  });
  const rankOf = (folder) => {
    if (folder.path.toUpperCase() === 'INBOX') return 0;
    if (folder.path === resolved?.sentitems) return 1;
    if (folder.path === resolved?.drafts) return 2;
    if (folder.path === resolved?.deleteditems) return 3;
    return folder.specialUse ? 4 : 5;
  };
  folders.sort((left, right) => rankOf(left) - rankOf(right) || left.path.localeCompare(right.path));
  return { folders, delimiter };
}

function isSafeFolderValue(value) {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_FOLDER_PATH_LENGTH &&
    !FOLDER_CONTROL_CHARS.test(value)
  );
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
      !isSafeFolderValue(parsed.f) ||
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

function hasFlag(flags, name) {
  if (!flags) return false;
  if (typeof flags.has === 'function') return flags.has(name);
  if (Array.isArray(flags)) return flags.includes(name);
  return false;
}

export function summaryOf(message, account, folder, uidValidity) {
  const envelope = message.envelope || {};
  const from = normalizeAddresses(envelope.from)[0] || null;
  return {
    id: encodeMessageId({ accountId: account.id, folder, uid: message.uid, uidValidity }),
    subject: String(envelope.subject || ''),
    preview: '',
    receivedAt: isoDate(message.internalDate || envelope.date),
    isRead: hasFlag(message.flags, '\\Seen'),
    isStarred: hasFlag(message.flags, '\\Flagged'),
    hasAttachments: hasAttachments(message.bodyStructure),
    from,
  };
}

const QUERY_SEARCH_FIELDS = ['subject', 'from'];

function baseSearchCriteria({
  filter,
  from = '',
  to = '',
  subject = '',
  body = '',
  text = '',
  since = '',
  until = '',
} = {}) {
  const criteria = {};
  if (filter === 'unread') criteria.seen = false;
  if (filter === 'starred') criteria.flagged = true;
  if (from) criteria.from = from;
  if (to) criteria.to = to;
  if (subject) criteria.subject = subject;
  if (body) criteria.body = body;
  if (text) criteria.text = text;
  const sinceDate = searchDateBoundary(since);
  if (sinceDate) criteria.since = sinceDate;
  const untilDate = searchDateBoundary(until, { until: true });
  if (untilDate) criteria.before = untilDate;
  return criteria;
}

function searchQuery({ query = '', queryField = '', ...filters } = {}) {
  const criteria = baseSearchCriteria(filters);
  if (query && QUERY_SEARCH_FIELDS.includes(queryField)) criteria[queryField] = query;
  if (!Object.keys(criteria).length) criteria.all = true;
  return criteria;
}

async function runSearch(client, criteria) {
  const found = await client.search(criteria, { uid: true });
  if (!Array.isArray(found)) {
    throw new MailError('IMAP_ERROR', '邮箱服务拒绝了当前的搜索条件');
  }
  return Array.from(new Set(found.filter((uid) => Number.isInteger(uid) && uid > 0)));
}

/**
 * Some IMAP servers return an empty result for OR instead of refusing it.
 * Run the two sides of a free-text query as independent SEARCH commands and
 * merge the UIDs. A structured filter on the same field is intersected rather
 * than overwritten.
 */
async function searchUidsWithClient(client, options = {}, { flagged = false } = {}) {
  const base = baseSearchCriteria(options);
  // Some servers ignore BODY/TEXT and return every message. Keep these two
  // filters local so the result is correct even on those servers.
  delete base.body;
  delete base.text;
  const query = String(options.query || '').trim().slice(0, 200);
  const withFlags = (criteria) => (flagged ? { ...criteria, flagged: true } : criteria);
  const run = (criteria) => runSearch(client, withFlags(criteria));
  if (!query) return (await run(Object.keys(base).length ? base : { all: true })).sort((a, b) => b - a);

  const merged = new Set();
  for (const field of QUERY_SEARCH_FIELDS) {
    let branch;
    if (Object.hasOwn(base, field)) {
      const common = { ...base };
      delete common[field];
      const left = new Set(await run({ ...common, [field]: base[field] }));
      branch = (await run({ ...common, [field]: query })).filter((uid) => left.has(uid));
    } else {
      branch = await run({ ...base, [field]: query });
    }
    for (const uid of branch) merged.add(uid);
  }
  return [...merged].sort((a, b) => b - a);
}

const LOCAL_TEXT_BATCH = 20;

async function filterLocalTextUids(client, uids, { body = '', text = '' } = {}) {
  const wantedBody = String(body || '').trim().toLowerCase();
  const wantedText = String(text || '').trim().toLowerCase();
  if (!uids.length || (!wantedBody && !wantedText)) return uids;
  const matched = new Set();
  for (let index = 0; index < uids.length; index += LOCAL_TEXT_BATCH) {
    const batch = uids.slice(index, index + LOCAL_TEXT_BATCH);
    const rows = await client.fetchAll(batch, { uid: true, source: true }, { uid: true });
    for (const row of Array.isArray(rows) ? rows : []) {
      if (!row?.source) continue;
      const parsed = await simpleParser(row.source);
      const plain = `${parsed.text || ''} ${String(parsed.html || '').replace(/<[^>]+>/g, ' ')}`.toLowerCase();
      if (wantedBody && !plain.includes(wantedBody)) continue;
      if (wantedText) {
        const addresses = [parsed.from, parsed.to, parsed.cc, parsed.bcc]
          .map((entry) => entry?.text || '')
          .join(' ');
        const haystack = `${parsed.subject || ''} ${addresses} ${plain}`.toLowerCase();
        if (!haystack.includes(wantedText)) continue;
      }
      if (Number.isInteger(row.uid)) matched.add(row.uid);
    }
  }
  return uids.filter((uid) => matched.has(uid));
}

function attachmentNames(bodyStructure) {
  if (!bodyStructure) return [];
  if (Array.isArray(bodyStructure.childNodes) && bodyStructure.childNodes.length) {
    return bodyStructure.childNodes.flatMap(attachmentNames);
  }
  const disposition = String(bodyStructure.disposition || '').toLowerCase();
  if (disposition === 'inline') return [];
  const filename = bodyStructure.dispositionParameters?.filename || bodyStructure.parameters?.name;
  if (!filename) return [];
  if (disposition && disposition !== 'attachment') return [];
  return [String(filename)];
}

function matchesAttachmentName(bodyStructure, needle) {
  const wanted = String(needle || '').trim().toLowerCase();
  if (!wanted) return true;
  return attachmentNames(bodyStructure).some((name) => name.toLowerCase().includes(wanted));
}

async function filterAttachmentUids(client, uids, { attachOnly = false, attachmentName = '' } = {}) {
  if (!uids.length || (!attachOnly && !attachmentName)) return uids;
  const structures = await client.fetchAll(uids, { uid: true, bodyStructure: true }, { uid: true });
  const matched = new Set();
  for (const message of Array.isArray(structures) ? structures : []) {
    if (attachOnly && !hasAttachments(message.bodyStructure)) continue;
    if (attachmentName && !matchesAttachmentName(message.bodyStructure, attachmentName)) continue;
    if (Number.isInteger(message.uid)) matched.add(message.uid);
  }
  return uids.filter((uid) => matched.has(uid));
}

function invalidateFolderCache(client) {
  if (client) client.__dshFolders = null;
}

/**
 * Load (or reuse, for five minutes) the raw mailbox list plus the resolved
 * special-folder map. The cache lives on the pooled client and is dropped
 * after every folder mutation.
 */
async function loadMailboxes(client, { refresh = false } = {}) {
  const cached = client.__dshFolders;
  if (
    !refresh &&
    cached &&
    Array.isArray(cached.mailboxes) &&
    cached.folders &&
    Date.now() - cached.at < FOLDER_CACHE_TTL
  ) {
    return cached;
  }
  const mailboxes = normalizeMailboxList(await client.list());
  const folders = resolveFolders(mailboxes);
  client.__dshFolders = { at: Date.now(), folders, mailboxes };
  return client.__dshFolders;
}

async function foldersFor(client, { refresh = false } = {}) {
  return (await loadMailboxes(client, { refresh })).folders;
}

/**
 * Resolve a special key or a custom folder path to an IMAP mailbox path.
 * Custom paths are only returned after they exist in the mailbox list, so
 * untrusted input never reaches the server as a mailbox name.
 */
export async function resolveFolderPath(client, folderKey) {
  const raw = typeof folderKey === 'string' ? folderKey : String(folderKey ?? '');
  if (raw === 'inbox') return 'INBOX';
  if (FOLDER_KEYS.has(raw)) {
    let state = await loadMailboxes(client);
    let path = state.folders[raw];
    if (!path) {
      state = await loadMailboxes(client, { refresh: true });
      path = state.folders[raw];
    }
    if (!path) throw new MailError('FOLDER_NOT_FOUND', '邮箱中找不到对应的文件夹', { status: 404 });
    return path;
  }
  const custom = raw.trim();
  if (custom.toUpperCase() === 'INBOX') return 'INBOX';
  if (!custom || custom.length > MAX_FOLDER_PATH_LENGTH || FOLDER_CONTROL_CHARS.test(custom)) {
    throw new MailError('FOLDER_NOT_FOUND', '邮箱中找不到对应的文件夹', { status: 404 });
  }
  let state = await loadMailboxes(client);
  let found = state.mailboxes.some((entry) => entry.path === custom);
  if (!found) {
    state = await loadMailboxes(client, { refresh: true });
    found = state.mailboxes.some((entry) => entry.path === custom);
  }
  if (!found) throw new MailError('FOLDER_NOT_FOUND', '邮箱中找不到对应的文件夹', { status: 404 });
  return custom;
}

export async function folderLock(client, folderKey, { readOnly = true } = {}) {
  const path = await resolveFolderPath(client, folderKey);
  const lock = await client.getMailboxLock(path, { readOnly });
  return { folderKey, path, lock, mailbox: client.mailbox };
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

function makeFolderMeta(path, mailboxes, { name = '', specialUse = '' } = {}) {
  const delimiter = delimiterOf(mailboxes);
  const parent = parentPathOf(path, delimiter);
  const fallbackName = parent ? path.slice(parent.length + delimiter.length) : path;
  return {
    path,
    name: name || fallbackName || path,
    delimiter,
    specialUse,
    protected: false,
    ...(parent ? { parent } : {}),
  };
}

function folderMetaOf(mailboxes, resolved, path) {
  return buildFolderList(mailboxes, resolved).folders.find((folder) => folder.path === path) || null;
}

async function freshMailboxes(client) {
  const mailboxes = normalizeMailboxList(await client.list());
  const folders = resolveFolders(mailboxes);
  client.__dshFolders = { at: Date.now(), folders, mailboxes };
  return client.__dshFolders;
}

/** List mailboxes (INBOX first, specials, then custom paths). Client-level helper for tests. */
export async function listFoldersWithClient(client) {
  const state = await freshMailboxes(client);
  const listed = buildFolderList(state.mailboxes, state.folders);
  const keyByPath = new Map();
  for (const key of ['inbox', 'sentitems', 'drafts', 'deleteditems']) {
    const path = state.folders[key];
    if (path) keyByPath.set(path, key);
  }
  const folders = [];
  for (const folder of listed.folders) {
    const enriched = { ...folder };
    const key = keyByPath.get(folder.path);
    if (key) enriched.key = key;
    if (typeof client.status === 'function') {
      try {
        const counts = await client.status(folder.path, { messages: true, unseen: true });
        enriched.unreadCount = Math.max(0, Number(counts?.unseen) || 0);
        enriched.totalCount = Math.max(0, Number(counts?.messages) || 0);
      } catch {
        // Per-folder counts are advisory: a STATUS failure must not hide the folder.
      }
    }
    folders.push(enriched);
  }
  return { ...listed, folders };
}

export async function createFolderWithClient(client, { name, parent = '' } = {}) {
  const state = await freshMailboxes(client);
  const delimiter = delimiterOf(state.mailboxes);
  const folderName = validateFolderName(name, delimiter);
  const parentPath = validateFolderPath(parent, { allowEmpty: true });
  if (parentPath) {
    const exists = parentPath.toUpperCase() === 'INBOX' || state.mailboxes.some((entry) => entry.path === parentPath);
    if (!exists) throw new MailError('FOLDER_NOT_FOUND', '找不到指定的父文件夹', { status: 404 });
  }
  const path = parentPath ? `${parentPath}${delimiter}${folderName}` : folderName;
  if (state.mailboxes.some((entry) => entry.path === path)) {
    throw new MailError('MAIL_INVALID', '已存在同名文件夹', { status: 400 });
  }
  await client.mailboxCreate(path);
  invalidateFolderCache(client);
  return makeFolderMeta(path, state.mailboxes, { name: folderName });
}

export async function renameFolderWithClient(client, { path, newName } = {}) {
  const target = validateFolderPath(path);
  const state = await freshMailboxes(client);
  const delimiter = delimiterOf(state.mailboxes);
  const entry = state.mailboxes.find((item) => item.path === target);
  if (!entry) throw new MailError('FOLDER_NOT_FOUND', '邮箱中找不到对应的文件夹', { status: 404 });
  const meta = folderMetaOf(state.mailboxes, state.folders, target);
  if (meta?.protected) throw new MailError('MAIL_INVALID', '受保护的文件夹不能重命名', { status: 400 });
  const cleanName = validateFolderName(newName, delimiter);
  const parent = parentPathOf(target, delimiter);
  const newPath = parent ? `${parent}${delimiter}${cleanName}` : cleanName;
  if (newPath === target) return meta;
  if (state.mailboxes.some((item) => item.path === newPath)) {
    throw new MailError('MAIL_INVALID', '已存在同名文件夹', { status: 400 });
  }
  await client.mailboxRename(target, newPath);
  invalidateFolderCache(client);
  return makeFolderMeta(newPath, state.mailboxes, { name: cleanName });
}

export async function deleteFolderWithClient(client, { path } = {}) {
  const target = validateFolderPath(path);
  const state = await freshMailboxes(client);
  const entry = state.mailboxes.find((item) => item.path === target);
  if (!entry) throw new MailError('FOLDER_NOT_FOUND', '邮箱中找不到对应的文件夹', { status: 404 });
  const meta = folderMetaOf(state.mailboxes, state.folders, target);
  if (meta?.protected) throw new MailError('MAIL_INVALID', '受保护的文件夹不能删除', { status: 400 });
  await client.mailboxDelete(target);
  invalidateFolderCache(client);
  return { removed: true };
}

export async function emptyFolderWithClient(client, { path } = {}) {
  const target = validateFolderPath(path);
  const state = await freshMailboxes(client);
  const entry = state.mailboxes.find((item) => item.path === target);
  if (!entry) throw new MailError('FOLDER_NOT_FOUND', '邮箱中找不到对应的文件夹', { status: 404 });
  const meta = folderMetaOf(state.mailboxes, state.folders, target);
  if (meta?.protected) throw new MailError('MAIL_INVALID', '受保护的文件夹不能清空', { status: 400 });
  return emptyMailboxWithClient(client, target);
}

async function emptyMailboxWithClient(client, target) {
  const lock = await client.getMailboxLock(target, { readOnly: false });
  try {
    const uids = await client.search({ all: true }, { uid: true });
    if (!Array.isArray(uids) || !uids.length) return { emptied: 0 };
    const ok = await client.messageDelete(uids, { uid: true });
    if (!ok) throw new MailError('IMAP_ERROR', '清空文件夹失败', { status: 502 });
    return { emptied: uids.length };
  } finally {
    lock.release();
  }
}

/** Empty the resolved Trash folder; unlike emptyFolder this is intentionally allowed on the system folder. */
export async function emptyTrashWithClient(client) {
  const state = await freshMailboxes(client);
  const target = state.folders.deleteditems;
  if (!target) throw new MailError('FOLDER_NOT_FOUND', '邮箱中找不到已删除文件夹', { status: 404 });
  return emptyMailboxWithClient(client, target);
}

export async function listFolders(account) {
  return withImap(account, async (client) => listFoldersWithClient(client));
}

export async function createFolder(account, options = {}) {
  return withImap(account, async (client) => createFolderWithClient(client, options), { retry: false });
}

export async function renameFolder(account, options = {}) {
  return withImap(account, async (client) => renameFolderWithClient(client, options), { retry: false });
}

export async function deleteFolder(account, options = {}) {
  return withImap(account, async (client) => deleteFolderWithClient(client, options), { retry: false });
}

export async function emptyFolder(account, options = {}) {
  return withImap(account, async (client) => emptyFolderWithClient(client, options), { retry: false });
}

export async function emptyTrash(account) {
  return withImap(account, async (client) => emptyTrashWithClient(client), { retry: false });
}

function normalizeListFolder(value) {
  const raw = typeof value === 'string' ? value : String(value ?? '');
  const path = raw.trim();
  if (!path) return 'inbox';
  if (path.length > MAX_FOLDER_PATH_LENGTH) {
    throw new MailError('MAIL_INVALID', '文件夹路径过长（最多 500 个字符）', { status: 400 });
  }
  if (FOLDER_CONTROL_CHARS.test(path)) {
    throw new MailError('MAIL_INVALID', '文件夹路径包含非法字符', { status: 400 });
  }
  if (path === 'starred') return 'starred';
  if (path.toUpperCase() === 'INBOX') return 'inbox';
  return path;
}

// ---- virtual starred folder ------------------------------------------------

const STARRED_EXCLUDED_SPECIAL = new Set(['trash', 'junk', 'noselect', 'all', 'flagged']);
const STARRED_EXCLUDED_NAMES = new Set([
  'trash',
  'deleted',
  'deleted items',
  'deleted messages',
  'bin',
  'junk',
  'spam',
  'bulk',
  'bulk mail',
  '垃圾邮件',
  '垃圾箱',
  '已删除',
  '已删除邮件',
  '废纸篓',
]);

function specialTokensOf(mailbox) {
  const tokens = [];
  const push = (value) => {
    if (!value) return;
    if (typeof value === 'string') {
      for (const part of value.split(/[\s,]+/)) {
        if (part) tokens.push(part.replace(/^\\+/, '').toLowerCase());
      }
    } else if (Array.isArray(value) || value instanceof Set) {
      for (const item of value) push(item);
    }
  };
  push(mailbox?.specialUse);
  push(mailbox?.flags);
  return tokens;
}

function mailboxLeafName(path, delimiter) {
  let leaf = String(path || '');
  const delimiters = [];
  if (delimiter) delimiters.push(String(delimiter));
  if (!delimiters.includes('/')) delimiters.push('/');
  for (const mark of delimiters) {
    const index = leaf.lastIndexOf(mark);
    if (index >= 0) leaf = leaf.slice(index + mark.length);
  }
  return leaf.trim().toLowerCase();
}

/**
 * Whether a mailbox participates in the virtual 'starred' folder. Trash, Junk,
 * Noselect, All and Flagged mailboxes (by special-use/flag or by fallback
 * names) are excluded; INBOX, Sent, Drafts, Archive and custom folders are
 * included.
 */
export function isSelectableStarredMailbox(mailbox) {
  if (!mailbox || typeof mailbox.path !== 'string' || !mailbox.path) return false;
  if (specialTokensOf(mailbox).some((token) => STARRED_EXCLUDED_SPECIAL.has(token))) return false;
  const path = mailbox.path.trim().toLowerCase();
  const name = String(mailbox.name || '').trim().toLowerCase();
  const leaf = mailboxLeafName(mailbox.path, mailbox.delimiter);
  return ![path, name, leaf].some((value) => value && STARRED_EXCLUDED_NAMES.has(value));
}

/**
 * Aggregate flagged messages across every selectable IMAP folder. Results are
 * sorted by receivedAt descending (stable insertion order for ties: mailbox
 * list order, then UID descending), and offset/limit are applied after the
 * merge. Each message id encodes its real folder path and that folder's
 * UIDVALIDITY. Unavailable folders are skipped.
 */
export async function listStarredWithClient(
  client,
  account,
  {
    offset = 0,
    limit = 30,
    query = '',
    filter = 'all',
    from = '',
    to = '',
    subject = '',
    body = '',
    text = '',
    attachmentName = '',
    since = '',
    until = '',
  } = {},
) {
  const safeOffset = Math.max(0, Number.parseInt(offset, 10) || 0);
  const safeLimit = Math.min(100, Math.max(1, Number.parseInt(limit, 10) || 30));
  const safeQuery = String(query || '').trim().slice(0, 200);
  const safeFilter = ['all', 'unread', 'attach', 'starred'].includes(filter) ? filter : 'all';
  const safeFrom = String(from || '').trim().slice(0, 200);
  const safeTo = String(to || '').trim().slice(0, 200);
  const safeSubject = String(subject || '').trim().slice(0, 200);
  const safeBody = String(body || '').trim().slice(0, 200);
  const safeText = String(text || '').trim().slice(0, 200);
  const safeAttachmentName = String(attachmentName || '').trim().slice(0, 200);
  const rawMailboxes = await client.list();
  const mailboxes = (Array.isArray(rawMailboxes) ? rawMailboxes : []).filter(
    (entry) => entry && typeof entry.path === 'string' && entry.path,
  );
  const collected = [];
  const seenPaths = new Set();
  for (const mailbox of mailboxes) {
    if (seenPaths.has(mailbox.path)) continue;
    if (!isSelectableStarredMailbox(mailbox)) continue;
    seenPaths.add(mailbox.path);
    let lock = null;
    try {
      lock = await client.getMailboxLock(mailbox.path, { readOnly: true });
      const uidValidity = String(client.mailbox.uidValidity ?? '');
      let uids = await searchUidsWithClient(
        client,
        {
          query: safeQuery,
          filter: safeFilter === 'all' ? 'starred' : safeFilter,
          from: safeFrom,
          to: safeTo,
          subject: safeSubject,
          body: safeBody,
          text: safeText,
          since,
          until,
        },
        { flagged: true },
      );
      if (!uids.length) continue;
      uids = await filterLocalTextUids(client, uids, { body: safeBody, text: safeText });
      if (!uids.length) continue;
      uids = await filterAttachmentUids(client, uids, {
        attachOnly: safeFilter === 'attach',
        attachmentName: safeAttachmentName,
      });
      if (!uids.length) continue;
      const messages = await client.fetchAll(
        uids,
        { uid: true, envelope: true, flags: true, internalDate: true, bodyStructure: true, size: true },
        { uid: true },
      );
      const byUid = new Map((Array.isArray(messages) ? messages : []).map((message) => [message.uid, message]));
      for (const uid of uids) {
        const message = byUid.get(uid);
        if (message) collected.push(summaryOf(message, account, mailbox.path, uidValidity));
      }
    } catch {
      // A folder that vanished or rejected the search is skipped; the rest of
      // the aggregate is still returned.
      continue;
    } finally {
      try {
        lock?.release();
      } catch {
        // Lock cleanup is best effort.
      }
    }
  }
  collected.sort((left, right) => {
    const leftMs = Date.parse(left.receivedAt) || 0;
    const rightMs = Date.parse(right.receivedAt) || 0;
    return rightMs - leftMs;
  });
  const total = collected.length;
  const items = total ? collected.slice(safeOffset, safeOffset + safeLimit) : [];
  return { items, total, offset: safeOffset, limit: safeLimit, folder: 'starred' };
}

/** Top-level virtual starred listing (used by tests/CLI callers; the service goes through listMessages). */
export async function listStarredMessages(account, options = {}) {
  return withImap(account, (client) => listStarredWithClient(client, account, options));
}

export const listStarredMessagesWithClient = listStarredWithClient;

export async function listMessages(
  account,
  {
    folder = 'inbox',
    offset = 0,
    limit = 30,
    query = '',
    filter = 'all',
    from = '',
    to = '',
    subject = '',
    body = '',
    text = '',
    attachmentName = '',
    since = '',
    until = '',
  } = {},
) {
  const folderKey = normalizeListFolder(folder);
  const safeOffset = Math.max(0, Number.parseInt(offset, 10) || 0);
  const safeLimit = Math.min(100, Math.max(1, Number.parseInt(limit, 10) || 30));
  const safeQuery = String(query || '').trim().slice(0, 200);
  const safeFilter = ['all', 'unread', 'attach', 'starred'].includes(filter) ? filter : 'all';
  const safeFrom = String(from || '').trim().slice(0, 200);
  const safeTo = String(to || '').trim().slice(0, 200);
  const safeSubject = String(subject || '').trim().slice(0, 200);
  const safeBody = String(body || '').trim().slice(0, 200);
  const safeText = String(text || '').trim().slice(0, 200);
  const safeAttachmentName = String(attachmentName || '').trim().slice(0, 200);

  return withImap(account, async (client) => {
    if (folderKey === 'starred') {
      return listStarredWithClient(client, account, {
        offset: safeOffset,
        limit: safeLimit,
        query: safeQuery,
        filter: safeFilter,
        from: safeFrom,
        to: safeTo,
        subject: safeSubject,
        body: safeBody,
        text: safeText,
        attachmentName: safeAttachmentName,
        since,
        until,
      });
    }
    const opened = await folderLock(client, folderKey, { readOnly: true });
    try {
      const uidValidity = String(client.mailbox.uidValidity ?? '');
      let uids = await searchUidsWithClient(client, {
        query: safeQuery,
        filter: safeFilter,
        from: safeFrom,
        to: safeTo,
        subject: safeSubject,
        body: safeBody,
        text: safeText,
        since,
        until,
      });
      uids = await filterLocalTextUids(client, uids, { body: safeBody, text: safeText });
      uids = await filterAttachmentUids(client, uids, {
        attachOnly: safeFilter === 'attach',
        attachmentName: safeAttachmentName,
      });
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
    messageId: String(parsed.messageId || ''),
    subject: String(parsed.subject || meta.envelope?.subject || ''),
    preview: '',
    receivedAt: isoDate(parsed.date || meta.internalDate || meta.envelope?.date),
    isRead: hasFlag(meta.flags, '\\Seen'),
    isStarred: hasFlag(meta.flags, '\\Flagged'),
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

/**
 * Read the attachments shown by the reader in one MIME parse. This is used by
 * ZIP downloads; unlike repeated getAttachment calls it cannot evict or count
 * the same parsed message once per file from the bounded attachment cache.
 */
export function archiveAttachmentsFromParsed(parsed) {
  return buildAttachments(parsed)
    .filter((file) => !file.isInline)
    .map((file) => ({
      name: file.name,
      contentType: file.contentType,
      content: Buffer.isBuffer(file.content) ? file.content : Buffer.from(file.content || []),
    }));
}

export async function getAttachments(account, id, { signal } = {}) {
  const decoded = decodeMessageId(id);
  assertMessageForAccount(decoded, account);
  const { meta, parsed } = await fetchParsed(account, id, decoded);
  signal?.throwIfAborted();
  return {
    subject: String(parsed.subject || meta.envelope?.subject || ''),
    attachments: archiveAttachmentsFromParsed(parsed),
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

/**
 * Set or clear the \Flagged star flag for one message. The id must belong to
 * the account and current UIDVALIDITY; the message is verified before any flag
 * change and an already-desired flag state is a no-op success.
 */
export async function setStarredWithClient(client, account, id, starred = true) {
  const decoded = decodeMessageId(id);
  assertMessageForAccount(decoded, account);
  const wanted = Boolean(starred);
  const opened = await folderLock(client, decoded.folder, { readOnly: false });
  try {
    assertUidValidity(decoded, client.mailbox);
    const meta = await client.fetchOne(String(decoded.uid), { uid: true, flags: true }, { uid: true });
    if (!meta) throw new MailError('MESSAGE_NOT_FOUND', '邮件不存在或已被移动', { status: 404 });
    const current = hasFlag(meta.flags, '\\Flagged');
    if (current === wanted) return true;
    const ok = wanted
      ? await client.messageFlagsAdd(String(decoded.uid), ['\\Flagged'], { uid: true })
      : await client.messageFlagsRemove(String(decoded.uid), ['\\Flagged'], { uid: true });
    if (!ok) throw new MailError('MESSAGE_NOT_FOUND', '邮件不存在或已被移动', { status: 404 });
    return true;
  } finally {
    opened.lock.release();
  }
}

/** Star/unstar one message (IMAP only; EWS dispatch rejects it in lib/mail.js). */
export async function setStarred(account, id, starred = true) {
  const wanted = Boolean(starred);
  return withImap(account, (client) => setStarredWithClient(client, account, id, wanted), { retry: false });
}

/** Alias kept for callers that prefer the mail-noun naming. */
export async function starMessage(account, id, starred = true) {
  return setStarred(account, id, starred);
}

export const starMessageWithClient = setStarredWithClient;

function folderKeyForPath(folders, targetPath) {
  if (targetPath === 'INBOX') return 'inbox';
  for (const key of ['sentitems', 'drafts', 'deleteditems']) {
    if (folders[key] === targetPath) return key;
  }
  return targetPath;
}

async function moveDecodedWithClient(client, account, decoded, to) {
  assertMessageForAccount(decoded, account);
  const folders = await foldersFor(client);
  const sourcePath = await resolveFolderPath(client, decoded.folder);
  const targetPath = await resolveFolderPath(client, to);
  if (sourcePath === targetPath) {
    throw new MailError('MAIL_INVALID', '目标文件夹与当前文件夹相同', { status: 400 });
  }
  const targetKey = folderKeyForPath(folders, targetPath);
  const opened = await folderLock(client, decoded.folder, { readOnly: false });
  try {
    assertUidValidity(decoded, client.mailbox);
    const result = await client.messageMove(String(decoded.uid), targetPath, { uid: true });
    if (!result) throw new MailError('MESSAGE_NOT_FOUND', '邮件不存在或已被移动', { status: 404 });
    const mapped = result.uidMap instanceof Map
      ? result.uidMap.get(Number(decoded.uid))
      : result.uidMap && typeof result.uidMap === 'object'
        ? result.uidMap[String(decoded.uid)] ?? result.uidMap[Number(decoded.uid)]
        : result.uid;
    const movedUid = Number(mapped);
    const movedValidity = result.uidValidity ?? client.mailbox?.uidValidity;
    const id = Number.isInteger(movedUid) && movedUid > 0 && movedValidity !== undefined
      ? encodeMessageId({ accountId: account.id, folder: targetKey, uid: movedUid, uidValidity: String(movedValidity) })
      : '';
    return { moved: true, id, folder: targetKey };
  } finally {
    opened.lock.release();
  }
}

/** Move one verified message to an existing target folder (special key or custom path). */
export async function moveMessageWithClient(client, account, id, { to } = {}) {
  const decoded = decodeMessageId(id);
  return moveDecodedWithClient(client, account, decoded, to);
}

export async function moveMessage(account, id, options = {}) {
  const result = await withImap(account, (client) => moveMessageWithClient(client, account, id, options), { retry: false });
  ATTACHMENT_CACHE.delete(`${account.id}:${id}`);
  return result;
}

export async function deleteMessageWithClient(client, account, id, { hard = false } = {}) {
  const decoded = decodeMessageId(id);
  assertMessageForAccount(decoded, account);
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
    return { deleted: true, id: '' };
  }
  if (decoded.folder === 'deleteditems') {
    throw new MailError('MAIL_INVALID', '邮件已在已删除中，彻底删除请使用 hard 删除', { status: 400 });
  }
  if (!folders.deleteditems) {
    throw new MailError('FOLDER_NOT_FOUND', '邮箱中找不到已删除文件夹', { status: 404 });
  }
  const currentPath = await resolveFolderPath(client, decoded.folder);
  if (currentPath === folders.deleteditems) {
    throw new MailError('MAIL_INVALID', '邮件已在已删除中，彻底删除请使用 hard 删除', { status: 400 });
  }
  const moved = await moveDecodedWithClient(client, account, decoded, 'deleteditems');
  return { moved: true, id: moved.id, folder: 'deleteditems' };
}

export async function deleteMessage(account, id, { hard = false } = {}) {
  const result = await withImap(account, (client) => deleteMessageWithClient(client, account, id, { hard }), { retry: false });
  ATTACHMENT_CACHE.delete(`${account.id}:${id}`);
  return result || true;
}

/**
 * Build the nodemailer message object. Bcc is passed as its own envelope field
 * and never added to visible headers; attachments are mapped from the draft
 * shape `{ filename, content, contentType }`.
 */
export function buildSmtpMessage(
  account,
  { to = [], cc = [], bcc = [], subject = '', text = '', html = '', attachments = [], inReplyTo = '', references = [] } = {},
) {
  const message = {
    from: account.displayName ? { name: account.displayName, address: account.email } : account.email,
    to,
    cc,
    bcc,
    subject: String(subject || '').replace(/[\r\n]+/g, ' ').slice(0, 500),
    text,
    html,
  };
  const files = (Array.isArray(attachments) ? attachments : [])
    .filter((item) => item && item.content)
    .map((item) => ({
      filename: String(item.filename || item.name || 'attachment').replace(/[\r\n]+/g, ' ').slice(0, 180) || 'attachment',
      content: item.content,
      contentType: item.contentType || undefined,
    }));
  if (files.length) message.attachments = files;
  const replyTo = String(inReplyTo || '').trim();
  if (replyTo) message.inReplyTo = replyTo;
  if (Array.isArray(references)) {
    const ids = references.map((value) => String(value || '').trim()).filter(Boolean);
    if (ids.length) message.references = ids;
  } else if (typeof references === 'string' && references.trim()) {
    message.references = references.trim();
  }
  return message;
}

export async function sendMessage(account, options = {}) {
  const transporter = createSmtpTransport(account);
  try {
    const info = await transporter.sendMail(buildSmtpMessage(account, options));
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
  searchQuery,
  searchUidsWithClient,
};
