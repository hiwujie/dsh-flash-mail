// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin

/**
 * Local drafts. Metadata lives in `FLASH_MAIL_HOME/data/drafts.json` through
 * the generic atomic JSON store; attachment bytes live under
 * `FLASH_MAIL_HOME/data/draft-attachments/<draftId>/<attachmentId>`. Document
 * ids and attachment ids are generated here and are the only values used to
 * build filesystem paths; user-supplied names are metadata only.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { MailError } from './errors.js';
import { createJsonStore, dataDirectory } from './store.js';

const DRAFT_VERSION = 1;
const DRAFT_LIMITS = Object.freeze({
  textBytes: 2 * 1024 * 1024,
  htmlBytes: 2 * 1024 * 1024,
  attachments: 20,
  attachmentBytes: 25 * 1024 * 1024,
  totalAttachmentBytes: 25 * 1024 * 1024,
  fileNameLength: 180,
  addresses: 50,
  subjectLength: 500,
  previewLength: 200,
  referenceLength: 1000,
  references: 50,
});

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SAFE_ID = /^[A-Za-z0-9_-]{1,100}$/;

const draftsStore = createJsonStore({
  name: 'drafts',
  defaultValue: () => ({ version: DRAFT_VERSION, drafts: [] }),
  validate: (value) =>
    Boolean(value) &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Array.isArray(value.drafts),
});

function tempSuffix() {
  return `${process.pid}-${Date.now()}-${randomBytes(4).toString('hex')}`;
}

function attachmentsRoot() {
  return join(dataDirectory(), 'draft-attachments');
}

function assertSafeId(id, label) {
  if (typeof id !== 'string' || !SAFE_ID.test(id)) {
    throw new MailError('MAIL_INVALID', `${label}无效`, { status: 400 });
  }
  return id;
}

function draftDirectory(draftId) {
  return join(attachmentsRoot(), assertSafeId(draftId, '草稿 ID'));
}

function attachmentFilePath(draftId, attachmentId) {
  return join(draftDirectory(draftId), assertSafeId(attachmentId, '附件 ID'));
}

function requireDraftId(value) {
  const id = typeof value === 'string' ? value.trim().slice(0, 100) : '';
  if (!id) throw new MailError('MAIL_INVALID', '缺少草稿 ID', { status: 400 });
  return id;
}

/** Strip line breaks and path separators from a display filename, cap its length. */
export function sanitizeAttachmentName(value) {
  const cleaned = String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/[\\/]+/g, '_')
    .replace(/^\.+/, '')
    .trim()
    .slice(0, DRAFT_LIMITS.fileNameLength)
    .trim();
  return cleaned || 'attachment';
}

/** Keep only a bare `type/subtype` MIME value; everything else is binary. */
export function sanitizeContentType(value) {
  const base = String(value ?? '').split(';')[0].trim();
  return /^[\w.+-]+\/[\w.+-]+$/.test(base) ? base : 'application/octet-stream';
}

/** Addresses accept an array or a comma/semicolon/whitespace separated string. */
export function parseDraftAddresses(value) {
  const list = Array.isArray(value) ? value : String(value ?? '').split(/[,，;；\s]+/);
  const seen = new Set();
  const result = [];
  for (const item of list) {
    const address = String(item ?? '').trim();
    if (!address || !EMAIL_PATTERN.test(address)) continue;
    const key = address.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(address);
    if (result.length >= DRAFT_LIMITS.addresses) break;
  }
  return result;
}

function parseReferences(value) {
  const list = Array.isArray(value) ? value : String(value ?? '').split(/[\s,]+/);
  const result = [];
  for (const item of list) {
    const reference = String(item ?? '').trim().slice(0, DRAFT_LIMITS.referenceLength);
    if (!reference) continue;
    result.push(reference);
    if (result.length >= DRAFT_LIMITS.references) break;
  }
  return result;
}

function parseBody(value, limit, label) {
  const body = String(value ?? '');
  if (Buffer.byteLength(body, 'utf8') > limit) {
    throw new MailError('MAIL_INVALID', `${label}超出大小限制（最大 2 MiB）`, { status: 400 });
  }
  return body;
}

function htmlToPreview(html) {
  return String(html ?? '')
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<\/?[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

function publicAttachment(attachment) {
  return {
    id: String(attachment?.id ?? ''),
    name: String(attachment?.name ?? 'attachment'),
    contentType: String(attachment?.contentType ?? 'application/octet-stream'),
    size: Number.isFinite(attachment?.size) && attachment.size > 0 ? attachment.size : 0,
  };
}

function publicDraft(draft) {
  return {
    id: String(draft?.id ?? ''),
    accountId: String(draft?.accountId ?? ''),
    to: Array.isArray(draft?.to) ? draft.to.slice() : [],
    cc: Array.isArray(draft?.cc) ? draft.cc.slice() : [],
    bcc: Array.isArray(draft?.bcc) ? draft.bcc.slice() : [],
    subject: String(draft?.subject ?? ''),
    text: String(draft?.text ?? ''),
    html: String(draft?.html ?? ''),
    attachments: (Array.isArray(draft?.attachments) ? draft.attachments : []).map(publicAttachment),
    inReplyTo: String(draft?.inReplyTo ?? ''),
    references: Array.isArray(draft?.references) ? draft.references.map(String) : [],
    ...(draft?.separate ? { separate: true } : {}),
    createdAt: String(draft?.createdAt ?? ''),
    updatedAt: String(draft?.updatedAt ?? ''),
  };
}

function draftSummary(draft) {
  const base = publicDraft(draft);
  const preview = (base.text.trim() || htmlToPreview(base.html))
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, DRAFT_LIMITS.previewLength);
  return {
    id: base.id,
    accountId: base.accountId,
    to: base.to,
    cc: base.cc,
    bcc: base.bcc,
    subject: base.subject,
    preview,
    attachments: base.attachments,
    ...(base.separate ? { separate: true } : {}),
    createdAt: base.createdAt,
    updatedAt: base.updatedAt,
  };
}

function storedDrafts(doc) {
  return Array.isArray(doc?.drafts)
    ? doc.drafts.filter((draft) => draft && typeof draft === 'object' && typeof draft.id === 'string' && SAFE_ID.test(draft.id))
    : [];
}

function findStoredDraft(doc, id) {
  return storedDrafts(doc).find((draft) => draft.id === id) || null;
}

/** Draft summaries, newest update first; `accountId` optionally filters one mailbox. */
export async function listDrafts({ accountId = '' } = {}) {
  const doc = await draftsStore.read();
  const wanted = String(accountId ?? '');
  return storedDrafts(doc)
    .filter((draft) => !wanted || draft.accountId === wanted)
    .map(draftSummary)
    .sort(
      (left, right) =>
        String(right.updatedAt).localeCompare(String(left.updatedAt)) ||
        String(right.createdAt).localeCompare(String(left.createdAt)) ||
        left.id.localeCompare(right.id),
    );
}

/** Full draft by id; throws DRAFT_NOT_FOUND when it no longer exists. */
export async function getDraft(id) {
  const target = requireDraftId(id);
  const doc = await draftsStore.read();
  const draft = findStoredDraft(doc, target);
  if (!draft) throw new MailError('DRAFT_NOT_FOUND', '找不到指定的草稿', { status: 404 });
  return publicDraft(draft);
}

/**
 * Create or update a draft. `accountId` only applies on create; an update
 * always keeps the stored account. Omitted fields keep their stored values.
 */
export async function saveDraft(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new MailError('MAIL_INVALID', '草稿参数无效', { status: 400 });
  }
  const rawId = typeof input.id === 'string' ? input.id.trim().slice(0, 100) : '';
  if (rawId && !SAFE_ID.test(rawId)) throw new MailError('MAIL_INVALID', '草稿 ID 无效', { status: 400 });

  const provided = {};
  if ('to' in input) provided.to = parseDraftAddresses(input.to);
  if ('cc' in input) provided.cc = parseDraftAddresses(input.cc);
  if ('bcc' in input) provided.bcc = parseDraftAddresses(input.bcc);
  if ('subject' in input) provided.subject = String(input.subject ?? '').slice(0, DRAFT_LIMITS.subjectLength);
  if ('text' in input) provided.text = parseBody(input.text, DRAFT_LIMITS.textBytes, '草稿正文');
  if ('html' in input) provided.html = parseBody(input.html, DRAFT_LIMITS.htmlBytes, '草稿 HTML 正文');
  if ('inReplyTo' in input) provided.inReplyTo = String(input.inReplyTo ?? '').trim().slice(0, DRAFT_LIMITS.referenceLength);
  if ('references' in input) provided.references = parseReferences(input.references);
  if ('separate' in input) provided.separate = Boolean(input.separate);
  const accountId = typeof input.accountId === 'string' ? input.accountId.trim().slice(0, 100) : '';

  const now = new Date().toISOString();
  let saved = null;
  await draftsStore.update((current) => {
    const drafts = storedDrafts(current).slice();
    if (rawId) {
      const index = drafts.findIndex((draft) => draft.id === rawId);
      if (index < 0) throw new MailError('DRAFT_NOT_FOUND', '找不到指定的草稿', { status: 404 });
      const existing = drafts[index];
      saved = {
        ...existing,
        ...provided,
        id: existing.id,
        accountId: existing.accountId || '',
        attachments: Array.isArray(existing.attachments) ? existing.attachments : [],
        createdAt: existing.createdAt || now,
        updatedAt: now,
      };
      drafts[index] = saved;
    } else {
      saved = {
        id: randomUUID(),
        accountId,
        to: [],
        cc: [],
        bcc: [],
        subject: '',
        text: '',
        html: '',
        attachments: [],
        inReplyTo: '',
        references: [],
        ...provided,
        createdAt: now,
        updatedAt: now,
      };
      drafts.push(saved);
    }
    return { version: DRAFT_VERSION, drafts };
  });
  return publicDraft(saved);
}

/** Delete a draft and its attachment directory. Resolves whether a draft was removed. */
export async function deleteDraft(id) {
  const target = requireDraftId(id);
  let removed = false;
  await draftsStore.update((current) => {
    const drafts = storedDrafts(current);
    const next = drafts.filter((draft) => draft.id !== target);
    if (next.length === drafts.length) return undefined;
    removed = true;
    return { version: DRAFT_VERSION, drafts: next };
  });
  if (removed) {
    await rm(draftDirectory(target), { recursive: true, force: true }).catch(() => {});
  }
  return removed;
}

async function writeAttachmentFile(draftId, attachmentId, content) {
  const directory = draftDirectory(draftId);
  const target = attachmentFilePath(draftId, attachmentId);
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

/**
 * Store one attachment, creating the draft first when `id` is omitted/empty.
 * The bytes are written before the JSON record is updated; a failed update
 * removes the new file so no unreferenced payload is left behind.
 */
export async function addDraftAttachment({ id = '', accountId = '', name = '', contentType = '', content } = {}) {
  if (!(content instanceof Uint8Array)) {
    throw new MailError('MAIL_INVALID', '附件内容无效', { status: 400 });
  }
  const buffer = Buffer.isBuffer(content) ? content : Buffer.from(content);
  if (buffer.length > DRAFT_LIMITS.attachmentBytes) {
    throw new MailError('PAYLOAD_TOO_LARGE', '附件过大（最大 25 MiB）', { status: 413 });
  }
  const requestedId = typeof id === 'string' ? id.trim().slice(0, 100) : '';
  if (requestedId && !SAFE_ID.test(requestedId)) throw new MailError('MAIL_INVALID', '草稿 ID 无效', { status: 400 });
  const attachment = {
    id: randomUUID(),
    name: sanitizeAttachmentName(name),
    contentType: sanitizeContentType(contentType),
    size: buffer.length,
  };

  // Fail fast before writing bytes when the target is known to be missing or full.
  if (requestedId) {
    const existing = findStoredDraft(await draftsStore.read(), requestedId);
    if (!existing) throw new MailError('DRAFT_NOT_FOUND', '找不到指定的草稿', { status: 404 });
    assertCanAdd(existing, buffer.length);
  }

  const draftId = requestedId || randomUUID();
  const now = new Date().toISOString();
  await writeAttachmentFile(draftId, attachment.id, buffer);
  let saved = null;
  try {
    await draftsStore.update((current) => {
      const drafts = storedDrafts(current).slice();
      if (requestedId) {
        const index = drafts.findIndex((draft) => draft.id === requestedId);
        if (index < 0) throw new MailError('DRAFT_NOT_FOUND', '找不到指定的草稿', { status: 404 });
        const existing = drafts[index];
        assertCanAdd(existing, buffer.length);
        saved = {
          ...existing,
          attachments: [...(Array.isArray(existing.attachments) ? existing.attachments : []), attachment],
          updatedAt: now,
        };
        drafts[index] = saved;
      } else {
        saved = {
          id: draftId,
          accountId: typeof accountId === 'string' ? accountId.trim().slice(0, 100) : '',
          to: [],
          cc: [],
          bcc: [],
          subject: '',
          text: '',
          html: '',
          attachments: [attachment],
          inReplyTo: '',
          references: [],
          createdAt: now,
          updatedAt: now,
        };
        drafts.push(saved);
      }
      return { version: DRAFT_VERSION, drafts };
    });
  } catch (error) {
    await rm(attachmentFilePath(draftId, attachment.id), { force: true }).catch(() => {});
    if (!requestedId) await rm(draftDirectory(draftId), { recursive: true, force: true }).catch(() => {});
    throw error;
  }
  return { draft: publicDraft(saved), attachment: publicAttachment(attachment) };
}

function assertCanAdd(draft, incomingBytes) {
  const attachments = Array.isArray(draft?.attachments) ? draft.attachments : [];
  if (attachments.length >= DRAFT_LIMITS.attachments) {
    throw new MailError('MAIL_INVALID', `附件数量已达上限（最多 ${DRAFT_LIMITS.attachments} 个）`, { status: 400 });
  }
  const total = attachments.reduce((sum, item) => sum + (Number.isFinite(item?.size) && item.size > 0 ? item.size : 0), 0);
  if (total + incomingBytes > DRAFT_LIMITS.totalAttachmentBytes) {
    throw new MailError('PAYLOAD_TOO_LARGE', '草稿附件总大小超出限制（最大 25 MiB）', { status: 413 });
  }
}

/** Remove one attachment from a draft and delete its file. Missing ids are a no-op. */
export async function removeDraftAttachment({ id, attachmentId } = {}) {
  const target = requireDraftId(id);
  const wanted = typeof attachmentId === 'string' ? attachmentId.trim() : '';
  if (!wanted) throw new MailError('MAIL_INVALID', '缺少附件 ID', { status: 400 });
  let removed = false;
  let saved = null;
  await draftsStore.update((current) => {
    const drafts = storedDrafts(current).slice();
    const index = drafts.findIndex((draft) => draft.id === target);
    if (index < 0) throw new MailError('DRAFT_NOT_FOUND', '找不到指定的草稿', { status: 404 });
    const existing = drafts[index];
    const attachments = Array.isArray(existing.attachments) ? existing.attachments : [];
    const nextAttachments = attachments.filter((item) => item?.id !== wanted);
    if (nextAttachments.length === attachments.length) {
      saved = existing;
      return undefined;
    }
    removed = true;
    saved = { ...existing, attachments: nextAttachments, updatedAt: new Date().toISOString() };
    drafts[index] = saved;
    return { version: DRAFT_VERSION, drafts };
  });
  if (removed && SAFE_ID.test(wanted)) {
    await rm(attachmentFilePath(target, wanted), { force: true }).catch(() => {});
  }
  return publicDraft(saved);
}

/** Read the bytes of one stored attachment; paths come only from safe stored ids. */
export async function readDraftAttachment(draftId, attachmentId) {
  const file = attachmentFilePath(draftId, attachmentId);
  try {
    return await readFile(file);
  } catch (error) {
    if (error.code === 'ENOENT') {
      throw new MailError('DRAFT_NOT_FOUND', '找不到指定的草稿附件', { status: 404 });
    }
    throw error;
  }
}

export { DRAFT_VERSION, DRAFT_LIMITS };
