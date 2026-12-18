// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin

/**
 * HTTP layer for the mailbox: panel assets and JSON API on one prefix. The Host
 * adapter adds the session check; this module only knows requests/responses.
 */
import { readFile } from 'node:fs/promises';
import { createDiskCache } from './cache.js';
import { deleteAccount, loadAccount, loadConfig, normalizeAccount, publicAccount, publicConfig, saveAccount, selectAccount, validateAccount } from './config.js';
import { MailError, publicError } from './errors.js';
import * as defaultMail from './mail.js';
import { listProviders } from './providers.js';

const PANEL_DIR = new URL('../public/', import.meta.url);
const DEFAULT_PREFIX = '/dsh-exchange-mail';
const MAX_BODY_BYTES = 4 * 1024 * 1024;
const MAX_ID_LENGTH = 4096;
const MAX_QUERY_LENGTH = 200;
const MAX_ADDRESSES = 50;

const STATIC_FILES = {
  'index.html': { file: 'index.html', type: 'text/html; charset=utf-8' },
  'mail.css': { file: 'mail.css', type: 'text/css; charset=utf-8' },
  'mail.js': { file: 'mail.js', type: 'text/javascript; charset=utf-8' },
  'i18n.js': { file: 'i18n.js', type: 'text/javascript; charset=utf-8' },
};

const PANEL_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src https: http: data: blob:",
  "connect-src 'self'",
  "font-src 'self'",
  "frame-ancestors 'self'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

const UNREAD_TTL = 45 * 1000;
const LIST_CACHE_TTL = 30 * 1000;
const LIST_CACHE_STALE_MS = 5 * 60 * 1000;
const LIST_CACHE_MAX = 80;
const MESSAGE_CACHE_TTL = 30 * 60 * 1000;
const MESSAGE_CACHE_MAX_BYTES = 32 * 1024 * 1024;
const MESSAGE_CACHE_MAX_ENTRY_BYTES = 8 * 1024 * 1024;
const MESSAGE_CACHE_MAX = 100;
const MESSAGE_CACHE_DISK_TTL = 30 * 24 * 60 * 60 * 1000;
const LIST_CACHE_MAX_DISK_BYTES = 4 * 1024 * 1024;
const unreadCache = new Map();
const unreadPending = new Map();

function invalidateUnread(accountId = '') {
  if (accountId) unreadCache.delete(accountId);
  else unreadCache.clear();
}

function sendJson(response, statusCode, payload, { method = 'GET' } = {}) {
  const body = JSON.stringify(payload);
  response.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
    'x-content-type-options': 'nosniff',
  });
  if (method === 'HEAD') response.end();
  else response.end(body);
}

function sendError(response, error, method) {
  const { status, error: body } = publicError(error);
  sendJson(response, status, { ok: false, error: body }, { method });
}

function ensureMethod(method, allowed) {
  if (!allowed.includes(method)) {
    throw new MailError('METHOD_NOT_ALLOWED', `${method} 不适用于该接口`, { status: 405 });
  }
}

function readBody(request, limit = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    request.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      if (!tooLarge) chunks.push(chunk);
    });
    request.on('end', () => {
      if (tooLarge) {
        reject(new MailError('PAYLOAD_TOO_LARGE', '请求体过大', { status: 413 }));
        return;
      }
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(raw);
        resolve(parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {});
      } catch {
        reject(new MailError('MAIL_INVALID', '请求体不是合法 JSON', { status: 400 }));
      }
    });
    request.on('error', reject);
  });
}

function clampInteger(value, fallback, minimum, maximum) {
  const number = Number.parseInt(String(value ?? ''), 10);
  if (!Number.isFinite(number)) return fallback;
  return Math.max(minimum, Math.min(maximum, number));
}

function text(value, maximum) {
  return String(value ?? '').trim().slice(0, maximum);
}

function requireId(value, label) {
  const id = text(value, MAX_ID_LENGTH);
  if (!id) throw new MailError('MAIL_INVALID', `缺少${label}`, { status: 400 });
  return id;
}

function addresses(value) {
  const list = Array.isArray(value) ? value : String(value ?? '').split(/[,，;；\s]+/);
  return list
    .map((item) => String(item).trim())
    .filter((item) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(item))
    .slice(0, MAX_ADDRESSES);
}

function safeAttachmentName(name) {
  return String(name || 'attachment').replace(/[\r\n"]/g, '_').slice(0, 180) || 'attachment';
}

function safeContentType(value) {
  const base = String(value || '').split(';')[0].trim();
  return /^[\w.+-]+\/[\w.+-]+$/.test(base) ? base : 'application/octet-stream';
}

async function requireAccount() {
  const account = await loadAccount();
  if (!account.configured) {
    throw new MailError('NOT_CONFIGURED', '尚未配置邮箱账号，请先完成设置', { status: 409 });
  }
  return account;
}

async function servePanel(response, route, method) {
  const name = route === '/panel' || route === '/panel/' ? 'index.html' : route.slice('/panel/'.length);
  const entry = STATIC_FILES[name];
  if (!entry) {
    sendJson(response, 404, { ok: false, error: { code: 'NOT_FOUND', message: '页面不存在' } }, { method });
    return;
  }
  try {
    const content = await readFile(new URL(entry.file, PANEL_DIR));
    const headers = {
      'content-type': entry.type,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'content-length': content.length,
      'referrer-policy': 'no-referrer',
    };
    if (entry.type.startsWith('text/html')) headers['content-security-policy'] = PANEL_CSP;
    response.writeHead(200, headers);
    if (method === 'HEAD') response.end();
    else response.end(content);
  } catch {
    sendJson(response, 500, { ok: false, error: { code: 'INTERNAL', message: '无法读取面板资源' } }, { method });
  }
}

function setupPayload(config) {
  const accounts = config.accounts.map((account) => publicAccount(account, config.activeId));
  const active = config.active
    ? publicAccount(config.active, config.activeId)
    : publicAccount({ configured: false, source: config.source }, '');
  return { account: active, accounts, activeId: config.activeId || '', providers: listProviders() };
}

/**
 * Build the prefix handler. `mail` is injectable so the API tests never need a
 * live IMAP server; production uses the shared IMAP/SMTP module.
 */
export function createApiHandler({ prefix = DEFAULT_PREFIX, mail = defaultMail } = {}) {
  const diskCache = createDiskCache();
  const listCache = new Map();
  const listRefreshing = new Set();
  let listCacheEpoch = 0;
  const messageCache = new Map();
  let messageCacheBytes = 0;
  let messageCacheEpoch = 0;
  const statusCounts = new Map();

  function cacheAccountId(account) {
    return account.id || account.email || '';
  }

  function rememberStatus(accountId, folder) {
    statusCounts.set(accountId, {
      unreadCount: Number(folder?.unreadCount || 0),
      totalCount: Number(folder?.totalCount || 0),
    });
  }

  function messageCacheKey(account, id) {
    return `${cacheAccountId(account)}\u0000${id}`;
  }

  function messageCacheGet(key) {
    const hit = messageCache.get(key);
    if (!hit) return null;
    if (Date.now() - hit.at > MESSAGE_CACHE_TTL) {
      messageCache.delete(key);
      messageCacheBytes -= hit.size;
      return null;
    }
    return hit;
  }

  function rememberMessageCache(key, account, id, value, at = Date.now()) {
    const bodyBytes = Buffer.byteLength(String(value.body ?? ''), 'utf8');
    if (bodyBytes > MESSAGE_CACHE_MAX_ENTRY_BYTES) return false;
    const size = bodyBytes + 4096;
    const existing = messageCache.get(key);
    if (existing) {
      messageCache.delete(key);
      messageCacheBytes -= existing.size;
    }
    while (messageCache.size && (messageCache.size >= MESSAGE_CACHE_MAX || messageCacheBytes + size > MESSAGE_CACHE_MAX_BYTES)) {
      const [oldKey, old] = messageCache.entries().next().value;
      messageCache.delete(oldKey);
      messageCacheBytes -= old.size;
    }
    messageCache.set(key, {
      accountId: cacheAccountId(account),
      id,
      at,
      size,
      value,
    });
    messageCacheBytes += size;
    return true;
  }

  async function storeMessageCache(key, account, id, value, at = Date.now()) {
    rememberMessageCache(key, account, id, value, at);
    await diskCache.set('messages', cacheAccountId(account), id, value, { at, maxBytes: MESSAGE_CACHE_MAX_ENTRY_BYTES });
  }

  async function invalidateMessageCache(accountId = '', id = '') {
    messageCacheEpoch += 1;
    if (accountId && id) {
      const key = `${accountId}\u0000${id}`;
      const hit = messageCache.get(key);
      if (hit) {
        messageCache.delete(key);
        messageCacheBytes -= hit.size;
      }
      await diskCache.remove('messages', accountId, id);
      return;
    }
    if (!accountId) {
      messageCache.clear();
      messageCacheBytes = 0;
      await diskCache.clearNamespace('messages');
      return;
    }
    for (const [key, entry] of messageCache) {
      if (entry.accountId === accountId) {
        messageCache.delete(key);
        messageCacheBytes -= entry.size;
      }
    }
    await diskCache.clearAccount('messages', accountId);
  }

  async function updateMessageCacheRead(accountId, id, isRead) {
    const key = `${accountId}\u0000${id}`;
    const hit = messageCache.get(key);
    if (!hit) return;
    hit.value.isRead = Boolean(isRead);
    await diskCache.set('messages', accountId, id, hit.value, { at: hit.at, maxBytes: MESSAGE_CACHE_MAX_ENTRY_BYTES });
  }

  async function getMessageWith(account, id, options) {
    const key = messageCacheKey(account, id);
    const accountId = cacheAccountId(account);
    if (!options.force) {
      const hit = messageCacheGet(key);
      if (hit) return hit.value;
      const disk = await diskCache.get('messages', accountId, id, { ttlMs: MESSAGE_CACHE_DISK_TTL });
      if (disk) {
        rememberMessageCache(key, account, id, disk.value, Date.now());
        return disk.value;
      }
    }
    const epoch = messageCacheEpoch;
    const value = await mail.getMessage(account, id, options);
    if (epoch === messageCacheEpoch) await storeMessageCache(key, account, id, value);
    return value;
  }

  function listCacheKey(account, options) {
    return JSON.stringify([
      cacheAccountId(account),
      options.folder || 'inbox',
      options.offset || 0,
      options.limit || 30,
      options.filter || 'all',
      options.query || '',
    ]);
  }

  function trimListCache() {
    while (listCache.size > LIST_CACHE_MAX) {
      listCache.delete(listCache.keys().next().value);
    }
  }

  function rememberListCache(key, account, options, value, at = Date.now(), meta = null) {
    listCache.delete(key);
    listCache.set(key, {
      accountId: cacheAccountId(account),
      filter: options.filter || 'all',
      at,
      value,
      meta,
    });
    trimListCache();
  }

  async function storeListCache(key, account, options, value, at = Date.now()) {
    const meta = statusCounts.get(cacheAccountId(account)) || null;
    rememberListCache(key, account, options, value, at, meta);
    await diskCache.set('lists', cacheAccountId(account), key, value, { at, maxBytes: LIST_CACHE_MAX_DISK_BYTES, meta });
  }

  async function invalidateListCache(accountId = '') {
    listCacheEpoch += 1;
    if (!accountId) {
      listCache.clear();
      await diskCache.clearNamespace('lists');
      return;
    }
    for (const [key, entry] of listCache) {
      if (entry.accountId === accountId) listCache.delete(key);
    }
    await diskCache.clearAccount('lists', accountId);
  }

  async function updateListCacheRead(accountId, id, isRead) {
    listCacheEpoch += 1;
    for (const [key, entry] of [...listCache]) {
      if (entry.accountId !== accountId) continue;
      if (entry.filter === 'unread') {
        listCache.delete(key);
        await diskCache.remove('lists', accountId, key);
        continue;
      }
      const item = entry.value?.items?.find((message) => message.id === id);
      if (!item) continue;
      item.isRead = Boolean(isRead);
      await diskCache.set('lists', accountId, key, entry.value, { at: entry.at, maxBytes: LIST_CACHE_MAX_DISK_BYTES, meta: entry.meta });
    }
  }

  function listCacheMatchesCounts(accountId, entry) {
    const current = statusCounts.get(accountId);
    if (!current) return true;
    if (!entry.meta) return false;
    if (Number(entry.meta.totalCount) !== current.totalCount) return false;
    return current.unreadCount <= Number(entry.meta.unreadCount);
  }

  function refreshListCache(account, options, key) {
    if (listRefreshing.has(key)) return;
    listRefreshing.add(key);
    const epoch = listCacheEpoch;
    void Promise.resolve()
      .then(() => mail.listMessages(account, options))
      .then(async (value) => {
        if (epoch === listCacheEpoch) await storeListCache(key, account, options, value);
      })
      .catch(() => {})
      .finally(() => listRefreshing.delete(key));
  }

  async function listMessagesWith(account, options) {
    const key = listCacheKey(account, options);
    const accountId = cacheAccountId(account);
    let cached = listCache.get(key);
    if (cached && !listCacheMatchesCounts(accountId, cached)) {
      listCache.delete(key);
      cached = null;
    }
    if (!cached) {
      const disk = await diskCache.get('lists', accountId, key, { ttlMs: LIST_CACHE_STALE_MS });
      if (disk) {
        rememberListCache(key, account, options, disk.value, disk.at, disk.meta);
        cached = listCache.get(key);
        if (cached && !listCacheMatchesCounts(accountId, cached)) {
          listCache.delete(key);
          cached = null;
        }
      }
    }
    if (!options.force && cached) {
      const age = Date.now() - cached.at;
      if (age <= LIST_CACHE_STALE_MS) {
        if (age > LIST_CACHE_TTL) refreshListCache(account, options, key);
        return cached.value;
      }
    }
    const epoch = listCacheEpoch;
    const value = await mail.listMessages(account, options);
    if (epoch === listCacheEpoch) await storeListCache(key, account, options, value);
    return value;
  }

  const readUnreadWith = async (options) => {
    const account = await loadAccount();
    const info = publicAccount(account, account.id);
    if (!account.configured) {
      return {
        account: info,
        connected: false,
        unreadCount: 0,
        reason: 'not-configured',
        syncedAt: new Date().toISOString(),
      };
    }
    const cached = unreadCache.get(account.id);
    if (!options.force && cached && Date.now() - cached.at < UNREAD_TTL) return cached.payload;
    if (unreadPending.has(account.id)) return unreadPending.get(account.id);
    const pending = (async () => {
      try {
        const folder = await mail.status(account);
        rememberStatus(account.id, folder);
        const payload = {
          account: info,
          connected: true,
          unreadCount: folder.unreadCount,
          totalCount: folder.totalCount,
          folderName: folder.displayName,
          syncedAt: new Date().toISOString(),
        };
        unreadCache.set(account.id, { at: Date.now(), payload });
        return payload;
      } finally {
        unreadPending.delete(account.id);
      }
    })();
    unreadPending.set(account.id, pending);
    return pending;
  };

  return async function handle(request, response) {
    const method = request.method || 'GET';
    const url = new URL(request.url || '/', 'http://localhost');
    const route = url.pathname.startsWith(prefix) ? url.pathname.slice(prefix.length) || '/' : '';

    try {
      if (!url.pathname.startsWith(prefix)) {
        throw new MailError('NOT_FOUND', '页面不存在', { status: 404 });
      }
      if (route === '/' || route === '') {
        response.writeHead(302, { location: `${prefix}/panel/`, 'cache-control': 'no-store' });
        response.end();
        return;
      }

      if (route === '/panel' || route === '/panel/' || route.startsWith('/panel/')) {
        ensureMethod(method, ['GET', 'HEAD']);
        await servePanel(response, route, method);
        return;
      }

      // ---- accounts ------------------------------------------------------
      if (route === '/api/setup') {
        ensureMethod(method, ['GET', 'HEAD']);
        sendJson(response, 200, setupPayload(await loadConfig()), { method });
        return;
      }

      if (route === '/api/setup/test' && method === 'POST') {
        const payload = await readBody(request);
        const existing = text(payload.id) ? await loadAccount(text(payload.id)) : null;
        const candidate = normalizeAccount(
          { ...payload, password: String(payload.password ?? '') || existing?.password || '' },
          { passwordFallback: existing?.password || '' },
        );
        const problems = validateAccount(candidate);
        if (problems.length) {
          throw new MailError('INVALID_CONFIG', problems.join('；'), { status: 400 });
        }
        const result = await mail.verifyAccount(candidate);
        sendJson(response, 200, { ok: true, folder: result.folder, smtp: result.smtp }, { method });
        return;
      }

      if (route === '/api/setup/save' && method === 'POST') {
        const payload = await readBody(request);
        const config = await saveAccount(payload);
        mail.clearMessageCache?.();
        await mail.closeConnections?.();
        invalidateUnread();
        await invalidateListCache();
        await invalidateMessageCache();
        sendJson(response, 200, { ok: true, ...setupPayload(config) }, { method });
        return;
      }

      if (route === '/api/setup/reset' && method === 'POST') {
        const payload = await readBody(request);
        const config = await deleteAccount(text(payload.id));
        mail.clearMessageCache?.();
        await mail.closeConnections?.();
        invalidateUnread();
        await invalidateListCache();
        await invalidateMessageCache();
        sendJson(response, 200, { ok: true, ...setupPayload(config) }, { method });
        return;
      }

      if (route === '/api/accounts/select' && method === 'POST') {
        const payload = await readBody(request);
        const config = await selectAccount(requireId(payload.id, '账号 ID'));
        sendJson(response, 200, { ok: true, ...setupPayload(config) }, { method });
        return;
      }

      if (route === '/api/unread') {
        ensureMethod(method, ['GET', 'HEAD']);
        const payload = await readUnreadWith({ force: url.searchParams.get('refresh') === '1' });
        sendJson(response, 200, payload, { method });
        return;
      }

      if (route === '/api/status') {
        ensureMethod(method, ['GET', 'HEAD']);
        const account = await loadAccount();
        const info = publicAccount(account, account.id);
        if (!account.configured) {
          sendJson(
            response,
            200,
            { account: info, connected: false, unreadCount: 0, reason: 'not-configured' },
            { method },
          );
          return;
        }
        const folder = await mail.status(account);
        rememberStatus(account.id, folder);
        const payload = {
          account: info,
          connected: true,
          unreadCount: folder.unreadCount,
          totalCount: folder.totalCount,
          folderName: folder.displayName,
          syncedAt: new Date().toISOString(),
        };
        unreadCache.set(account.id, { at: Date.now(), payload });
        sendJson(response, 200, payload, { method });
        return;
      }

      // ---- mail ----------------------------------------------------------
      if (route === '/api/messages') {
        ensureMethod(method, ['GET', 'HEAD']);
        const account = await requireAccount();
        const folder = url.searchParams.get('folder') || 'inbox';
        const filter = url.searchParams.get('filter') || 'all';
        const result = await listMessagesWith(account, {
          folder: ['inbox', 'sentitems', 'drafts', 'deleteditems'].includes(folder) ? folder : 'inbox',
          offset: clampInteger(url.searchParams.get('offset'), 0, 0, 100000),
          limit: clampInteger(url.searchParams.get('limit'), 30, 1, 100),
          query: text(url.searchParams.get('q'), MAX_QUERY_LENGTH),
          filter: ['all', 'unread', 'attach'].includes(filter) ? filter : 'all',
          force: url.searchParams.get('refresh') === '1',
        });
        sendJson(response, 200, result, { method });
        return;
      }

      if (route === '/api/message') {
        ensureMethod(method, ['GET', 'HEAD']);
        const id = requireId(url.searchParams.get('id'), '邮件 ID');
        const account = await requireAccount();
        const message = await getMessageWith(account, id, {
          inlineImages: 'url',
          attachmentUrl: (file) =>
            `${prefix}/api/attachment?item=${encodeURIComponent(id)}&attachment=${encodeURIComponent(file.id)}`,
          force: url.searchParams.get('refresh') === '1',
        });
        sendJson(response, 200, message, { method });
        return;
      }

      if (route === '/api/read' && method === 'POST') {
        const payload = await readBody(request);
        const id = requireId(payload.id, '邮件 ID');
        const account = await requireAccount();
        await mail.markRead(account, id, payload.read !== false);
        await updateListCacheRead(account.id, id, payload.read !== false);
        await updateMessageCacheRead(account.id, id, payload.read !== false);
        invalidateUnread(account.id);
        sendJson(response, 200, { ok: true }, { method });
        return;
      }

      if (route === '/api/delete' && method === 'POST') {
        const payload = await readBody(request);
        const id = requireId(payload.id, '邮件 ID');
        const account = await requireAccount();
        await mail.deleteMessage(account, id, { hard: Boolean(payload.hard) });
        await invalidateMessageCache(account.id, id);
        await invalidateListCache(account.id);
        invalidateUnread(account.id);
        sendJson(response, 200, { ok: true }, { method });
        return;
      }

      if (route === '/api/send' && method === 'POST') {
        const payload = await readBody(request);
        const to = addresses(payload.to);
        if (!to.length) throw new MailError('MAIL_INVALID', '缺少收件人', { status: 400 });
        const subject = text(payload.subject, 500);
        const html = String(payload.html ?? '').slice(0, 2 * 1024 * 1024);
        const plain = String(payload.text ?? '').slice(0, 2 * 1024 * 1024);
        const account = await requireAccount();
        const result = await mail.sendMessage(account, { to, cc: addresses(payload.cc), subject, text: plain, html });
        await invalidateListCache(account.id);
        sendJson(response, 200, { ok: true, ...result }, { method });
        return;
      }

      if (route === '/api/attachment') {
        ensureMethod(method, ['GET', 'HEAD']);
        const itemId = requireId(url.searchParams.get('item'), '邮件 ID');
        const attachmentId = requireId(url.searchParams.get('attachment'), '附件 ID');
        const account = await requireAccount();
        const file = await mail.getAttachment(account, itemId, attachmentId);
        const encodedName = encodeURIComponent(safeAttachmentName(file.name));
        response.writeHead(200, {
          'content-type': safeContentType(file.contentType),
          'content-length': file.content.length,
          'content-disposition': `attachment; filename*=UTF-8''${encodedName}`,
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
        });
        if (method === 'HEAD') response.end();
        else response.end(file.content);
        return;
      }

      if (route.startsWith('/api/')) {
        throw new MailError('NOT_FOUND', '接口不存在', { status: 404 });
      }

      throw new MailError('NOT_FOUND', '页面不存在', { status: 404 });
    } catch (error) {
      sendError(response, error, method);
    }
  };
}

export { DEFAULT_PREFIX, MAX_BODY_BYTES, UNREAD_TTL, invalidateUnread };
