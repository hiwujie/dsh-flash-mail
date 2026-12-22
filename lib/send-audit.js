// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin

/**
 * Local outgoing-mail audit log. Every send attempt starts as a
 * `status: 'sending'` entry that is persisted BEFORE the transport is called
 * and is then updated to `sent` or `failed` with its result. An entry left in
 * `sending` means the process stopped mid-send — a useful audit signal.
 *
 * The log stores metadata only: account id/email, recipients, subject,
 * attachment names/types/sizes, threading id, source, status, result message
 * id and a plain error string. Passwords, auth codes, mail bodies, HTML and
 * attachment bytes are never copied here; callers pass only the fields they
 * want recorded and `beginSend` whitelists them again.
 */
import { randomUUID } from 'node:crypto';
import { createJsonStore } from './store.js';

const SEND_AUDIT_VERSION = 1;
const MAX_SEND_AUDIT_ENTRIES = 5000;
const DEFAULT_SEND_AUDIT_LIMIT = 100;
const SAFE_ID = /^[A-Za-z0-9_-]{1,100}$/;
const SOURCES = new Set(['direct', 'draft', 'scheduled']);
const STATUSES = new Set(['sending', 'sent', 'failed']);
const FIELD_LIMIT = 500;
const ERROR_LIMIT = 1000;
const MESSAGE_ID_LIMIT = 1000;
const ATTACHMENT_NAME_LIMIT = 200;

const auditStore = createJsonStore({
  name: 'send-audit',
  defaultValue: () => ({ version: SEND_AUDIT_VERSION, entries: [] }),
  validate: (value) =>
    Boolean(value) &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Array.isArray(value.entries),
});

function cleanString(value, maximum) {
  return String(value ?? '').slice(0, maximum);
}

function cleanList(value) {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => String(item ?? '').trim().slice(0, FIELD_LIMIT))
    .filter(Boolean)
    .slice(0, 200);
}

/** Reduce any attachment input to metadata; content bytes are never read into the entry. */
function attachmentMeta(item) {
  if (!item || typeof item !== 'object') return null;
  const name =
    cleanString(item.name ?? item.filename ?? 'attachment', ATTACHMENT_NAME_LIMIT)
      .replace(/[\r\n]+/g, ' ')
      .trim() || 'attachment';
  const contentType =
    cleanString(item.contentType ?? 'application/octet-stream', 100)
      .split(';')[0]
      .trim() || 'application/octet-stream';
  let size = Number(item.size);
  if (!Number.isFinite(size) || size < 0) {
    const content = item.content;
    size = Buffer.isBuffer(content) ? content.length : typeof content?.length === 'number' ? content.length : 0;
  }
  return { name, contentType, size: Math.trunc(size) };
}

function cleanAttachments(value) {
  if (!Array.isArray(value)) return [];
  return value.map(attachmentMeta).filter(Boolean).slice(0, 200);
}

function publicEntry(entry) {
  const source = SOURCES.has(entry?.source) ? entry.source : 'direct';
  const status = STATUSES.has(entry?.status) ? entry.status : 'sending';
  const accepted = Number(entry?.accepted);
  return {
    id: String(entry?.id ?? ''),
    startedAt: cleanString(entry?.startedAt, FIELD_LIMIT),
    finishedAt: cleanString(entry?.finishedAt, FIELD_LIMIT),
    accountId: cleanString(entry?.accountId, 200),
    accountEmail: cleanString(entry?.accountEmail, FIELD_LIMIT),
    to: cleanList(entry?.to),
    cc: cleanList(entry?.cc),
    bcc: cleanList(entry?.bcc),
    subject: cleanString(entry?.subject, FIELD_LIMIT),
    attachments: cleanAttachments(entry?.attachments),
    inReplyTo: cleanString(entry?.inReplyTo, FIELD_LIMIT),
    source,
    status,
    messageId: cleanString(entry?.messageId, MESSAGE_ID_LIMIT),
    accepted: Number.isFinite(accepted) && accepted > 0 ? Math.trunc(accepted) : 0,
    error: status === 'failed' ? cleanString(entry?.error, ERROR_LIMIT) : '',
  };
}

function storedEntries(doc) {
  return Array.isArray(doc?.entries)
    ? doc.entries.filter((entry) => entry && typeof entry === 'object' && typeof entry.id === 'string' && SAFE_ID.test(entry.id))
    : [];
}

function errorText(error) {
  if (error && typeof error === 'object' && typeof error.message === 'string') return error.message;
  return String(error ?? '');
}

/**
 * Append a `sending` entry and persist it before the transport is called.
 * Resolves the new public entry (metadata only).
 */
export async function beginSend({
  accountId = '',
  accountEmail = '',
  to,
  cc,
  bcc,
  subject = '',
  attachments,
  inReplyTo = '',
  source = 'direct',
  now = Date.now(),
} = {}) {
  const entry = publicEntry({
    id: randomUUID(),
    startedAt: new Date(now).toISOString(),
    finishedAt: '',
    accountId,
    accountEmail,
    to,
    cc,
    bcc,
    subject,
    attachments,
    inReplyTo,
    source,
    status: 'sending',
    messageId: '',
    accepted: 0,
    error: '',
  });
  await auditStore.update((current) => {
    const entries = storedEntries(current).slice();
    entries.push(entry);
    if (entries.length > MAX_SEND_AUDIT_ENTRIES) {
      // Keep the newest entries by start time; stable sorting keeps append
      // order for entries started in the same millisecond.
      entries.sort((left, right) => String(left.startedAt).localeCompare(String(right.startedAt)));
      entries.splice(0, entries.length - MAX_SEND_AUDIT_ENTRIES);
    }
    return { version: SEND_AUDIT_VERSION, entries };
  });
  return publicEntry(entry);
}

/**
 * Update one `sending` entry after the transport attempt. Only the first
 * finish wins (a finished entry is returned unchanged); unknown ids resolve
 * null. `error` is a plain message string, never an error object with extra
 * fields, and is only kept for failed sends.
 */
export async function finishSend(id, { status = 'sent', messageId = '', accepted = 0, error = '', now = Date.now() } = {}) {
  const target = typeof id === 'string' ? id.trim() : '';
  if (!target) return null;
  let updated = null;
  await auditStore.update((current) => {
    const entries = storedEntries(current).slice();
    const index = entries.findIndex((entry) => entry.id === target);
    if (index < 0) return undefined;
    const existing = entries[index];
    if (existing.status !== 'sending') {
      updated = existing;
      return undefined;
    }
    const failed = status === 'failed';
    updated = publicEntry({
      ...existing,
      status: failed ? 'failed' : 'sent',
      finishedAt: new Date(now).toISOString(),
      messageId: failed ? '' : cleanString(messageId, MESSAGE_ID_LIMIT),
      accepted: failed ? 0 : accepted,
      error: failed ? cleanString(errorText(error), ERROR_LIMIT) : '',
    });
    entries[index] = updated;
    return { version: SEND_AUDIT_VERSION, entries };
  });
  return updated ? publicEntry(updated) : null;
}

/** One audit entry by id, or null. */
export async function getSendAudit(id) {
  const target = typeof id === 'string' ? id.trim() : '';
  if (!target) return null;
  const doc = await auditStore.read();
  const entry = storedEntries(doc).find((item) => item.id === target);
  return entry ? publicEntry(entry) : null;
}

/** Audit entries newest first, optionally limited (0 returns none). */
export async function listSendAudit({ limit = MAX_SEND_AUDIT_ENTRIES } = {}) {
  const requested = Number(limit);
  const maximum = Number.isFinite(requested) && requested >= 0 ? Math.min(Math.trunc(requested), MAX_SEND_AUDIT_ENTRIES) : MAX_SEND_AUDIT_ENTRIES;
  if (maximum === 0) return [];
  const doc = await auditStore.read();
  return storedEntries(doc)
    .map((entry, index) => ({ entry: publicEntry(entry), index }))
    .sort(
      (left, right) =>
        String(right.entry.startedAt).localeCompare(String(left.entry.startedAt)) || right.index - left.index,
    )
    .slice(0, maximum)
    .map((item) => item.entry);
}

export { SEND_AUDIT_VERSION, MAX_SEND_AUDIT_ENTRIES, DEFAULT_SEND_AUDIT_LIMIT };
