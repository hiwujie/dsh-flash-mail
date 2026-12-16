// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin

/**
 * HTTP layer for the Exchange mailbox: panel assets on the same prefix as the
 * JSON API. The Host adapter in `index.js` adds the login check; this module
 * only knows about requests and responses.
 */
import { readFile } from 'node:fs/promises';
import { clearAccount, loadAccount, normalizeAccount, publicAccount, saveAccount, validateAccount } from './config.js';
import { MailError, publicError } from './errors.js';
import { ExchangeClient, FOLDER_IDS } from './ews.js';

const PANEL_DIR = new URL('../public/', import.meta.url);
const DEFAULT_PREFIX = '/dsh-exchange-mail';
const MAX_BODY_BYTES = 2 * 1024 * 1024;
const MAX_ID_LENGTH = 4096;
const MAX_QUERY_LENGTH = 200;
const MAX_ADDRESSES = 50;

const STATIC_FILES = {
  'index.html': { file: 'index.html', type: 'text/html; charset=utf-8' },
  'mail.css': { file: 'mail.css', type: 'text/css; charset=utf-8' },
  'mail.js': { file: 'mail.js', type: 'text/javascript; charset=utf-8' },
  'i18n.js': { file: 'i18n.js', type: 'text/javascript; charset=utf-8' },
};

// A short-lived memory cache avoids a fresh NTLM handshake for every inline
// image that is rendered again. The key includes the account, so switching
// accounts cannot serve bytes from the previous mailbox.
const ATTACHMENT_CACHE = new Map();
const ATTACHMENT_CACHE_MAX_BYTES = 32 * 1024 * 1024;
const ATTACHMENT_CACHE_TTL = 10 * 60 * 1000;
let attachmentCacheBytes = 0;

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

function cacheGet(key) {
  const hit = ATTACHMENT_CACHE.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > ATTACHMENT_CACHE_TTL) {
    ATTACHMENT_CACHE.delete(key);
    attachmentCacheBytes -= hit.content.length;
    return null;
  }
  return hit;
}

function cacheSet(key, file) {
  if (file.content.length > 8 * 1024 * 1024) return;
  while (attachmentCacheBytes + file.content.length > ATTACHMENT_CACHE_MAX_BYTES && ATTACHMENT_CACHE.size) {
    const [oldestKey, oldest] = ATTACHMENT_CACHE.entries().next().value;
    ATTACHMENT_CACHE.delete(oldestKey);
    attachmentCacheBytes -= oldest.content.length;
  }
  ATTACHMENT_CACHE.set(key, { ...file, at: Date.now() });
  attachmentCacheBytes += file.content.length;
}

function clearAttachmentCache() {
  ATTACHMENT_CACHE.clear();
  attachmentCacheBytes = 0;
}

// Sidebar badge cache: the Host client polls every 60 seconds and the panel
// can post an immediate count. A 45-second TTL keeps multiple open pages from
// hammering EWS, and concurrent callers share one in-flight verification.
const UNREAD_TTL = 45 * 1000;
let unreadCache = null;
let unreadPending = null;

function invalidateUnread() {
  unreadCache = null;
}

async function readUnread({ force = false } = {}) {
  const account = await loadAccount();
  const info = publicAccount(account);
  if (!account.configured) {
    return {
      account: info,
      connected: false,
      unreadCount: 0,
      reason: 'not-configured',
      syncedAt: new Date().toISOString(),
    };
  }
  if (!force && unreadCache !== null && Date.now() - unreadCache.at < UNREAD_TTL) {
    return unreadCache.payload;
  }
  if (unreadPending !== null) return unreadPending;
  unreadPending = (async () => {
    try {
      const folder = await buildClient(account).verify();
      const payload = {
        account: info,
        connected: true,
        unreadCount: folder.unreadCount,
        totalCount: folder.totalCount,
        folderName: folder.displayName,
        syncedAt: new Date().toISOString(),
      };
      unreadCache = { at: Date.now(), payload };
      return payload;
    } finally {
      unreadPending = null;
    }
  })();
  return unreadPending;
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
        reject(new MailError('EWS_INVALID', '请求体不是合法 JSON', { status: 400 }));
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
  if (!id) throw new MailError('EWS_INVALID', `缺少${label}`, { status: 400 });
  return id;
}

function addresses(value) {
  const list = Array.isArray(value) ? value : String(value ?? '').split(/[,，;；\s]+/);
  return list
    .map((item) => String(item).trim())
    .filter((item) => item.includes('@'))
    .slice(0, MAX_ADDRESSES);
}

function buildClient(account) {
  return new ExchangeClient({
    endpoint: account.endpoint,
    username: account.username,
    password: account.password,
    domain: account.domain,
    insecureTls: account.insecureTls,
  });
}

async function requireClient() {
  const account = await loadAccount();
  if (!account.configured) {
    throw new MailError('NOT_CONFIGURED', '尚未配置 Exchange 账号，请先在插件里完成设置', { status: 409 });
  }
  return { account, client: buildClient(account) };
}

function accountCacheKey(account, itemId, attachmentId) {
  return `${account.endpoint}|${account.domain}|${account.username}|${itemId}::${attachmentId}`;
}

function safeAttachmentName(name) {
  return String(name || 'attachment').replace(/[\r\n"]/g, '_').slice(0, 180) || 'attachment';
}

function safeContentType(value) {
  const base = String(value || '').split(';')[0].trim();
  return /^[\w.+-]+\/[\w.+-]+$/.test(base) ? base : 'application/octet-stream';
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

/**
 * Build the prefix handler. `prefix` is the public mount point, so the panel can
 * derive its own API base without hard-coding the host origin.
 */
export function createApiHandler({ prefix = DEFAULT_PREFIX } = {}) {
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

      // ---- setup ---------------------------------------------------------
      if (route === '/api/setup') {
        ensureMethod(method, ['GET', 'HEAD']);
        const account = await loadAccount();
        sendJson(response, 200, { account: publicAccount(account) }, { method });
        return;
      }

      if (route === '/api/setup/test' && method === 'POST') {
        const payload = await readBody(request);
        const probe = normalizeAccount(payload);
        if (!probe.password) {
          const existing = await loadAccount();
          probe.password = existing.password;
        }
        const problems = validateAccount(probe);
        if (problems.length) {
          throw new MailError('EWS_INVALID', problems.join('；'), { status: 400 });
        }
        const folder = await buildClient(probe).verify();
        sendJson(response, 200, { ok: true, folder }, { method });
        return;
      }

      if (route === '/api/setup/save' && method === 'POST') {
        const payload = await readBody(request);
        let password = String(payload.password || '');
        if (!password) {
          const existing = await loadAccount();
          password = existing.password;
        }
        const account = await saveAccount({ ...payload, password });
        clearAttachmentCache();
        invalidateUnread();
        sendJson(response, 200, { ok: true, account: publicAccount(account) }, { method });
        return;
      }

      if (route === '/api/setup/reset' && method === 'POST') {
        await clearAccount();
        clearAttachmentCache();
        invalidateUnread();
        sendJson(response, 200, { ok: true }, { method });
        return;
      }

      if (route === '/api/unread') {
        ensureMethod(method, ['GET', 'HEAD']);
        const payload = await readUnread({ force: url.searchParams.get('refresh') === '1' });
        sendJson(response, 200, payload, { method });
        return;
      }

      if (route === '/api/status') {
        ensureMethod(method, ['GET', 'HEAD']);
        const account = await loadAccount();
        const info = publicAccount(account);
        if (!account.configured) {
          sendJson(
            response,
            200,
            { account: info, connected: false, unreadCount: 0, reason: 'not-configured' },
            { method },
          );
          return;
        }
        const folder = await buildClient(account).verify();
        sendJson(
          response,
          200,
          {
            account: info,
            connected: true,
            unreadCount: folder.unreadCount,
            totalCount: folder.totalCount,
            folderName: folder.displayName,
            syncedAt: new Date().toISOString(),
          },
          { method },
        );
        return;
      }

      // ---- mail ----------------------------------------------------------
      if (route === '/api/messages') {
        ensureMethod(method, ['GET', 'HEAD']);
        const folder = url.searchParams.get('folder') || 'inbox';
        const filter = url.searchParams.get('filter') || 'all';
        const result = await (await requireClient()).client.listMessages({
          folder: Object.hasOwn(FOLDER_IDS, folder) ? folder : 'inbox',
          offset: clampInteger(url.searchParams.get('offset'), 0, 0, 100000),
          limit: clampInteger(url.searchParams.get('limit'), 30, 1, 100),
          query: text(url.searchParams.get('q'), MAX_QUERY_LENGTH),
          filter: ['all', 'unread', 'attach'].includes(filter) ? filter : 'all',
        });
        sendJson(response, 200, result, { method });
        return;
      }

      if (route === '/api/message') {
        ensureMethod(method, ['GET', 'HEAD']);
        const id = requireId(url.searchParams.get('id'), '邮件 ID');
        const { client } = await requireClient();
        const message = await client.getMessage(id, {
          inlineImages: 'url',
          attachmentUrl: (file) =>
            `${prefix}/api/attachment?item=${encodeURIComponent(id)}&attachment=${encodeURIComponent(file.id)}`,
        });
        sendJson(response, 200, message, { method });
        return;
      }

      if (route === '/api/read' && method === 'POST') {
        const payload = await readBody(request);
        const id = requireId(payload.id, '邮件 ID');
        const { client } = await requireClient();
        await client.markRead(id, payload.read !== false);
        invalidateUnread();
        sendJson(response, 200, { ok: true }, { method });
        return;
      }

      if (route === '/api/delete' && method === 'POST') {
        const payload = await readBody(request);
        const id = requireId(payload.id, '邮件 ID');
        const { client } = await requireClient();
        await client.deleteMessage(id, { hard: Boolean(payload.hard) });
        invalidateUnread();
        sendJson(response, 200, { ok: true }, { method });
        return;
      }

      if (route === '/api/send' && method === 'POST') {
        const payload = await readBody(request);
        const to = addresses(payload.to);
        if (!to.length) throw new MailError('EWS_INVALID', '缺少收件人', { status: 400 });
        const subject = text(payload.subject, 500);
        const html = String(payload.html ?? '').slice(0, 2 * 1024 * 1024);
        const plain = String(payload.text ?? '').slice(0, 2 * 1024 * 1024);
        const { client } = await requireClient();
        await client.sendMessage({ to, cc: addresses(payload.cc), subject, text: plain, html });
        sendJson(response, 200, { ok: true }, { method });
        return;
      }

      if (route === '/api/attachment') {
        ensureMethod(method, ['GET', 'HEAD']);
        const itemId = requireId(url.searchParams.get('item'), '邮件 ID');
        const attachmentId = requireId(url.searchParams.get('attachment'), '附件 ID');
        const { account, client } = await requireClient();
        const cacheKey = accountCacheKey(account, itemId, attachmentId);
        let file = cacheGet(cacheKey);
        if (!file) {
          file = await client.getAttachment(itemId, attachmentId);
          cacheSet(cacheKey, file);
        }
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

export { DEFAULT_PREFIX, MAX_BODY_BYTES, UNREAD_TTL, clearAttachmentCache, invalidateUnread, readUnread };
