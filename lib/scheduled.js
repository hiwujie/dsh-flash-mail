// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin

/**
 * Scheduled-send queue storage. Entry metadata lives in
 * `FLASH_MAIL_HOME/data/scheduled.json` through the generic atomic JSON store;
 * attachment snapshots live under
 * `FLASH_MAIL_HOME/data/scheduled-attachments/<entryId>/<attachmentId>`.
 * Filesystem paths use generated ids only. State transitions are serialized
 * through the store's per-file queue so the scheduler, cancel and reschedule
 * paths never interleave.
 */
import { randomBytes } from 'node:crypto';
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { MailError } from './errors.js';
import { createJsonStore, dataDirectory } from './store.js';

const SCHEDULE_VERSION = 1;
const SAFE_ID = /^[A-Za-z0-9_-]{1,100}$/;
const MIN_LEAD_MS = 30 * 1000;
const MAX_AHEAD_MS = 365 * 24 * 60 * 60 * 1000;
const ERROR_LIMIT = 1000;

const SCHEDULE_STATUSES = new Set(['scheduled', 'sending', 'needs_confirm', 'uncertain', 'failed']);

const ISO_WITH_ZONE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|([+-])(\d{2}):(\d{2}))$/;

const RECOVERY_ERRORS = {
  sending: '上次发送过程中断，无法确认邮件是否已经发出；请核对已发送邮件，再取消到草稿或重新安排。',
  overdue: '定时发送时间已过但尚未发送，请确认后重新安排时间或取消到草稿。',
};

const scheduledStore = createJsonStore({
  name: 'scheduled',
  defaultValue: () => ({ version: SCHEDULE_VERSION, entries: [] }),
  validate: (value) =>
    Boolean(value) &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Array.isArray(value.entries),
});

function tempSuffix() {
  return `${process.pid}-${Date.now()}-${randomBytes(4).toString('hex')}`;
}

function scheduledRoot() {
  return join(dataDirectory(), 'scheduled-attachments');
}

function assertSafeId(id, label) {
  if (typeof id !== 'string' || !SAFE_ID.test(id)) {
    throw new MailError('MAIL_INVALID', `${label}无效`, { status: 400 });
  }
  return id;
}

function entryDirectory(entryId) {
  return join(scheduledRoot(), assertSafeId(entryId, '定时任务 ID'));
}

function snapshotFilePath(entryId, attachmentId) {
  return join(entryDirectory(entryId), assertSafeId(attachmentId, '附件 ID'));
}

function requireEntryId(value) {
  const id = typeof value === 'string' ? value.trim().slice(0, 100) : '';
  if (!id) throw new MailError('MAIL_INVALID', '缺少定时任务 ID', { status: 400 });
  return id;
}

function publicAttachment(attachment) {
  return {
    id: String(attachment?.id ?? ''),
    name: String(attachment?.name ?? 'attachment'),
    contentType: String(attachment?.contentType ?? 'application/octet-stream'),
    size: Number.isFinite(attachment?.size) && attachment.size > 0 ? attachment.size : 0,
  };
}

/** Normalize one stored entry into the public shape (fresh arrays/objects). */
function publicEntry(entry) {
  return {
    id: String(entry?.id ?? ''),
    accountId: String(entry?.accountId ?? ''),
    to: Array.isArray(entry?.to) ? entry.to.map(String) : [],
    cc: Array.isArray(entry?.cc) ? entry.cc.map(String) : [],
    bcc: Array.isArray(entry?.bcc) ? entry.bcc.map(String) : [],
    subject: String(entry?.subject ?? ''),
    text: String(entry?.text ?? ''),
    html: String(entry?.html ?? ''),
    attachments: (Array.isArray(entry?.attachments) ? entry.attachments : []).map(publicAttachment),
    inReplyTo: String(entry?.inReplyTo ?? ''),
    references: Array.isArray(entry?.references) ? entry.references.map(String) : [],
    sendAt: String(entry?.sendAt ?? ''),
    status: SCHEDULE_STATUSES.has(entry?.status) ? entry.status : 'failed',
    error: String(entry?.error ?? ''),
    createdAt: String(entry?.createdAt ?? ''),
    updatedAt: String(entry?.updatedAt ?? ''),
  };
}

function storedEntries(doc) {
  return Array.isArray(doc?.entries)
    ? doc.entries.filter(
        (entry) =>
          entry &&
          typeof entry === 'object' &&
          typeof entry.id === 'string' &&
          SAFE_ID.test(entry.id) &&
          SCHEDULE_STATUSES.has(entry.status),
      )
    : [];
}

function compareBySendAt(left, right) {
  const delta = Date.parse(left.sendAt) - Date.parse(right.sendAt);
  if (Number.isFinite(delta) && delta !== 0) return delta;
  return (
    String(left.createdAt).localeCompare(String(right.createdAt)) || String(left.id).localeCompare(String(right.id))
  );
}

/**
 * Validate a send time: ISO 8601 with an explicit timezone (Z or ±hh:mm),
 * at least 30 seconds ahead and at most one year ahead. Returns the normalized
 * UTC ISO string stored in the queue.
 */
export function normalizeSendAt(value, { now = Date.now() } = {}) {
  const raw = typeof value === 'string' ? value.trim() : '';
  const match = ISO_WITH_ZONE.exec(raw);
  if (!match) {
    throw new MailError('MAIL_INVALID', 'sendAt 必须是带时区的 ISO 8601 时间（Z 或 ±hh:mm）', { status: 400 });
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = match[6] === undefined ? 0 : Number(match[6]);
  const millisecond = match[7] === undefined ? 0 : Number(match[7].padEnd(3, '0').slice(0, 3));
  const zone = match[8];
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
    throw new MailError('MAIL_INVALID', 'sendAt 不是有效的日期时间', { status: 400 });
  }
  const local = Date.UTC(year, month - 1, day, hour, minute, second, millisecond);
  const check = new Date(local);
  if (
    !Number.isFinite(local) ||
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day ||
    check.getUTCHours() !== hour ||
    check.getUTCMinutes() !== minute ||
    check.getUTCSeconds() !== second
  ) {
    throw new MailError('MAIL_INVALID', 'sendAt 不是有效的日期时间', { status: 400 });
  }
  let offsetMs = 0;
  if (zone !== 'Z') {
    const offsetHours = Number(match[10]);
    const offsetMinutes = Number(match[11]);
    if (offsetHours > 23 || offsetMinutes > 59) {
      throw new MailError('MAIL_INVALID', 'sendAt 的时区偏移无效', { status: 400 });
    }
    offsetMs = (offsetHours * 60 + offsetMinutes) * 60 * 1000 * (match[9] === '+' ? 1 : -1);
  }
  const timestamp = local - offsetMs;
  if (timestamp - now < MIN_LEAD_MS) {
    throw new MailError('MAIL_INVALID', '定时发送时间必须至少在 30 秒之后', { status: 400 });
  }
  if (timestamp - now > MAX_AHEAD_MS) {
    throw new MailError('MAIL_INVALID', '定时发送时间不能超过一年', { status: 400 });
  }
  return new Date(timestamp).toISOString();
}

/** All queue entries, soonest send time first. */
export async function listScheduledEntries() {
  const doc = await scheduledStore.read();
  return storedEntries(doc).map(publicEntry).sort(compareBySendAt);
}

/** One entry by id; throws SCHEDULE_NOT_FOUND when absent. */
export async function getScheduledEntry(id) {
  const target = requireEntryId(id);
  const doc = await scheduledStore.read();
  const entry = storedEntries(doc).find((item) => item.id === target);
  if (!entry) throw new MailError('SCHEDULE_NOT_FOUND', '找不到指定的定时邮件', { status: 404 });
  return publicEntry(entry);
}

/** Append a new entry; the caller has already generated its id and snapshot files. */
export async function insertScheduledEntry(entry) {
  let saved = null;
  await scheduledStore.update((current) => {
    const entries = storedEntries(current).slice();
    saved = publicEntry(entry);
    if (entries.some((item) => item.id === saved.id)) {
      throw new MailError('MAIL_INVALID', '定时任务 ID 已存在', { status: 409 });
    }
    entries.push(saved);
    return { version: SCHEDULE_VERSION, entries };
  });
  return publicEntry(saved);
}

/** Atomically remove an entry and its snapshot files. Returns whether it existed. */
export async function removeScheduledEntry(id) {
  const target = requireEntryId(id);
  let removed = false;
  await scheduledStore.update((current) => {
    const entries = storedEntries(current);
    const next = entries.filter((entry) => entry.id !== target);
    if (next.length === entries.length) return undefined;
    removed = true;
    return { version: SCHEDULE_VERSION, entries: next };
  });
  if (removed) await removeScheduledFiles(target);
  return removed;
}

/** Delete the snapshot directory of one entry (all attachment files). */
export async function removeScheduledFiles(entryId) {
  await rm(entryDirectory(entryId), { recursive: true, force: true }).catch(() => {});
}

async function writeSnapshotFile(entryId, attachmentId, content) {
  const directory = entryDirectory(entryId);
  const target = snapshotFilePath(entryId, attachmentId);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await chmod(directory, 0o700).catch(() => {});
  const temporary = join(directory, `.${attachmentId}.${tempSuffix()}.tmp`);
  try {
    await writeFile(temporary, content, { mode: 0o600 });
    await chmod(temporary, 0o600).catch(() => {});
    await rename(temporary, target);
    await chmod(target, 0o600).catch(() => {});
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
}

/** Snapshot one attachment payload into the queue under safe generated ids. */
export async function writeScheduledAttachment(entryId, attachmentId, content) {
  const buffer = Buffer.isBuffer(content) ? content : Buffer.from(content ?? '');
  await writeSnapshotFile(entryId, attachmentId, buffer);
  return buffer;
}

/** Read a snapshot attachment buffer. */
export async function readScheduledAttachment(entryId, attachmentId) {
  const file = snapshotFilePath(entryId, attachmentId);
  try {
    return await readFile(file);
  } catch (error) {
    if (error.code === 'ENOENT') {
      throw new MailError('SCHEDULE_NOT_FOUND', '找不到定时邮件的附件', { status: 404 });
    }
    throw error;
  }
}

/**
 * Atomically claim one due entry for sending: 'scheduled' -> 'sending'.
 * Returns the claimed entry, or null when it is gone, already claimed, not
 * due, or no longer 'scheduled'.
 */
export async function claimScheduledForSend(id, now) {
  let claimed = null;
  await scheduledStore.update((current) => {
    const entries = storedEntries(current).slice();
    const index = entries.findIndex((entry) => entry.id === id);
    if (index < 0) return undefined;
    const entry = entries[index];
    if (entry.status !== 'scheduled') return undefined;
    if (!(Date.parse(entry.sendAt) <= now)) return undefined;
    claimed = { ...entry, status: 'sending', updatedAt: new Date(now).toISOString() };
    entries[index] = claimed;
    return { version: SCHEDULE_VERSION, entries };
  });
  return claimed ? publicEntry(claimed) : null;
}

/** Mark a claimed entry as failed; the entry and snapshot files are kept. */
export async function markScheduledFailed(id, error, now) {
  let updated = null;
  await scheduledStore.update((current) => {
    const entries = storedEntries(current).slice();
    const index = entries.findIndex((entry) => entry.id === id);
    if (index < 0) return undefined;
    const entry = entries[index];
    if (entry.status !== 'sending') return undefined;
    updated = {
      ...entry,
      status: 'failed',
      error: String(error ?? '').slice(0, ERROR_LIMIT),
      updatedAt: new Date(now).toISOString(),
    };
    entries[index] = updated;
    return { version: SCHEDULE_VERSION, entries };
  });
  return updated ? publicEntry(updated) : null;
}

/**
 * Atomically remove a non-sending entry for cancellation. Throws 409 while
 * 'sending', and SCHEDULE_NOT_FOUND when it is gone.
 */
export async function claimScheduledForCancel(id) {
  let claimed = null;
  await scheduledStore.update((current) => {
    const entries = storedEntries(current).slice();
    const index = entries.findIndex((entry) => entry.id === id);
    if (index < 0) throw new MailError('SCHEDULE_NOT_FOUND', '找不到指定的定时邮件', { status: 404 });
    const entry = entries[index];
    if (entry.status === 'sending') {
      throw new MailError('MAIL_INVALID', '定时邮件正在发送中，无法取消', { status: 409 });
    }
    claimed = entry;
    entries.splice(index, 1);
    return { version: SCHEDULE_VERSION, entries };
  });
  return publicEntry(claimed);
}

/** Put a claimed entry back (rollback when copying it back to a draft fails). */
export async function restoreScheduledEntry(entry) {
  if (!entry?.id) return false;
  let restored = false;
  await scheduledStore.update((current) => {
    const entries = storedEntries(current).slice();
    if (entries.some((item) => item.id === entry.id)) return undefined;
    entries.push(publicEntry(entry));
    restored = true;
    return { version: SCHEDULE_VERSION, entries };
  });
  return restored;
}

/** Change the send time of a 'scheduled' or 'needs_confirm' entry. */
export async function rescheduleScheduledEntry(id, sendAt, now) {
  let updated = null;
  await scheduledStore.update((current) => {
    const entries = storedEntries(current).slice();
    const index = entries.findIndex((entry) => entry.id === id);
    if (index < 0) throw new MailError('SCHEDULE_NOT_FOUND', '找不到指定的定时邮件', { status: 404 });
    const entry = entries[index];
    if (entry.status !== 'scheduled' && entry.status !== 'needs_confirm') {
      throw new MailError('MAIL_INVALID', '当前状态不允许改期', { status: 409 });
    }
    updated = { ...entry, sendAt, status: 'scheduled', error: '', updatedAt: new Date(now).toISOString() };
    entries[index] = updated;
    return { version: SCHEDULE_VERSION, entries };
  });
  return publicEntry(updated);
}

/**
 * Startup recovery: an interrupted 'sending' entry becomes 'uncertain', and a
 * 'scheduled' entry whose time has passed becomes 'needs_confirm'. Nothing is
 * sent here. Returns the number of entries changed.
 */
export async function recoverScheduledEntries(now = Date.now()) {
  let changed = 0;
  const stamp = new Date(now).toISOString();
  await scheduledStore.update((current) => {
    const entries = storedEntries(current).slice();
    let dirty = false;
    for (let index = 0; index < entries.length; index += 1) {
      const entry = entries[index];
      if (entry.status === 'sending') {
        entries[index] = { ...entry, status: 'uncertain', error: RECOVERY_ERRORS.sending, updatedAt: stamp };
        dirty = true;
        changed += 1;
      } else if (entry.status === 'scheduled' && Date.parse(entry.sendAt) <= now) {
        entries[index] = { ...entry, status: 'needs_confirm', error: RECOVERY_ERRORS.overdue, updatedAt: stamp };
        dirty = true;
        changed += 1;
      }
    }
    return dirty ? { version: SCHEDULE_VERSION, entries } : undefined;
  });
  return changed;
}

export { SCHEDULE_VERSION, SCHEDULE_STATUSES, MIN_LEAD_MS, MAX_AHEAD_MS };
