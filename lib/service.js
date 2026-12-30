// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin
// Modified 2026-12-21: contacts and mailbox settings added for P1.
// Modified 2026-12-21: P2 local drafts, attachments, Bcc and multi-recipient send.
// Modified 2026-12-22: P3 scheduled-send queue operations and due processing.
// Modified 2026-12-22: P4 structured search filters (from/subject/body/since/until).
// Modified 2026-12-22: local send-audit log on every outgoing path.
// Modified 2026-12-22: P5a folder management and custom-folder message listing.
// Modified 2026-12-22: P6a local calendar events, ICS import/export.
// Modified 2026-12-22: unread cache TTL follows settings.unreadPollMinutes.
// Modified 2026-12-22: starred mail support (setStarred, filter/folder pass-through, cache invalidation).
// Modified 2026-12-22: manual receive (receive) refreshes current or all configured accounts.
// Modified 2026-12-28: Office attachment preview through the optional Host officeKit service.

/**
 * Mailbox service layer shared by the HTTP API, the CLI and future agent
 * tools. It owns account resolution, the unread/list/message caches and the
 * encrypted disk cache, and delegates protocol work to lib/mail.js. Every mail
 * operation accepts an optional account selector (id, email, or an already
 * resolved account object); omitting it uses the active account, matching the
 * HTTP routes.
 */
import { randomUUID } from 'node:crypto';
import { createDiskCache } from './cache.js';
import {
  deleteEvent as deleteStoredCalendarEvent,
  exportIcs as exportStoredCalendarIcs,
  getEvent as getStoredCalendarEvent,
  importIcs as importStoredCalendarIcs,
  queryEvents as queryStoredCalendarEvents,
  saveEvent as saveStoredCalendarEvent,
} from './calendar.js';
import {
  getSettings as getStoredSettings,
  listContacts as listStoredContacts,
  observeContacts,
  removeContact as removeStoredContact,
  saveContact as saveStoredContact,
  unreadCacheTtlMs,
  updateSettings as updateStoredSettings,
} from './contacts.js';
import {
  deleteAccount as deleteStoredAccount,
  loadAccount,
  loadConfig,
  normalizeAccount,
  publicAccount,
  saveAccount as saveStoredAccount,
  selectAccount as selectStoredAccount,
  validateAccount,
} from './config.js';
import {
  addDraftAttachment as addStoredDraftAttachment,
  deleteDraft as deleteStoredDraft,
  getDraft as getStoredDraft,
  listDrafts as listStoredDrafts,
  readDraftAttachment as readStoredDraftAttachment,
  removeDraftAttachment as removeStoredDraftAttachment,
  saveDraft as saveStoredDraft,
} from './drafts.js';
import { MailError, publicError } from './errors.js';
import { ATTACHMENT_ARCHIVE_LIMITS, createAttachmentArchive } from './attachments-archive.js';
import { convertOfficeAttachment } from './office-preview.js';
import * as defaultMail from './mail.js';
import { listProviders } from './providers.js';
import { normalizeSearchFilters } from './search.js';
import {
  beginSend as beginSendAudit,
  finishSend as finishSendAudit,
  listSendAudit as listStoredSendAudit,
} from './send-audit.js';
import {
  getSignature as getStoredSignature,
  saveSignature as saveStoredSignature,
  getSignatureCollection as getStoredSignatures,
  saveSignatureCollection as saveStoredSignatures,
} from './signatures.js';
import { listApprovalAudit as listStoredApprovalAudit } from './approval-audit.js';
import { prepareMailboxWorkspace } from './workspace.js';
import {
  claimScheduledForCancel,
  claimScheduledForSend,
  getScheduledEntry as getStoredScheduledEntry,
  insertScheduledEntry,
  listScheduledEntries,
  markScheduledFailed,
  normalizeSendAt,
  readScheduledAttachment,
  recoverScheduledEntries,
  removeScheduledEntry,
  removeScheduledFiles,
  rescheduleScheduledEntry,
  restoreScheduledEntry,
  writeScheduledAttachment,
} from './scheduled.js';

const DEFAULT_PREFIX = '/dsh-flash-mail';
const MAX_ID_LENGTH = 4096;

const UNREAD_TTL = 45 * 1000;
const LIST_CACHE_TTL = 30 * 1000;
const LIST_CACHE_STALE_MS = 30 * 60 * 1000;
const LIST_CACHE_MAX = 80;
const MESSAGE_CACHE_TTL = 30 * 60 * 1000;
const MESSAGE_CACHE_MAX_BYTES = 64 * 1024 * 1024;
const MESSAGE_CACHE_MAX_ENTRY_BYTES = 16 * 1024 * 1024;
const MESSAGE_CACHE_MAX = 100;
const MESSAGE_CACHE_DISK_TTL = 30 * 24 * 60 * 60 * 1000;
const LIST_CACHE_MAX_DISK_BYTES = 4 * 1024 * 1024;

// The unread badge is shared by every handler in the process, so its cache and
// in-flight deduplication live at module scope. The list and message caches
// stay per service instance and recover from the encrypted disk cache.
const unreadCache = new Map();
const unreadPending = new Map();
// Generation counters let an in-flight STATUS read notice that a read/delete
// or a fresher status landed while it was waiting, so it never writes a stale
// unread count back into the shared cache.
let unreadGeneration = 0;
const unreadEpoch = new Map();
// Single-flight guard for due-entry processing, shared by every service
// instance in the process so two handlers/schedulers cannot send one entry twice.
let scheduledProcessing = null;

function unreadToken(accountId) {
  return `${unreadGeneration}:${unreadEpoch.get(accountId) || 0}`;
}

function bumpUnreadEpoch(accountId = '') {
  if (accountId) {
    unreadPending.delete(accountId);
    unreadEpoch.set(accountId, (unreadEpoch.get(accountId) || 0) + 1);
  } else {
    unreadGeneration += 1;
    unreadPending.clear();
  }
}

/** Drop one account's cached unread payload, or every account when empty. */
function invalidateUnread(accountId = '') {
  if (accountId) unreadCache.delete(accountId);
  else unreadCache.clear();
  bumpUnreadEpoch(accountId);
}

function text(value, maximum = 400) {
  return String(value ?? '').trim().slice(0, maximum);
}

function requireId(value, label) {
  const id = text(value, MAX_ID_LENGTH);
  if (!id) throw new MailError('MAIL_INVALID', `缺少${label}`, { status: 400 });
  return id;
}

const FOLDER_CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const MAX_FOLDER_PATH_LENGTH = 500;
const MAX_FOLDER_NAME_LENGTH = 100;

function folderPathParam(value, { allowEmpty = false } = {}) {
  if (value === undefined || value === null) {
    if (allowEmpty) return '';
    throw new MailError('MAIL_INVALID', '缺少文件夹路径', { status: 400 });
  }
  const path = String(value).trim();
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

function folderNameParam(value) {
  const name = value === undefined || value === null ? '' : String(value).trim();
  if (!name) throw new MailError('MAIL_INVALID', '文件夹名称不能为空', { status: 400 });
  if (name.length > MAX_FOLDER_NAME_LENGTH) {
    throw new MailError('MAIL_INVALID', '文件夹名称过长（最多 100 个字符）', { status: 400 });
  }
  if (FOLDER_CONTROL_CHARS.test(name)) {
    throw new MailError('MAIL_INVALID', '文件夹名称包含非法字符', { status: 400 });
  }
  if (/[\\/]/.test(name)) {
    throw new MailError('MAIL_INVALID', '文件夹名称不能包含路径分隔符', { status: 400 });
  }
  if (name === '.' || name === '..') throw new MailError('MAIL_INVALID', '文件夹名称无效', { status: 400 });
  return name;
}

function setupPayload(config) {
  const accounts = config.accounts.map((account) => publicAccount(account, config.activeId));
  const active = config.active
    ? publicAccount(config.active, config.activeId)
    : publicAccount({ configured: false, source: config.source }, '');
  return { account: active, accounts, activeId: config.activeId || '', providers: listProviders() };
}

function statusPayload(account, folder) {
  return {
    account: publicAccount(account, account.id),
    connected: true,
    unreadCount: folder.unreadCount,
    totalCount: folder.totalCount,
    folderName: folder.displayName,
    syncedAt: new Date().toISOString(),
  };
}

/**
 * Create a mailbox service. `cache: false` disables the in-memory and disk
 * caches (used by the one-shot CLI process, which must never read a stale
 * cached page); `prefix` only feeds attachment URLs embedded in message bodies.
 */
export function createMailService({ prefix = DEFAULT_PREFIX, mail = defaultMail, cache = true, officeKitRef = null } = {}) {
  const diskCache = cache ? createDiskCache() : null;
  const listCache = new Map();
  const listRefreshing = new Set();
  let listCacheEpoch = 0;
  const messageCache = new Map();
  const prefetchPending = new Map();
  let messageCacheBytes = 0;
  let messageCacheEpoch = 0;
  const statusCounts = new Map();
  const activeAttachmentArchives = new Set();

  function cacheAccountId(account) {
    return account?.id || account?.email || '';
  }

  function waitForArchiveSource(promise, signal) {
    if (!signal) return promise;
    if (signal.aborted) return Promise.reject(signal.reason);
    return new Promise((resolve, reject) => {
      const onAbort = () => reject(signal.reason);
      signal.addEventListener('abort', onAbort, { once: true });
      promise.then(
        (value) => {
          signal.removeEventListener('abort', onAbort);
          resolve(value);
        },
        (error) => {
          signal.removeEventListener('abort', onAbort);
          reject(error);
        },
      );
    });
  }

  function rememberStatus(accountId, folder) {
    statusCounts.set(accountId, {
      unreadCount: Number(folder?.unreadCount || 0),
      totalCount: Number(folder?.totalCount || 0),
    });
  }

  /** Resolve a selector, or the active account when omitted, without checking it. */
  async function resolveOptionalAccount(selector) {
    return selector && typeof selector === 'object' ? selector : loadAccount(selector || '');
  }

  /** Resolve a selector, or the active account when omitted, and require a configured mailbox. */
  async function resolveAccount(selector) {
    const account = await resolveOptionalAccount(selector);
    if (!account.configured) {
      throw new MailError('NOT_CONFIGURED', '尚未配置邮箱账号，请先完成设置', { status: 409 });
    }
    return account;
  }

  // ---- encrypted disk + in-memory message cache ---------------------------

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

  async function updateMessageCacheStarred(accountId, id, isStarred) {
    const key = `${accountId}\u0000${id}`;
    const hit = messageCache.get(key);
    if (!hit) return;
    hit.value.isStarred = Boolean(isStarred);
    await diskCache.set('messages', accountId, id, hit.value, { at: hit.at, maxBytes: MESSAGE_CACHE_MAX_ENTRY_BYTES });
  }

  async function getMessageWith(account, id, options) {
    if (!cache) return mail.getMessage(account, id, options);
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

  // ---- list cache ---------------------------------------------------------

  function listCacheKey(account, options) {
    return JSON.stringify([
      cacheAccountId(account),
      options.folder || 'inbox',
      options.offset || 0,
      options.limit || 30,
      options.filter || 'all',
      options.query || '',
      options.from || '',
      options.to || '',
      options.subject || '',
      options.body || '',
      options.text || '',
      options.attachmentName || '',
      options.since || '',
      options.until || '',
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
      folder: options.folder || 'inbox',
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

  /**
   * Drop cached list pages. Without `folders` the whole account is cleared;
   * with `folders`, only entries for those folders (inbox by default) are
   * removed, so an Inbox refresh never evicts other folders' cached pages.
   * Disk entries for the untouched folders are validated by their count meta
   * the next time they are read.
   */
  async function invalidateListCache(accountId = '', { folders = null } = {}) {
    listCacheEpoch += 1;
    if (!accountId) {
      listCache.clear();
      await diskCache.clearNamespace('lists');
      return;
    }
    const wanted = Array.isArray(folders) && folders.length ? new Set(folders) : null;
    if (!wanted) {
      for (const [key, entry] of listCache) {
        if (entry.accountId === accountId) listCache.delete(key);
      }
      await diskCache.clearAccount('lists', accountId);
      return;
    }
    for (const [key, entry] of [...listCache]) {
      if (entry.accountId !== accountId) continue;
      if (!wanted.has(entry.folder || 'inbox')) continue;
      listCache.delete(key);
      await diskCache.remove('lists', accountId, key);
    }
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
      const before = Boolean(item.isRead);
      const after = Boolean(isRead);
      item.isRead = after;
      if (before !== after && (entry.folder || 'inbox') === 'inbox' && entry.meta) {
        entry.meta = {
          ...entry.meta,
          unreadCount: Math.max(0, Number(entry.meta.unreadCount || 0) + (after ? -1 : 1)),
        };
      }
      await diskCache.set('lists', accountId, key, entry.value, { at: entry.at, maxBytes: LIST_CACHE_MAX_DISK_BYTES, meta: entry.meta });
    }
  }

  function listCacheMatchesCounts(accountId, entry) {
    // statusCounts describes the Inbox. Other folders keep their cached page
    // until their own TTL/SWR refresh; an Inbox count change must not evict them.
    if ((entry.folder || 'inbox') !== 'inbox') return true;
    const current = statusCounts.get(accountId);
    if (!current) return true;
    if (!entry.meta) return false;
    if (Number(entry.meta.totalCount) !== current.totalCount) return false;
    // An unread count that moved in either direction means the cached rows may
    // carry stale read flags (a local mark-read patches both counts together).
    return current.unreadCount === Number(entry.meta.unreadCount);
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
    if (!cache) return mail.listMessages(account, options);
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

  // ---- unread / status ----------------------------------------------------

  const readUnreadWith = async (account, { force = false, cacheOnly = false } = {}) => {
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
    if (!cache) {
      if (cacheOnly) return null;
      const folder = await mail.status(account);
      return statusPayload(account, folder);
    }
    if (!force) {
      const cached = unreadCache.get(account.id);
      if (cached) {
        let ttl = UNREAD_TTL;
        try {
          ttl = unreadCacheTtlMs((await getStoredSettings()).unreadPollMinutes);
        } catch {
          ttl = UNREAD_TTL;
        }
        if (Date.now() - cached.at < ttl) return cached.payload;
      }
    }
    // cacheOnly is a non-blocking eligibility check: never starts network I/O.
    if (cacheOnly) return null;
    if (unreadPending.has(account.id)) return unreadPending.get(account.id);
    const tokenAtStart = unreadToken(account.id);
    const pending = (async () => {
      try {
        let folder = await mail.status(account);
        // A mark-read/delete/folder change may land while STATUS is in flight;
        // re-read instead of caching the now-stale count for the whole TTL.
        for (let attempt = 0; attempt < 2 && unreadToken(account.id) !== tokenAtStart; attempt += 1) {
          folder = await mail.status(account);
        }
        const payload = statusPayload(account, folder);
        if (unreadToken(account.id) === tokenAtStart) {
          rememberStatus(account.id, folder);
          unreadCache.set(account.id, { at: Date.now(), payload });
        }
        return payload;
      } finally {
        if (unreadPending.get(account.id) === pending) unreadPending.delete(account.id);
      }
    })();
    unreadPending.set(account.id, pending);
    return pending;
  };

  // ---- manual receive -----------------------------------------------------

  /**
   * Refresh one account for the manual receive endpoint: force a fresh INBOX
   * status, update the unread/status caches, invalidate that account's list
   * cache, and turn any failure into a plain per-account result.
   */
  const receiveAccount = async (account) => {
    const info = publicAccount(account, account.id);
    const base = {
      accountId: account.id || '',
      email: info.email || '',
      displayName: info.displayName || '',
    };
    try {
      const payload = await readUnreadWith(account, { force: true });
      if (cache) {
        try {
          // Only the Inbox and the cross-folder Starred aggregate can change
          // from a status refresh; other folders keep their cached pages.
          await invalidateListCache(account.id, { folders: ['inbox', 'starred'] });
        } catch {
          // Cache cleanup is best effort after the fresh status succeeded.
        }
      }
      return {
        ...base,
        connected: true,
        unreadCount: Number(payload?.unreadCount || 0),
        totalCount: Number(payload?.totalCount || 0),
        syncedAt: String(payload?.syncedAt || new Date().toISOString()),
      };
    } catch (error) {
      const { error: publicBody } = publicError(error);
      const message =
        String(publicBody?.message || '收信失败')
          .replace(/[\u0000-\u001f\u007f]+/g, ' ')
          .trim()
          .slice(0, 500) || '收信失败';
      return { ...base, connected: false, error: message };
    }
  };

  // ---- account operations -------------------------------------------------

  /**
   * Drop everything tied to the previous account setup: transport caches and
   * pooled connections, the unread badge, and both in-memory/disk mail caches.
   */
  async function afterAccountChange() {
    mail.clearMessageCache?.();
    await mail.closeConnections?.();
    invalidateUnread();
    if (!cache) return;
    await invalidateListCache();
    await invalidateMessageCache();
  }

  /**
   * Folder mutations can rename/remove message ids and change what a cached
   * page points at, so drop the account's list/message caches (best effort:
   * the folder change already happened and must not be reported as failed).
   */
  async function afterFolderChange(account) {
    invalidateUnread(account.id);
    if (!cache) return;
    try {
      await invalidateListCache(account.id);
    } catch {
      // Cache invalidation is best effort after a folder mutation.
    }
    try {
      await invalidateMessageCache(account.id);
    } catch {
      // Cache invalidation is best effort after a folder mutation.
    }
  }

  /**
   * Record correspondents seen in a mail operation. Contact collection is a
   * side effect: a disabled setting or an unwritable address book must never
   * turn a successful mail read/send/list into an error.
   */
  async function observeFromMail(entries) {
    try {
      const config = await loadConfig();
      const self = config.accounts.map((account) => account.email).filter(Boolean);
      await observeContacts(entries, { self });
    } catch {
      // Best effort only.
    }
  }

  /**
   * Local send-audit helpers. The record attempt happens before the transport
   * call, but a failing audit store must not stop outgoing mail: we log a
   * warning and continue (tradeoff: an unwritable FLASH_MAIL_HOME can miss an
   * audit row rather than block sending). Transport failures are still
   * recorded (best effort) and rethrown by the caller.
   */
  async function auditBegin(details) {
    try {
      const entry = await beginSendAudit(details);
      return entry?.id || null;
    } catch (error) {
      console.warn(`[dsh-flash-mail] send audit begin failed: ${error?.message || error}`);
      return null;
    }
  }

  async function auditFinish(id, patch) {
    if (!id) return null;
    try {
      return await finishSendAudit(id, patch);
    } catch (error) {
      console.warn(`[dsh-flash-mail] send audit finish failed: ${error?.message || error}`);
      return null;
    }
  }

  function auditErrorText(error) {
    return error && typeof error === 'object' && typeof error.message === 'string' ? error.message : String(error ?? '');
  }

  /**
   * One pass over the due scheduled entries. Each entry is atomically claimed
   * ('scheduled' -> 'sending') and persisted before SMTP is attempted; any
   * failure marks it 'failed' and keeps it for the user (never auto-retried).
   */
  async function processScheduledDueOnce(now) {
    let processed = 0;
    let entries;
    try {
      entries = await listScheduledEntries();
    } catch {
      return 0;
    }
    const due = entries
      .filter((entry) => entry.status === 'scheduled' && Date.parse(entry.sendAt) <= now)
      .map((entry) => entry.id);
    for (const entryId of due) {
      let entry = null;
      try {
        entry = await claimScheduledForSend(entryId, now);
      } catch {
        entry = null;
      }
      if (!entry) continue;
      processed += 1;
      const recipients = [...entry.to, ...entry.cc, ...entry.bcc];
      // Resolve the account first so the audit row can carry its email, but a
      // missing/removed account still leaves a failed audit record.
      let account = null;
      let accountError = null;
      try {
        account = await resolveAccount(entry.accountId || '');
      } catch (error) {
        accountError = error;
      }
      const auditId = await auditBegin({
        accountId: account?.id || entry.accountId || '',
        accountEmail: account?.email || '',
        to: entry.to,
        cc: entry.cc,
        bcc: entry.bcc,
        subject: entry.subject,
        attachments: entry.attachments,
        inReplyTo: entry.inReplyTo,
        source: 'scheduled',
      });
      try {
        if (accountError) throw accountError;
        if (!recipients.length) throw new MailError('MAIL_INVALID', '缺少收件人', { status: 400 });
        const attachments = [];
        for (const item of entry.attachments) {
          const content = await readScheduledAttachment(entry.id, item.id);
          attachments.push({ filename: item.name, content, contentType: item.contentType });
        }
        const result = await mail.sendMessage(account, {
          to: entry.to,
          cc: entry.cc,
          bcc: entry.bcc,
          subject: entry.subject,
          text: entry.text,
          html: entry.html,
          attachments,
          inReplyTo: entry.inReplyTo,
          references: entry.references,
        });
        await auditFinish(auditId, {
          status: 'sent',
          messageId: result?.messageId ?? '',
          accepted: Number(result?.accepted) || 0,
        });
      } catch (error) {
        const message = auditErrorText(error);
        await auditFinish(auditId, { status: 'failed', error: message });
        await markScheduledFailed(entry.id, message, now).catch(() => {});
        continue;
      }
      // The mail is sent; local cleanup must never turn it into a failed entry.
      try {
        await removeScheduledEntry(entry.id);
      } catch {
        // Keep the record; it is no longer 'scheduled', so it will never resend.
      }
      await observeFromMail(recipients);
      if (cache) {
        try {
          await invalidateListCache(account.id);
        } catch {
          // Cache invalidation is best effort after a successful send.
        }
      }
    }
    return processed;
  }

  return {
    /** Payload for `GET /api/setup`. */
    async getSetup() {
      return setupPayload(await loadConfig());
    },

    /** Validate and connection-test a candidate account without saving it. */
    async testAccount(payload = {}) {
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
      return { folder: result.folder, smtp: result.smtp };
    },

    /** Save an account, drop cached mail and connections, return the setup payload. */
    async saveAccount(payload = {}) {
      const config = await saveStoredAccount(payload);
      await afterAccountChange();
      return setupPayload(config);
    },

    /** Create/resolve the per-mailbox directory that DSH registers as the AI workspace. */
    async mailboxWorkspace({ account: selector = '' } = {}) {
      const account = await loadAccount(text(selector));
      if (!account?.id) throw new MailError('NOT_CONFIGURED', '尚未配置邮箱账号，请先完成设置', { status: 409 });
      const workspace = await prepareMailboxWorkspace(account);
      return { workspace: { ...workspace, accountId: account.id }, email: account.email || '' };
    },

    /** Delete an account (the active one when the selector is empty). */
    async deleteAccount(selector = '') {
      const config = await deleteStoredAccount(text(selector));
      await afterAccountChange();
      return setupPayload(config);
    },

    /** Make an account active and return the setup payload. */
    async selectAccount(selector) {
      const config = await selectStoredAccount(requireId(selector, '账号 ID'));
      return setupPayload(config);
    },

    /** Unread badge payload; cached for 45 seconds and shared with in-flight reads. */
    async unread({ account: selector = '', force = false, cacheOnly = false } = {}) {
      const account = await resolveOptionalAccount(selector);
      return readUnreadWith(account, { force: Boolean(force), cacheOnly: Boolean(cacheOnly) });
    },

    /** Fresh status payload; updates the unread cache and the list-cache counts. */
    async status({ account: selector = '' } = {}) {
      const account = await resolveOptionalAccount(selector);
      const info = publicAccount(account, account.id);
      if (!account.configured) {
        return { account: info, connected: false, unreadCount: 0, reason: 'not-configured' };
      }
      const folder = await mail.status(account);
      const payload = statusPayload(account, folder);
      if (cache) {
        rememberStatus(account.id, folder);
        unreadCache.set(account.id, { at: Date.now(), payload });
        // A fresh status supersedes any in-flight unread read for this account.
        bumpUnreadEpoch(account.id);
      }
      return payload;
    },

    /** Raw folder counts from the transport (used by the CLI status output). */
    async folderStatus({ account: selector = '' } = {}) {
      const account = await resolveAccount(selector);
      const folder = await mail.status(account);
      if (cache) rememberStatus(account.id, folder);
      return folder;
    },

    /**
     * Manual receive: force fresh INBOX status for the active account
     * ('current') or every configured account ('all'). Refreshes update the
     * unread/status caches and invalidate each refreshed account's list cache;
     * the active account is never switched and per-account failures are
     * isolated in the returned results.
     */
    async receive({ scope = 'current' } = {}) {
      if (scope !== 'current' && scope !== 'all') {
        throw new MailError('MAIL_INVALID', 'scope 必须是 current 或 all', { status: 400 });
      }
      const config = await loadConfig();
      const accounts =
        scope === 'current'
          ? config.active && config.active.configured
            ? [config.active]
            : []
          : config.accounts.filter((account) => account && account.configured);
      const results = [];
      for (const account of accounts) {
        results.push(await receiveAccount(account));
      }
      return { scope, results, checkedAt: new Date().toISOString() };
    },

    // ---- folders ---------------------------------------------------------

    /** Folder list (INBOX first, special folders, then custom paths). */
    async listFolders({ account: selector = '' } = {}) {
      const resolved = await resolveAccount(selector);
      return mail.listFolders(resolved);
    },

    /** Create a custom folder (with an optional existing parent folder). */
    async createFolder({ account: selector = '', name, parent = '' } = {}) {
      const resolved = await resolveAccount(selector);
      const cleanName = folderNameParam(name);
      const parentPath = folderPathParam(parent, { allowEmpty: true });
      const folder = await mail.createFolder(resolved, { name: cleanName, parent: parentPath });
      await afterFolderChange(resolved);
      return folder;
    },

    /** Rename a non-protected custom folder, keeping its parent and delimiter. */
    async renameFolder({ account: selector = '', path, newName } = {}) {
      const resolved = await resolveAccount(selector);
      const targetPath = folderPathParam(path);
      const cleanName = folderNameParam(newName);
      const folder = await mail.renameFolder(resolved, { path: targetPath, newName: cleanName });
      await afterFolderChange(resolved);
      return folder;
    },

    /** Delete a non-protected custom folder. */
    async deleteFolder({ account: selector = '', path } = {}) {
      const resolved = await resolveAccount(selector);
      const targetPath = folderPathParam(path);
      const result = await mail.deleteFolder(resolved, { path: targetPath });
      await afterFolderChange(resolved);
      const removed = result === false || result?.removed === false ? false : true;
      return { removed };
    },

    /** Remove every message in a non-protected custom folder. */
    async emptyFolder({ account: selector = '', path } = {}) {
      const resolved = await resolveAccount(selector);
      const targetPath = folderPathParam(path);
      const result = await mail.emptyFolder(resolved, { path: targetPath });
      await afterFolderChange(resolved);
      const emptied = typeof result === 'number' ? result : Number(result?.emptied) || 0;
      return { emptied };
    },

    /** Cached message list page; a stale page is served while it refreshes. */
    async listMessages({
      account: selector = '',
      folder = 'inbox',
      offset = 0,
      limit = 30,
      filter = 'all',
      query = '',
      from = '',
      to = '',
      subject = '',
      body = '',
      text = '',
      attachmentName = '',
      since = '',
      until = '',
      force = false,
    } = {}) {
      const account = await resolveAccount(selector);
      const requestedFolder = folder === undefined || folder === null ? '' : String(folder).trim();
      const folderName = requestedFolder || 'inbox';
      if (folderName.length > MAX_FOLDER_PATH_LENGTH) {
        throw new MailError('MAIL_INVALID', '文件夹路径过长（最多 500 个字符）', { status: 400 });
      }
      if (FOLDER_CONTROL_CHARS.test(folderName)) {
        throw new MailError('MAIL_INVALID', '文件夹路径包含非法字符', { status: 400 });
      }
      const filters = normalizeSearchFilters({ from, to, subject, body, text, attachmentName, since, until });
      const options = {
        folder: folderName,
        offset: offset ?? 0,
        limit: limit ?? 30,
        query: query || '',
        filter: filter || 'all',
        from: filters.from,
        to: filters.to,
        subject: filters.subject,
        body: filters.body,
        text: filters.text,
        attachmentName: filters.attachmentName,
        since: filters.since,
        until: filters.until,
        force: Boolean(force),
      };
      const result = await listMessagesWith(account, options);
      await observeFromMail((result.items || []).map((item) => item?.from).filter(Boolean));
      return result;
    },

    /**
     * Cached full message. With `inlineImages: 'url'` and no explicit
     * `attachmentUrl`, attachment URLs are built from the service prefix.
     */
    async getMessage({ account: selector = '', id, force = false, inlineImages = false, attachmentUrl, preview = false } = {}) {
      const messageId = requireId(id, '邮件 ID');
      const account = await resolveAccount(selector);
      const buildAttachmentUrl =
        attachmentUrl ??
        (inlineImages === 'url' && prefix
          ? (file) =>
              `${prefix}/api/attachment?item=${encodeURIComponent(messageId)}&attachment=${encodeURIComponent(file.id)}`
          : null);
      const options = { inlineImages, attachmentUrl: buildAttachmentUrl, force: Boolean(force) };
      const message = await getMessageWith(account, messageId, options);
      // A preview (cross-plugin jump / @mail reference) must not learn contacts
      // or change any mail state just because the body was read.
      if (!preview && message?.from) await observeFromMail([message.from]);
      return message;
    },

    /**
     * Populate the message cache for one id without side effects. Never marks
     * read, collects contacts, touches flags/caches for lists or sends mail.
     * Returns metadata only; errors are converted to cached:false so callers
     * can treat prefetch as best-effort.
     */
    async prefetchMessage({ account: selector = '', id } = {}) {
      const messageId = requireId(id, '邮件 ID');
      const account = await resolveAccount(selector);
      if (!cache) return { cached: false, prefetched: false };
      const accountId = cacheAccountId(account);
      const key = `${accountId}\u0000${messageId}`;
      try {
        const hit = messageCacheGet(messageCacheKey(account, messageId));
        if (hit) return { cached: true, prefetched: false };
        const disk = await diskCache.get('messages', accountId, messageId, { ttlMs: MESSAGE_CACHE_DISK_TTL });
        if (disk) {
          rememberMessageCache(messageCacheKey(account, messageId), account, messageId, disk.value, Date.now());
          return { cached: true, prefetched: false };
        }
        const pending = prefetchPending.get(key);
        if (pending) return await pending;
        const task = (async () => {
          try {
            const epoch = messageCacheEpoch;
            const value = await mail.getMessage(account, messageId, { force: false, inlineImages: false });
            if (epoch === messageCacheEpoch) await storeMessageCache(messageCacheKey(account, messageId), account, messageId, value);
            return { cached: Boolean(value), prefetched: true };
          } catch {
            return { cached: false, prefetched: false };
          } finally {
            prefetchPending.delete(key);
          }
        })();
        prefetchPending.set(key, task);
        return await task;
      } catch {
        return { cached: false, prefetched: false };
      }
    },

    /** Set the read flag, patch both caches and drop the unread badge cache. */
    async markRead({ account: selector = '', id, read = true } = {}) {
      const messageId = requireId(id, '邮件 ID');
      const account = await resolveAccount(selector);
      const result = await mail.markRead(account, messageId, Boolean(read));
      if (cache) {
        await updateListCacheRead(account.id, messageId, Boolean(read));
        await updateMessageCacheRead(account.id, messageId, Boolean(read));
      }
      invalidateUnread(account.id);
      return result;
    },

    /**
     * Star or unstar one message. Lists are invalidated because starred filters
     * and the virtual starred folder change; cached list pages of every folder
     * may carry the old isStarred value. The unread badge is unaffected.
     */
    async setStarred({ account: selector = '', id, starred = true } = {}) {
      const messageId = requireId(id, '邮件 ID');
      const account = await resolveAccount(selector);
      const result = await mail.setStarred(account, messageId, Boolean(starred));
      if (cache) {
        await updateMessageCacheStarred(account.id, messageId, Boolean(starred));
        await invalidateListCache(account.id);
      }
      return result;
    },

    /** Move one message to an existing folder (special key or custom IMAP path). */
    async moveMessage({ account: selector = '', id, to } = {}) {
      const messageId = requireId(id, '邮件 ID');
      const account = await resolveAccount(selector);
      const target = folderPathParam(to);
      const result = await mail.moveMessage(account, messageId, { to: target });
      if (cache) {
        await invalidateMessageCache(account.id, messageId);
        await invalidateListCache(account.id);
      }
      invalidateUnread(account.id);
      return result?.moved === false ? { moved: false, id: '' } : { moved: true, id: result?.id || '' };
    },

    /** Delete a message and evict its cached body and the account's list pages. */
    async deleteMessage({ account: selector = '', id, hard = false } = {}) {
      const messageId = requireId(id, '邮件 ID');
      const account = await resolveAccount(selector);
      const result = await mail.deleteMessage(account, messageId, { hard: Boolean(hard) });
      if (cache) {
        await invalidateMessageCache(account.id, messageId);
        await invalidateListCache(account.id);
      }
      invalidateUnread(account.id);
      return result;
    },

    /** Permanently empty the resolved Deleted Items folder (IMAP or EWS). */
    async emptyTrash({ account: selector = '' } = {}) {
      const account = await resolveAccount(selector);
      const result = await mail.emptyTrash(account);
      await afterFolderChange(account);
      const emptied = typeof result === 'number' ? result : Number(result?.emptied) || 0;
      return { emptied };
    },

    /** Send a message and invalidate the account's cached list pages. */
    async sendMessage({
      account: selector = '',
      to = [],
      cc = [],
      bcc = [],
      subject = '',
      text: plainText = '',
      html = '',
      attachments = [],
      inReplyTo = '',
      references = [],
    } = {}) {
      const account = await resolveAccount(selector);
      const toList = Array.isArray(to) ? to : [];
      const ccList = Array.isArray(cc) ? cc : [];
      const bccList = Array.isArray(bcc) ? bcc : [];
      if (!toList.length && !ccList.length && !bccList.length) {
        throw new MailError('MAIL_INVALID', '缺少收件人', { status: 400 });
      }
      const attachmentList = Array.isArray(attachments) ? attachments : [];
      const auditId = await auditBegin({
        accountId: account.id,
        accountEmail: account.email,
        to: toList,
        cc: ccList,
        bcc: bccList,
        subject,
        attachments: attachmentList,
        inReplyTo,
        source: 'direct',
      });
      let result;
      try {
        result = await mail.sendMessage(account, {
          to: toList,
          cc: ccList,
          bcc: bccList,
          subject,
          text: plainText,
          html,
          attachments: attachmentList,
          inReplyTo,
          references: Array.isArray(references) ? references : [],
        });
      } catch (error) {
        await auditFinish(auditId, { status: 'failed', error: auditErrorText(error) });
        throw error;
      }
      await auditFinish(auditId, {
        status: 'sent',
        messageId: result?.messageId ?? '',
        accepted: Number(result?.accepted) || 0,
      });
      await observeFromMail([...toList, ...ccList, ...bccList]);
      if (cache) await invalidateListCache(account.id);
      return result;
    },

    /** Retrieve one attachment; the HTTP layer formats the response headers. */
    async getAttachment({ account: selector = '', item, attachment } = {}) {
      const itemId = requireId(item, '邮件 ID');
      const attachmentId = requireId(attachment, '附件 ID');
      const account = await resolveAccount(selector);
      return mail.getAttachment(account, itemId, attachmentId);
    },

    /**
     * Convert one Office attachment to PDF through the optional Host officeKit
     * service. The service is mounted by the Host and may be absent on older
     * hosts; callers then receive OFFICE_PREVIEW_UNSUPPORTED and can download.
     */
    async previewOfficeAttachment({ account: selector = '', item, attachment, signal } = {}) {
      const itemId = requireId(item, '邮件 ID');
      const attachmentId = requireId(attachment, '附件 ID');
      const account = await resolveAccount(selector);
      const officeKit = officeKitRef?.current;
      if (!officeKit || typeof officeKit.convert !== 'function') {
        throw new MailError(
          'OFFICE_PREVIEW_DISABLED',
          '当前宿主未启用 Office 预览功能（officeKit 服务不可用），请启用宿主的 Office 预览功能后重试，或下载附件后用本机应用打开',
          { status: 503 },
        );
      }
      signal?.throwIfAborted?.();
      const file = await mail.getAttachment(account, itemId, attachmentId);
      return convertOfficeAttachment({
        officeKit,
        accountId: account.id || account.email || '',
        itemId,
        attachmentId,
        name: file?.name || '',
        contentType: file?.contentType || '',
        content: file?.content,
        signal,
      });
    },

    /**
     * Build one bounded ZIP for the reader-visible attachments. Nothing is
     * cached, written to disk, or marked read. The caller receives a complete
     * archive or an error; partial archives are never returned.
     */
    async getAttachmentArchive({ account: selector = '', item, signal } = {}) {
      const itemId = requireId(item, '邮件 ID');
      const account = await resolveAccount(selector);
      signal?.throwIfAborted();
      const key = `${cacheAccountId(account)}\u0000${itemId}`;
      if (activeAttachmentArchives.has(key)) {
        throw new MailError('ATTACHMENT_ARCHIVE_BUSY', '这封邮件的附件正在打包，请稍候', { status: 429 });
      }
      if (activeAttachmentArchives.size >= ATTACHMENT_ARCHIVE_LIMITS.maxConcurrent) {
        throw new MailError('ATTACHMENT_ARCHIVE_BUSY', '同时打包的任务较多，请稍后重试', { status: 429 });
      }
      activeAttachmentArchives.add(key);
      try {
        let batch;
        if (typeof mail.getAttachments === 'function') {
          batch = await waitForArchiveSource(mail.getAttachments(account, itemId, { signal }), signal);
        } else {
          // Compatibility for injected services that only implement the
          // original per-file interface. Production transports use one fetch.
          const message = await mail.getMessage(account, itemId);
          const attachments = [];
          for (const file of Array.isArray(message?.attachments) ? message.attachments : []) {
            signal?.throwIfAborted();
            const content = await waitForArchiveSource(mail.getAttachment(account, itemId, file.id), signal);
            attachments.push({
              name: file.name || content.name,
              contentType: file.contentType || content.contentType,
              content: content.content,
            });
          }
          batch = { subject: message?.subject || '', attachments };
        }
        signal?.throwIfAborted();
        return await createAttachmentArchive({
          subject: batch?.subject || '',
          files: batch?.attachments || [],
          signal,
        });
      } finally {
        activeAttachmentArchives.delete(key);
      }
    },

    /** Local outgoing-mail audit trail, newest first; metadata only, never bodies or secrets. */
    async listSendAudit({ limit } = {}) {
      return listStoredSendAudit({ limit });
    },

    /** Metadata-only history of native tool approval outcomes, newest first. */
    async listApprovalAudit({ limit } = {}) {
      return listStoredApprovalAudit({ limit });
    },

    // ---- local calendar --------------------------------------------------

    /** Expanded calendar occurrences overlapping a range (default now .. +30 days). */
    async listCalendarEvents({ start, end, query = '', limit } = {}) {
      return queryStoredCalendarEvents({ start, end, query, limit });
    },

    /** One master calendar event by id (throws CALENDAR_NOT_FOUND when absent). */
    async getCalendarEvent(id) {
      return getStoredCalendarEvent(id);
    },

    /** Create or update a local calendar event; omitted fields keep their stored values. */
    async saveCalendarEvent(input = {}) {
      return saveStoredCalendarEvent(input);
    },

    /** Delete a local calendar event; resolves whether it existed. */
    async deleteCalendarEvent(id) {
      return deleteStoredCalendarEvent(id);
    },

    /** Import VEVENTs from an .ics document; resolves { imported, updated, skipped }. */
    async importCalendarIcs({ ics } = {}) {
      return importStoredCalendarIcs({ ics });
    },

    /** Export the local calendar as a VCALENDAR document. */
    async exportCalendarIcs() {
      return exportStoredCalendarIcs();
    },

    /** Local address book, filtered by a name/email substring. */
    async listContacts({ query = '', limit = 0, offset = 0 } = {}) {
      return listStoredContacts({ query, limit, offset });
    },

    /** Create or update one manual contact. */
    async saveContact(input = {}) {
      return saveStoredContact(input);
    },

    /** Remove one contact by id; resolves whether a row was removed. */
    async removeContact(id) {
      return removeStoredContact(id);
    },

    /** Mailbox preferences, including the automatic contact collection switch. */
    async getSettings() {
      return getStoredSettings();
    },

    /** Update mailbox preferences; only known booleans are accepted. */
    async updateSettings(patch = {}) {
      return updateStoredSettings(patch);
    },

    /** Plain-text signature for the selected (default active) account. */
    async getSignature({ account: selector = '' } = {}) {
      const account = await resolveOptionalAccount(selector);
      if (!account?.id) return '';
      return getStoredSignature(account.id);
    },

    /** Save or clear the selected account's signature; returns the normalized text. */
    async saveSignature({ account: selector = '', text = '' } = {}) {
      const account = await resolveAccount(selector);
      return saveStoredSignature(account.id, text);
    },

    /** Version 2 signature collection (multiple signatures + default mappings). */
    async getSignatures({ account: selector = '' } = {}) {
      const account = await resolveAccount(selector);
      const collection = await getStoredSignatures(account.id);
      return { accountId: account.id, ...collection };
    },

    /** Replace one account's signature collection atomically. */
    async saveSignatures({ account: selector = '', signatures = [], defaults = {} } = {}) {
      const account = await resolveAccount(selector);
      return saveStoredSignatures(account.id, { signatures, defaults });
    },

    /** Local draft summaries, newest update first; `account` optionally filters one mailbox. */
    async listDrafts({ account: selector = '' } = {}) {
      let accountId = '';
      if (selector) {
        const account = await resolveOptionalAccount(selector);
        accountId = account?.id || '';
      }
      return listStoredDrafts({ accountId });
    },

    /** Full local draft by id; throws DRAFT_NOT_FOUND when absent. */
    async getDraft(id) {
      return getStoredDraft(requireId(id, '草稿 ID'));
    },

    /**
     * Create or update a local draft. Addresses accept arrays or comma strings;
     * on create `accountId` may be an account selector and defaults to the
     * active account, while updates keep the stored account.
     */
    async saveDraft(input = {}) {
      if (!input || typeof input !== 'object' || Array.isArray(input)) {
        throw new MailError('MAIL_INVALID', '草稿参数无效', { status: 400 });
      }
      const id = typeof input.id === 'string' ? input.id.trim() : '';
      let accountId;
      if (!id) {
        if (input.accountId && typeof input.accountId === 'object') {
          accountId = String(input.accountId.id || '');
        } else {
          const wanted = text(input.accountId, 400);
          const account = wanted ? await loadAccount(wanted) : await resolveOptionalAccount('');
          accountId = account?.id || '';
        }
      }
      return saveStoredDraft({ ...input, id, ...(id ? {} : { accountId }) });
    },

    /** Delete a local draft and its attachment files; resolves whether it existed. */
    async deleteDraft(id) {
      return deleteStoredDraft(requireId(id, '草稿 ID'));
    },

    /**
     * Store one attachment on a draft, creating a draft for the active account
     * when `id` is omitted/empty. Resolves `{ draft, attachment }`.
     */
    async addDraftAttachment({ id = '', name = '', contentType = '', content } = {}) {
      const draftId = typeof id === 'string' ? id.trim() : '';
      let accountId = '';
      if (!draftId) {
        const account = await resolveOptionalAccount('');
        accountId = account?.id || '';
      }
      return addStoredDraftAttachment({ id: draftId, accountId, name, contentType, content });
    },

    /** Remove one draft attachment and its file; resolves the updated draft. */
    async removeDraftAttachment({ id, attachmentId } = {}) {
      return removeStoredDraftAttachment({
        id: requireId(id, '草稿 ID'),
        attachmentId: requireId(attachmentId, '附件 ID'),
      });
    },

    /**
     * Send a local draft through the transport of the draft's account. The
     * draft and its attachment files are removed only after `sendMessage`
     * succeeds, so a failed send keeps everything for retry.
     */
    async sendDraft(id) {
      const draftId = requireId(id, '草稿 ID');
      const draft = await getStoredDraft(draftId);
      const account = await resolveAccount(draft.accountId || '');
      const recipients = [...draft.to, ...draft.cc, ...draft.bcc];
      if (!recipients.length) {
        throw new MailError('MAIL_INVALID', '缺少收件人', { status: 400 });
      }
      if (draft.separate) {
        const uniqueRecipients = [];
        const seenRecipients = new Set();
        for (const recipient of recipients) {
          const key = String(recipient).toLowerCase();
          if (seenRecipients.has(key)) continue;
          seenRecipients.add(key);
          uniqueRecipients.push(recipient);
        }
        const attachments = [];
        for (const item of draft.attachments) {
          const content = await readStoredDraftAttachment(draft.id, item.id);
          attachments.push({ filename: item.name, content, contentType: item.contentType });
        }
        const sentRecipients = [];
        const failedRecipients = [];
        const messageIds = [];
        let accepted = 0;
        for (const recipient of uniqueRecipients) {
          const auditId = await auditBegin({
            accountId: account.id,
            accountEmail: account.email,
            to: [recipient],
            cc: [],
            bcc: [],
            subject: draft.subject,
            attachments: draft.attachments,
            inReplyTo: draft.inReplyTo,
            source: 'draft',
          });
          try {
            const result = await mail.sendMessage(account, {
              to: [recipient],
              cc: [],
              bcc: [],
              subject: draft.subject,
              text: draft.text,
              html: draft.html,
              attachments,
              inReplyTo: draft.inReplyTo,
              references: draft.references,
            });
            await auditFinish(auditId, {
              status: 'sent',
              messageId: result?.messageId ?? '',
              accepted: Number(result?.accepted) || 0,
            });
            sentRecipients.push(recipient);
            accepted += Number(result?.accepted) || 0;
            if (result?.messageId) messageIds.push(result.messageId);
          } catch (error) {
            await auditFinish(auditId, { status: 'failed', error: auditErrorText(error) });
            failedRecipients.push({ email: recipient, error: auditErrorText(error) });
          }
        }
        const failedEmails = failedRecipients.map((entry) => entry.email);
        if (failedEmails.length && sentRecipients.length) {
          try {
            await saveStoredDraft({ id: draft.id, to: failedEmails, cc: [], bcc: [], separate: true });
          } catch {
            // Keep the original draft if persisting the reduced recipient list fails.
          }
        } else if (!failedEmails.length) {
          try {
            await deleteStoredDraft(draft.id);
          } catch {
            // Delivery succeeded; cleanup failure must not be reported as a send failure.
          }
        }
        if (sentRecipients.length) {
          await observeFromMail(sentRecipients);
          if (cache) await invalidateListCache(account.id);
        }
        return {
          accepted,
          messageIds,
          messageId: messageIds[0] || '',
          sentRecipients,
          failedRecipients,
          partial: failedEmails.length > 0,
          draftId: draft.id,
        };
      }
      const auditId = await auditBegin({
        accountId: account.id,
        accountEmail: account.email,
        to: draft.to,
        cc: draft.cc,
        bcc: draft.bcc,
        subject: draft.subject,
        attachments: draft.attachments,
        inReplyTo: draft.inReplyTo,
        source: 'draft',
      });
      let result;
      try {
        const attachments = [];
        for (const item of draft.attachments) {
          const content = await readStoredDraftAttachment(draft.id, item.id);
          attachments.push({ filename: item.name, content, contentType: item.contentType });
        }
        result = await mail.sendMessage(account, {
          to: draft.to,
          cc: draft.cc,
          bcc: draft.bcc,
          subject: draft.subject,
          text: draft.text,
          html: draft.html,
          attachments,
          inReplyTo: draft.inReplyTo,
          references: draft.references,
        });
      } catch (error) {
        await auditFinish(auditId, { status: 'failed', error: auditErrorText(error) });
        throw error;
      }
      await auditFinish(auditId, {
        status: 'sent',
        messageId: result?.messageId ?? '',
        accepted: Number(result?.accepted) || 0,
      });
      try {
        await deleteStoredDraft(draft.id);
      } catch {
        // The mail is already sent; a failed local cleanup must not report a send failure.
      }
      await observeFromMail(recipients);
      if (cache) await invalidateListCache(account.id);
      return { ...result, draftId: draft.id };
    },

    // ---- scheduled sends -------------------------------------------------

    /** Scheduled queue entries, soonest send time first. */
    async listScheduled() {
      return listScheduledEntries();
    },

    /**
     * Snapshot a local draft into the scheduled queue and remove the draft.
     * `sendAt` needs an explicit timezone and must be 30 seconds to one year
     * ahead. `now` is injectable for deterministic callers and tests.
     */
    async scheduleDraft({ draftId, sendAt, now = Date.now() } = {}) {
      const id = requireId(draftId, '草稿 ID');
      const draft = await getStoredDraft(id);
      if (!draft.to.length && !draft.cc.length && !draft.bcc.length) {
        throw new MailError('MAIL_INVALID', '缺少收件人', { status: 400 });
      }
      if (draft.separate) {
        throw new MailError('MAIL_INVALID', '分别发送仅支持立即发送，不支持定时发送', { status: 400 });
      }
      const normalizedSendAt = normalizeSendAt(sendAt, { now });
      const stamp = new Date(now).toISOString();
      const entry = {
        id: randomUUID(),
        accountId: draft.accountId || '',
        to: draft.to,
        cc: draft.cc,
        bcc: draft.bcc,
        subject: draft.subject,
        text: draft.text,
        html: draft.html,
        attachments: [],
        inReplyTo: draft.inReplyTo,
        references: draft.references,
        sendAt: normalizedSendAt,
        status: 'scheduled',
        error: '',
        createdAt: stamp,
        updatedAt: stamp,
      };
      try {
        for (const item of draft.attachments) {
          const content = await readStoredDraftAttachment(draft.id, item.id);
          await writeScheduledAttachment(entry.id, item.id, content);
          entry.attachments.push({ id: item.id, name: item.name, contentType: item.contentType, size: content.length });
        }
        const stored = await insertScheduledEntry(entry);
        try {
          await deleteStoredDraft(draft.id);
        } catch (error) {
          await removeScheduledEntry(stored.id).catch(() => {});
          throw error;
        }
        return stored;
      } catch (error) {
        await removeScheduledFiles(entry.id).catch(() => {});
        throw error;
      }
    },

    /**
     * Turn a non-sending scheduled entry back into a new local draft (with
     * attachment copies) and remove the entry + snapshot files.
     */
    async cancelScheduled({ id } = {}) {
      const entryId = requireId(id, '定时任务 ID');
      const entry = await getStoredScheduledEntry(entryId);
      if (entry.status === 'sending') {
        throw new MailError('MAIL_INVALID', '定时邮件正在发送中，无法取消', { status: 409 });
      }
      const buffers = [];
      for (const item of entry.attachments) {
        buffers.push({ item, content: await readScheduledAttachment(entry.id, item.id) });
      }
      const claimed = await claimScheduledForCancel(entryId);
      let draft = null;
      try {
        draft = await saveStoredDraft({
          accountId: claimed.accountId || '',
          to: claimed.to,
          cc: claimed.cc,
          bcc: claimed.bcc,
          subject: claimed.subject,
          text: claimed.text,
          html: claimed.html,
          inReplyTo: claimed.inReplyTo,
          references: claimed.references,
        });
        for (const { item, content } of buffers) {
          const added = await addStoredDraftAttachment({
            id: draft.id,
            name: item.name,
            contentType: item.contentType,
            content,
          });
          draft = added.draft;
        }
      } catch (error) {
        if (draft) await deleteStoredDraft(draft.id).catch(() => {});
        await restoreScheduledEntry(claimed).catch(() => {});
        throw error;
      }
      await removeScheduledFiles(entryId).catch(() => {});
      return draft;
    },

    /** Change the send time of a 'scheduled' or 'needs_confirm' entry. */
    async rescheduleScheduled({ id, sendAt, now = Date.now() } = {}) {
      const entryId = requireId(id, '定时任务 ID');
      const normalizedSendAt = normalizeSendAt(sendAt, { now });
      return rescheduleScheduledEntry(entryId, normalizedSendAt, now);
    },

    /**
     * Startup recovery: interrupted 'sending' entries become 'uncertain' and
     * overdue 'scheduled' entries become 'needs_confirm'. Nothing is sent.
     */
    async recoverScheduled({ now = Date.now() } = {}) {
      return recoverScheduledEntries(now);
    },

    /**
     * Single-flight pass over due scheduled entries. Returns how many entries
     * were claimed and attempted (successes and failures both count).
     */
    async processScheduledDue({ now = Date.now() } = {}) {
      if (scheduledProcessing) return scheduledProcessing;
      const current = processScheduledDueOnce(now).finally(() => {
        if (scheduledProcessing === current) scheduledProcessing = null;
      });
      scheduledProcessing = current;
      return current;
    },
  };
}

export { DEFAULT_PREFIX, MAX_ID_LENGTH, UNREAD_TTL, invalidateUnread, unreadCacheTtlMs };
