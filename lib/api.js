// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin
// Modified 2026-12-21: mailbox operations delegated to lib/service.js; static asset list extended for the React panel.
// Modified 2026-12-21: local draft routes, draft attachment uploads and Bcc on send.
// Modified 2026-12-22: scheduled-send routes; accepts a shared service instance.
// Modified 2026-12-22: structured search query params and the agent-context route.
// Modified 2026-12-22: GET /api/send-audit route.
// Modified 2026-12-22: folder management routes and custom folder paths on GET /api/messages.
// Modified 2026-12-22: P6a calendar event routes (events/get/save/delete/import/export).
// Modified 2026-12-22: /api/settings forwards unreadPollMinutes.
// Modified 2026-12-22: /api/star route and filter=starred / folder=starred pass-through.
// Modified 2026-12-22: POST /api/receive manual receive for current/all accounts.
// Modified 2026-12-28: GET /api/attachment/preview converts Office attachments to PDF via officeKit.

/**
 * HTTP layer for the mailbox: panel assets and JSON API on one prefix. The Host
 * adapter adds the session check; this module only knows requests/responses.
 * Mailbox business logic lives in lib/service.js so the CLI and agent tools can
 * share it.
 */
import { readFile } from 'node:fs/promises';
import { createAgentContext } from './agent-context.js';
import { DRAFT_LIMITS } from './drafts.js';
import { MailError, publicError } from './errors.js';
import { DEFAULT_SEND_AUDIT_LIMIT, MAX_SEND_AUDIT_ENTRIES } from './send-audit.js';
import { createMailService, DEFAULT_PREFIX, UNREAD_TTL, invalidateUnread } from './service.js';

const PANEL_DIR = new URL('../public/', import.meta.url);
const MAX_BODY_BYTES = 4 * 1024 * 1024;
const MAX_UPLOAD_BYTES = DRAFT_LIMITS.attachmentBytes;
// Enough headroom for a draft carrying both a 2 MiB text and a 2 MiB HTML body.
const MAX_DRAFT_SAVE_BYTES = 8 * 1024 * 1024;
const MAX_QUERY_LENGTH = 200;
const MAX_FOLDER_PATH_LENGTH = 500;
const MAX_CALENDAR_IMPORT_BYTES = 6 * 1024 * 1024;
const MAX_ADDRESSES = 50;

const STATIC_FILES = {
  'index.html': { file: 'index.html', type: 'text/html; charset=utf-8' },
  'mail.css': { file: 'mail.css', type: 'text/css; charset=utf-8' },
  'mail.js': { file: 'mail.js', type: 'text/javascript; charset=utf-8' },
  'i18n.js': { file: 'i18n.js', type: 'text/javascript; charset=utf-8' },
  'mail-react.css': { file: 'mail-react.css', type: 'text/css; charset=utf-8' },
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

function readRawBody(request, limit = MAX_BODY_BYTES) {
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
      resolve(Buffer.concat(chunks));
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
 * Build the prefix handler. `mail` is injectable so the API tests never need a
 * live IMAP server; production uses the shared IMAP/SMTP module.
 */
export function createApiHandler({
  prefix = DEFAULT_PREFIX,
  mail,
  service: providedService,
  agentContext: providedAgentContext,
  context,
} = {}) {
  const service = providedService || createMailService({ prefix, mail });
  const agentContext = providedAgentContext || context || createAgentContext();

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
        sendJson(response, 200, await service.getSetup(), { method });
        return;
      }

      if (route === '/api/setup/test' && method === 'POST') {
        const payload = await readBody(request);
        const result = await service.testAccount(payload);
        sendJson(response, 200, { ok: true, folder: result.folder, smtp: result.smtp }, { method });
        return;
      }

      if (route === '/api/setup/save' && method === 'POST') {
        const payload = await readBody(request);
        const setup = await service.saveAccount(payload);
        sendJson(response, 200, { ok: true, ...setup }, { method });
        return;
      }

      if (route === '/api/setup/reset' && method === 'POST') {
        const payload = await readBody(request);
        const setup = await service.deleteAccount(text(payload.id));
        sendJson(response, 200, { ok: true, ...setup }, { method });
        return;
      }

      if (route === '/api/accounts/select' && method === 'POST') {
        const payload = await readBody(request);
        const setup = await service.selectAccount(payload.id);
        sendJson(response, 200, { ok: true, ...setup }, { method });
        return;
      }

      if (route === '/api/unread') {
        ensureMethod(method, ['GET', 'HEAD']);
        const cacheOnly = url.searchParams.get('cacheOnly') === '1';
        const payload = await service.unread({
          force: url.searchParams.get('refresh') === '1',
          cacheOnly,
        });
        if (cacheOnly) {
          sendJson(response, 200, payload ? { ok: true, cached: true, ...payload } : { ok: true, cached: false }, { method });
          return;
        }
        sendJson(response, 200, payload, { method });
        return;
      }

      if (route === '/api/status') {
        ensureMethod(method, ['GET', 'HEAD']);
        const payload = await service.status();
        sendJson(response, 200, payload, { method });
        return;
      }

      if (route === '/api/receive') {
        ensureMethod(method, ['POST']);
        const payload = await readBody(request);
        const scope = payload.scope === undefined ? 'current' : payload.scope;
        const result = await service.receive({ scope });
        sendJson(
          response,
          200,
          { ok: true, scope: result.scope, results: result.results, checkedAt: result.checkedAt },
          { method },
        );
        return;
      }

      // ---- contacts and mailbox preferences ------------------------------
      if (route === '/api/folders') {
        ensureMethod(method, ['GET', 'HEAD']);
        const account = text(url.searchParams.get('account'), 400);
        const result = await service.listFolders(account ? { account } : {});
        const folders = Array.isArray(result) ? result : Array.isArray(result?.folders) ? result.folders : [];
        sendJson(
          response,
          200,
          { ok: true, folders, delimiter: String(result?.delimiter ?? '') },
          { method },
        );
        return;
      }

      if (route === '/api/folders/create') {
        ensureMethod(method, ['POST']);
        const payload = await readBody(request);
        const folder = await service.createFolder({
          account: typeof payload.account === 'string' ? payload.account : '',
          name: payload.name,
          parent: typeof payload.parent === 'string' ? payload.parent : '',
        });
        sendJson(response, 200, { ok: true, folder }, { method });
        return;
      }

      if (route === '/api/folders/rename') {
        ensureMethod(method, ['POST']);
        const payload = await readBody(request);
        const folder = await service.renameFolder({
          account: typeof payload.account === 'string' ? payload.account : '',
          path: payload.path,
          newName: payload.newName,
        });
        sendJson(response, 200, { ok: true, folder }, { method });
        return;
      }

      if (route === '/api/folders/delete') {
        ensureMethod(method, ['POST']);
        const payload = await readBody(request);
        const result = await service.deleteFolder({
          account: typeof payload.account === 'string' ? payload.account : '',
          path: payload.path,
        });
        sendJson(response, 200, { ok: true, removed: Boolean(result?.removed) }, { method });
        return;
      }

      if (route === '/api/folders/empty') {
        ensureMethod(method, ['POST']);
        const payload = await readBody(request);
        const result = await service.emptyFolder({
          account: typeof payload.account === 'string' ? payload.account : '',
          path: payload.path,
        });
        sendJson(response, 200, { ok: true, emptied: Number(result?.emptied) || 0 }, { method });
        return;
      }

      if (route === '/api/agent-context') {
        ensureMethod(method, ['POST']);
        const payload = await readBody(request);
        const result = agentContext.update(payload);
        sendJson(response, 200, { ok: true, active: result.active }, { method });
        return;
      }

      if (route === '/api/contacts') {
        ensureMethod(method, ['GET', 'HEAD']);
        const result = await service.listContacts({
          query: text(url.searchParams.get('q'), MAX_QUERY_LENGTH),
          limit: clampInteger(url.searchParams.get('limit'), 5000, 1, 5000),
          offset: clampInteger(url.searchParams.get('offset'), 0, 0, 5000),
        });
        sendJson(response, 200, { ok: true, ...result }, { method });
        return;
      }

      if (route === '/api/contacts/save' && method === 'POST') {
        const payload = await readBody(request);
        const contactInput = {
          id: typeof payload.id === 'string' ? payload.id : '',
          email: typeof payload.email === 'string' ? payload.email : '',
          name: typeof payload.name === 'string' ? payload.name : '',
        };
        for (const field of ['group', 'company', 'title', 'phone']) {
          if (typeof payload[field] === 'string') contactInput[field] = payload[field];
        }
        const contact = await service.saveContact(contactInput);
        sendJson(response, 200, { ok: true, contact }, { method });
        return;
      }

      if (route === '/api/contacts/remove' && method === 'POST') {
        const payload = await readBody(request);
        const removed = await service.removeContact(typeof payload.id === 'string' ? payload.id : '');
        sendJson(response, 200, { ok: true, removed }, { method });
        return;
      }

      if (route === '/api/settings') {
        if (method === 'POST') {
          const payload = await readBody(request);
          const patch = {};
          if ('autoCollectContacts' in payload) patch.autoCollectContacts = payload.autoCollectContacts;
          if ('unreadPollMinutes' in payload) patch.unreadPollMinutes = payload.unreadPollMinutes;
          const settings = await service.updateSettings(patch);
          sendJson(response, 200, { ok: true, ...settings }, { method });
          return;
        }
        ensureMethod(method, ['GET', 'HEAD']);
        const settings = await service.getSettings();
        sendJson(response, 200, { ok: true, ...settings }, { method });
        return;
      }

      if (route === '/api/workspace') {
        ensureMethod(method, ['GET', 'HEAD']);
        const result = await service.mailboxWorkspace({ account: text(url.searchParams.get('account'), 400) });
        sendJson(response, 200, { ok: true, ...result }, { method });
        return;
      }

      if (route === '/api/signatures') {
        ensureMethod(method, ['GET', 'HEAD']);
        const result = await service.getSignatures({ account: text(url.searchParams.get('account'), 400) });
        sendJson(response, 200, { ok: true, ...result }, { method });
        return;
      }

      if (route === '/api/signatures/save') {
        ensureMethod(method, ['POST']);
        const payload = await readBody(request);
        const result = await service.saveSignatures({
          account: text(payload.account, 400),
          signatures: payload.signatures,
          defaults: payload.defaults,
        });
        sendJson(response, 200, { ok: true, ...result }, { method });
        return;
      }

      if (route === '/api/signature') {
        if (method === 'POST') {
          const payload = await readBody(request);
          const signature = await service.saveSignature({ text: payload.text ?? '', account: payload.account || '' });
          sendJson(response, 200, { ok: true, signature }, { method });
          return;
        }
        ensureMethod(method, ['GET', 'HEAD']);
        const signature = await service.getSignature({ account: text(url.searchParams.get('account'), 400) });
        sendJson(response, 200, { ok: true, signature: signature || '' }, { method });
        return;
      }

      // ---- mail ----------------------------------------------------------
      if (route === '/api/drafts') {
        ensureMethod(method, ['GET', 'HEAD']);
        const account = text(url.searchParams.get('account'), 400);
        const drafts = await service.listDrafts(account ? { account } : {});
        sendJson(response, 200, { ok: true, drafts }, { method });
        return;
      }

      if (route === '/api/draft') {
        ensureMethod(method, ['GET', 'HEAD']);
        const draft = await service.getDraft(url.searchParams.get('id'));
        sendJson(response, 200, { ok: true, draft }, { method });
        return;
      }

      if (route === '/api/drafts/save') {
        ensureMethod(method, ['POST']);
        const payload = await readBody(request, MAX_DRAFT_SAVE_BYTES);
        const draft = await service.saveDraft(payload);
        sendJson(response, 200, { ok: true, draft }, { method });
        return;
      }

      if (route === '/api/drafts/delete') {
        ensureMethod(method, ['POST']);
        const payload = await readBody(request);
        const removed = await service.deleteDraft(payload.id);
        sendJson(response, 200, { ok: true, removed }, { method });
        return;
      }

      if (route === '/api/drafts/attachment/remove') {
        ensureMethod(method, ['POST']);
        const payload = await readBody(request);
        const draft = await service.removeDraftAttachment({ id: payload.id, attachmentId: payload.attachmentId });
        sendJson(response, 200, { ok: true, draft }, { method });
        return;
      }

      if (route === '/api/drafts/upload') {
        ensureMethod(method, ['POST']);
        const content = await readRawBody(request, MAX_UPLOAD_BYTES);
        const result = await service.addDraftAttachment({
          id: url.searchParams.get('id') || '',
          name: url.searchParams.get('name') || '',
          contentType: request.headers?.['content-type'] || 'application/octet-stream',
          content,
        });
        sendJson(response, 200, { ok: true, draft: result.draft, attachment: result.attachment }, { method });
        return;
      }

      if (route === '/api/drafts/send') {
        ensureMethod(method, ['POST']);
        const payload = await readBody(request);
        const result = await service.sendDraft(payload.id);
        sendJson(response, 200, { ok: true, ...result }, { method });
        return;
      }

      // ---- scheduled sends ------------------------------------------------
      if (route === '/api/scheduled') {
        ensureMethod(method, ['GET', 'HEAD']);
        const entries = await service.listScheduled();
        sendJson(response, 200, { ok: true, entries }, { method });
        return;
      }

      if (route === '/api/scheduled/schedule') {
        ensureMethod(method, ['POST']);
        const payload = await readBody(request);
        const entry = await service.scheduleDraft({ draftId: payload.draftId, sendAt: payload.sendAt });
        sendJson(response, 200, { ok: true, entry }, { method });
        return;
      }

      if (route === '/api/scheduled/cancel') {
        ensureMethod(method, ['POST']);
        const payload = await readBody(request);
        const draft = await service.cancelScheduled({ id: payload.id });
        sendJson(response, 200, { ok: true, draft }, { method });
        return;
      }

      if (route === '/api/scheduled/reschedule') {
        ensureMethod(method, ['POST']);
        const payload = await readBody(request);
        const entry = await service.rescheduleScheduled({ id: payload.id, sendAt: payload.sendAt });
        sendJson(response, 200, { ok: true, entry }, { method });
        return;
      }

      // ---- send audit -----------------------------------------------------
      if (route === '/api/send-audit') {
        ensureMethod(method, ['GET', 'HEAD']);
        const entries = await service.listSendAudit({
          limit: clampInteger(url.searchParams.get('limit'), DEFAULT_SEND_AUDIT_LIMIT, 1, MAX_SEND_AUDIT_ENTRIES),
        });
        sendJson(response, 200, { ok: true, entries }, { method });
        return;
      }

      if (route === '/api/approval-audit') {
        ensureMethod(method, ['GET', 'HEAD']);
        const entries = await service.listApprovalAudit({
          limit: clampInteger(url.searchParams.get('limit'), 100, 1, 500),
        });
        sendJson(response, 200, { ok: true, entries }, { method });
        return;
      }

      // ---- calendar -------------------------------------------------------
      if (route === '/api/calendar/events') {
        ensureMethod(method, ['GET', 'HEAD']);
        const result = await service.listCalendarEvents({
          start: url.searchParams.get('start') ?? '',
          end: url.searchParams.get('end') ?? '',
          query: text(url.searchParams.get('q'), MAX_QUERY_LENGTH),
          limit: clampInteger(url.searchParams.get('limit'), 50, 1, 200),
        });
        sendJson(
          response,
          200,
          { ok: true, events: result.events, total: result.total, truncated: result.truncated },
          { method },
        );
        return;
      }

      if (route === '/api/calendar/event') {
        ensureMethod(method, ['GET', 'HEAD']);
        const event = await service.getCalendarEvent(url.searchParams.get('id'));
        sendJson(response, 200, { ok: true, event }, { method });
        return;
      }

      if (route === '/api/calendar/save') {
        ensureMethod(method, ['POST']);
        const payload = await readBody(request);
        const input = {};
        for (const key of ['id', 'title', 'start', 'end', 'location', 'description', 'allDay', 'rrule', 'attendees', 'organizer']) {
          if (key in payload) input[key] = payload[key];
        }
        const event = await service.saveCalendarEvent(input);
        sendJson(response, 200, { ok: true, event }, { method });
        return;
      }

      if (route === '/api/calendar/delete') {
        ensureMethod(method, ['POST']);
        const payload = await readBody(request);
        const removed = await service.deleteCalendarEvent(payload.id);
        sendJson(response, 200, { ok: true, removed: Boolean(removed) }, { method });
        return;
      }

      if (route === '/api/calendar/import') {
        ensureMethod(method, ['POST']);
        const payload = await readBody(request, MAX_CALENDAR_IMPORT_BYTES);
        const result = await service.importCalendarIcs({ ics: payload.ics });
        sendJson(
          response,
          200,
          { ok: true, imported: result.imported, updated: result.updated, skipped: result.skipped },
          { method },
        );
        return;
      }

      if (route === '/api/calendar/export') {
        ensureMethod(method, ['GET', 'HEAD']);
        const ics = await service.exportCalendarIcs();
        sendJson(response, 200, { ok: true, ics, filename: 'dsh-flash-mail-calendar.ics' }, { method });
        return;
      }

      if (route === '/api/messages') {
        ensureMethod(method, ['GET', 'HEAD']);
        const rawFolder = url.searchParams.get('folder') || 'inbox';
        if (/[\u0000-\u001f\u007f]/.test(rawFolder)) {
          throw new MailError('MAIL_INVALID', '文件夹参数无效', { status: 400 });
        }
        const folder = rawFolder.slice(0, MAX_FOLDER_PATH_LENGTH);
        const filter = url.searchParams.get('filter') || 'all';
        const result = await service.listMessages({
          folder,
          offset: clampInteger(url.searchParams.get('offset'), 0, 0, 100000),
          limit: clampInteger(url.searchParams.get('limit'), 30, 1, 100),
          query: text(url.searchParams.get('q'), MAX_QUERY_LENGTH),
          filter: ['all', 'unread', 'attach', 'starred'].includes(filter) ? filter : 'all',
          from: url.searchParams.get('from') || '',
          to: url.searchParams.get('to') || '',
          subject: url.searchParams.get('subject') || '',
          body: url.searchParams.get('body') || '',
          text: url.searchParams.get('text') || '',
          attachmentName: url.searchParams.get('attachmentName') || '',
          since: url.searchParams.get('since') || '',
          until: url.searchParams.get('until') || '',
          force: url.searchParams.get('refresh') === '1',
        });
        sendJson(response, 200, result, { method });
        return;
      }

      if (route === '/api/message/prefetch') {
        ensureMethod(method, ['POST']);
        const payload = await readBody(request);
        const result = await service.prefetchMessage({
          account: typeof payload.account === 'string' ? text(payload.account, 400) : '',
          id: payload.id,
        });
        sendJson(response, 200, { ok: true, cached: Boolean(result?.cached), prefetched: Boolean(result?.prefetched) }, { method });
        return;
      }

      if (route === '/api/message') {
        ensureMethod(method, ['GET', 'HEAD']);
        const message = await service.getMessage({
          account: url.searchParams.get('account') || '',
          id: url.searchParams.get('id'),
          inlineImages: 'url',
          force: url.searchParams.get('refresh') === '1',
          preview: url.searchParams.get('preview') === '1',
        });
        sendJson(response, 200, message, { method });
        return;
      }

      if (route === '/api/read' && method === 'POST') {
        const payload = await readBody(request);
        await service.markRead({ id: payload.id, read: payload.read !== false });
        sendJson(response, 200, { ok: true }, { method });
        return;
      }

      if (route === '/api/star') {
        ensureMethod(method, ['POST']);
        const payload = await readBody(request);
        const starred = payload.starred === undefined ? true : payload.starred;
        if (typeof starred !== 'boolean') {
          throw new MailError('MAIL_INVALID', 'starred 必须是布尔值', { status: 400 });
        }
        await service.setStarred({ id: payload.id, starred });
        sendJson(response, 200, { ok: true, starred }, { method });
        return;
      }

      if (route === '/api/delete' && method === 'POST') {
        const payload = await readBody(request);
        const result = await service.deleteMessage({ id: payload.id, hard: Boolean(payload.hard) });
        const movedId = result && typeof result === 'object' ? result.id || '' : '';
        sendJson(response, 200, { ok: true, ...(movedId ? { id: movedId } : {}) }, { method });
        return;
      }

      if (route === '/api/move') {
        ensureMethod(method, ['POST']);
        const payload = await readBody(request);
        const result = await service.moveMessage({ id: payload.id, to: payload.to });
        sendJson(response, 200, { ok: true, ...(result?.id ? { id: result.id } : {}) }, { method });
        return;
      }

      if (route === '/api/empty-trash') {
        ensureMethod(method, ['POST']);
        const payload = await readBody(request);
        const result = await service.emptyTrash({ account: text(payload.account, 400) });
        sendJson(response, 200, { ok: true, emptied: result.emptied }, { method });
        return;
      }

      if (route === '/api/send' && method === 'POST') {
        const payload = await readBody(request);
        const to = addresses(payload.to);
        if (!to.length) throw new MailError('MAIL_INVALID', '缺少收件人', { status: 400 });
        const subject = text(payload.subject, 500);
        const html = String(payload.html ?? '').slice(0, 2 * 1024 * 1024);
        const plain = String(payload.text ?? '').slice(0, 2 * 1024 * 1024);
        const result = await service.sendMessage({
          to,
          cc: addresses(payload.cc),
          bcc: addresses(payload.bcc),
          subject,
          text: plain,
          html,
        });
        sendJson(response, 200, { ok: true, ...result }, { method });
        return;
      }

      if (route === '/api/attachment') {
        ensureMethod(method, ['GET', 'HEAD']);
        const file = await service.getAttachment({
          item: url.searchParams.get('item'),
          attachment: url.searchParams.get('attachment'),
        });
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

      if (route === '/api/attachment/preview') {
        ensureMethod(method, ['GET']);
        const controller = new AbortController();
        const abort = () => controller.abort();
        response.once?.('close', abort);
        try {
          const result = await service.previewOfficeAttachment({
            item: url.searchParams.get('item'),
            attachment: url.searchParams.get('attachment'),
            signal: controller.signal,
          });
          if (controller.signal.aborted || response.destroyed) return;
          const encodedName = encodeURIComponent(safeAttachmentName(result.name));
          response.writeHead(200, {
            'content-type': 'application/pdf',
            'content-length': result.content.length,
            'content-disposition': `inline; filename*=UTF-8''${encodedName}`,
            'cache-control': 'no-store',
            'x-content-type-options': 'nosniff',
          });
          response.end(result.content);
        } catch (error) {
          if (controller.signal.aborted) return;
          throw error;
        } finally {
          response.off?.('close', abort);
        }
        return;
      }

      if (route === '/api/attachments/archive') {
        ensureMethod(method, ['GET']);
        const controller = new AbortController();
        const abort = () => controller.abort();
        response.once?.('close', abort);
        try {
          const archive = await service.getAttachmentArchive({
            item: url.searchParams.get('item'),
            signal: controller.signal,
          });
          if (controller.signal.aborted || response.destroyed) return;
          const encodedName = encodeURIComponent(archive.filename);
          response.writeHead(200, {
            'content-type': 'application/zip',
            'content-length': archive.buffer.length,
            'x-archive-count': String(archive.count),
            'content-disposition': `attachment; filename="attachments.zip"; filename*=UTF-8''${encodedName}`,
            'cache-control': 'no-store',
            'x-content-type-options': 'nosniff',
          });
          response.end(archive.buffer);
        } catch (error) {
          if (controller.signal.aborted) return;
          throw error;
        } finally {
          response.off?.('close', abort);
        }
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
