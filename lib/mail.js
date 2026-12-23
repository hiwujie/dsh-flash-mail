// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin
// Modified 2026-12-21: send options (bcc, attachments, reply threading) and messageId pass through.
// Modified 2026-12-22: folder management dispatch (IMAP only; EWS reports MAIL_UNSUPPORTED).
// Modified 2026-12-22: star toggle dispatch (IMAP only; EWS reports MAIL_UNSUPPORTED without a request).

/**
 * Unified mail service for Exchange/EWS and IMAP/SMTP accounts. The HTTP layer
 * and CLI dispatch by `account.provider`; both paths expose the same operations.
 */
import { ExchangeClient } from './ews.js';
import { MailError } from './errors.js';
import * as imap from './imap.js';
import * as pop3 from './pop3.js';
import { closeOAuthFlows, getOAuthAccessToken } from './oauth.js';

// EWS attachments are reused by the reader for inline images; the IMAP path
// keeps its own cache inside lib/imap.js.
const EWS_ATTACHMENT_CACHE = new Map();
const EWS_ATTACHMENT_TTL = 10 * 60 * 1000;
const EWS_ATTACHMENT_MAX_BYTES = 32 * 1024 * 1024;
let ewsCacheBytes = 0;

function ewsCacheGet(key) {
  const hit = EWS_ATTACHMENT_CACHE.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > EWS_ATTACHMENT_TTL) {
    EWS_ATTACHMENT_CACHE.delete(key);
    ewsCacheBytes -= hit.file.content.length;
    return null;
  }
  return hit.file;
}

function ewsCacheSet(key, file) {
  if (!file?.content || file.content.length > 8 * 1024 * 1024) return;
  while (ewsCacheBytes + file.content.length > EWS_ATTACHMENT_MAX_BYTES && EWS_ATTACHMENT_CACHE.size) {
    const [oldestKey, oldest] = EWS_ATTACHMENT_CACHE.entries().next().value;
    EWS_ATTACHMENT_CACHE.delete(oldestKey);
    ewsCacheBytes -= oldest.file.content.length;
  }
  EWS_ATTACHMENT_CACHE.set(key, { file, at: Date.now() });
  ewsCacheBytes += file.content.length;
}

function isEws(account) {
  return account?.provider === 'exchange' || account?.kind === 'ews';
}

function isPop3(account) {
  return account?.receiveProtocol === 'pop3';
}

/** Attach a freshly-refreshed OAuth access token for IMAP/SMTP XOAUTH2 only. */
async function withMailAuth(account) {
  if (account?.authKind !== 'oauth2') return account;
  const oauthAccessToken = await getOAuthAccessToken(account);
  return { ...account, oauthAccessToken };
}

function ewsClient(account) {
  return new ExchangeClient({
    endpoint: account.endpoint,
    username: account.username,
    password: account.password,
    domain: account.domain,
    insecureTls: Boolean(account.insecureTls),
  });
}

// EWS message ids are opaque strings without an account component. Wrap them
// so an id from one account cannot be replayed against another while switching.
function encodeEwsId(accountId, id) {
  return `ews:${Buffer.from(JSON.stringify({ a: accountId, i: id })).toString('base64url')}`;
}

function decodeEwsId(account, id) {
  const token = String(id || '');
  if (!token.startsWith('ews:')) throw new MailError('MAIL_INVALID', '邮件 ID 无效', { status: 400 });
  let parsed;
  try {
    parsed = JSON.parse(Buffer.from(token.slice(4), 'base64url').toString('utf8'));
  } catch {
    throw new MailError('MAIL_INVALID', '邮件 ID 无效', { status: 400 });
  }
  if (!parsed || typeof parsed !== 'object' || typeof parsed.i !== 'string' || !parsed.i) {
    throw new MailError('MAIL_INVALID', '邮件 ID 无效', { status: 400 });
  }
  if (parsed.a !== account.id) throw new MailError('MESSAGE_NOT_FOUND', '邮件不属于当前邮箱', { status: 404 });
  return parsed.i;
}

export async function status(account) {
  if (isEws(account)) return ewsClient(account).verify();
  if (isPop3(account)) return pop3.status(account);
  account = await withMailAuth(account);
  return imap.status(account);
}

export async function verifyAccount(account) {
  if (isEws(account)) {
    const folder = await ewsClient(account).verify();
    return { folder, smtp: null };
  }
  if (isPop3(account)) return pop3.verifyAccount(account);
  account = await withMailAuth(account);
  return imap.verifyAccount(account);
}

export async function listMessages(account, options = {}) {
  if (isEws(account)) {
    const result = await ewsClient(account).listMessages(options);
    return {
      ...result,
      items: (result.items || []).map((item) => ({ ...item, id: encodeEwsId(account.id, item.id) })),
    };
  }
  if (isPop3(account)) return pop3.listMessages(account, options);
  account = await withMailAuth(account);
  return imap.listMessages(account, options);
}

export async function listFolders(account) {
  if (isEws(account)) return ewsClient(account).listFolders();
  if (isPop3(account)) return pop3.listFolders(account);
  account = await withMailAuth(account);
  return imap.listFolders(account);
}

export async function createFolder(account, options = {}) {
  if (isEws(account)) return ewsClient(account).createFolder(options);
  if (isPop3(account)) return pop3.createFolder(account, options);
  account = await withMailAuth(account);
  return imap.createFolder(account, options);
}

export async function renameFolder(account, options = {}) {
  if (isEws(account)) return ewsClient(account).renameFolder(options);
  if (isPop3(account)) return pop3.renameFolder(account, options);
  account = await withMailAuth(account);
  return imap.renameFolder(account, options);
}

export async function deleteFolder(account, options = {}) {
  if (isEws(account)) return ewsClient(account).deleteFolder(options);
  if (isPop3(account)) return pop3.deleteFolder(account, options);
  account = await withMailAuth(account);
  return imap.deleteFolder(account, options);
}

export async function emptyFolder(account, options = {}) {
  if (isEws(account)) return ewsClient(account).emptyFolder(options);
  if (isPop3(account)) return pop3.emptyFolder(account, options);
  account = await withMailAuth(account);
  return imap.emptyFolder(account, options);
}

export async function getMessage(account, id, options = {}) {
  if (isEws(account)) {
    const rawId = decodeEwsId(account, id);
    const message = await ewsClient(account).getMessage(rawId, options);
    return { ...message, id };
  }
  if (isPop3(account)) return pop3.getMessage(account, id, options);
  account = await withMailAuth(account);
  return imap.getMessage(account, id, options);
}

export async function getAttachment(account, id, attachmentId) {
  if (isEws(account)) {
    const rawId = decodeEwsId(account, id);
    const cacheKey = `${account.id}:${rawId}:${attachmentId}`;
    const cached = ewsCacheGet(cacheKey);
    if (cached) return cached;
    const file = await ewsClient(account).getAttachment(rawId, attachmentId);
    ewsCacheSet(cacheKey, file);
    return file;
  }
  if (isPop3(account)) return pop3.getAttachment(account, id, attachmentId);
  account = await withMailAuth(account);
  return imap.getAttachment(account, id, attachmentId);
}

export async function markRead(account, id, isRead = true) {
  if (isEws(account)) return ewsClient(account).markRead(decodeEwsId(account, id), isRead);
  if (isPop3(account)) return pop3.markRead(account, id, isRead);
  account = await withMailAuth(account);
  return imap.markRead(account, id, isRead);
}

export async function setStarred(account, id, starred = true) {
  if (isEws(account)) return ewsClient(account).setStarred();
  if (isPop3(account)) return pop3.setStarred(account, id, starred);
  account = await withMailAuth(account);
  return imap.setStarred(account, id, Boolean(starred));
}

export async function deleteMessage(account, id, options = {}) {
  if (isEws(account)) return ewsClient(account).deleteMessage(decodeEwsId(account, id), options);
  if (isPop3(account)) return pop3.deleteMessage(account, id, options);
  account = await withMailAuth(account);
  return imap.deleteMessage(account, id, options);
}

export async function moveMessage(account, id, options = {}) {
  if (isEws(account)) {
    const result = await ewsClient(account).moveMessage(decodeEwsId(account, id), options);
    return { ...result, id: result.rawId ? encodeEwsId(account.id, result.rawId) : '' };
  }
  if (isPop3(account)) return pop3.moveMessage(account, id, options);
  account = await withMailAuth(account);
  return imap.moveMessage(account, id, options);
}

export async function emptyTrash(account) {
  if (isEws(account)) return ewsClient(account).emptyTrash();
  if (isPop3(account)) return pop3.emptyTrash(account);
  account = await withMailAuth(account);
  return imap.emptyTrash(account);
}

export async function sendMessage(account, options = {}) {
  if (isEws(account)) {
    await ewsClient(account).sendMessage(options);
    const count = (value) => (Array.isArray(value) ? value.length : 0);
    return { accepted: count(options.to) + count(options.cc) + count(options.bcc), messageId: '' };
  }
  account = await withMailAuth(account);
  return imap.sendMessage(account, options);
}

export function clearMessageCache() {
  EWS_ATTACHMENT_CACHE.clear();
  ewsCacheBytes = 0;
  imap.clearMessageCache();
}

export async function closeConnections() {
  closeOAuthFlows();
  await imap.closeConnections();
}

export { encodeEwsId, decodeEwsId, isEws, isPop3 };
