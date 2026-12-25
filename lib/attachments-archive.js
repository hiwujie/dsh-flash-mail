// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin

/**
 * Bounded, read-only ZIP creation for the visible attachments of one message.
 * Attachment names are metadata from the sender, so they are flattened and
 * made safe before they become archive entry names.
 */
import { ZipFile } from 'yazl';
import { MailError } from './errors.js';

export const ATTACHMENT_ARCHIVE_LIMITS = Object.freeze({
  maxEntries: 200,
  maxRawBytes: 100 * 1024 * 1024,
  maxArchiveBytes: 110 * 1024 * 1024,
  maxConcurrent: 2,
});

const ENTRY_NAME_BYTES = 160;
const SUBJECT_NAME_BYTES = 80;
// A fixed DOS timestamp avoids leaking when the archive was created. Passing a
// local 1980 date with forceDosTimestamp keeps the bytes independent of the TZ.
const FIXED_ZIP_MTIME = new Date(1980, 0, 1, 0, 0, 0);
const STORED_EXTENSIONS = new Set([
  '7z', 'aac', 'avi', 'bz2', 'docx', 'flac', 'gif', 'gz', 'heic', 'jpeg', 'jpg',
  'm4a', 'mkv', 'mov', 'mp3', 'mp4', 'odp', 'ods', 'odt', 'ogg', 'pdf', 'png',
  'pptx', 'rar', 'tgz', 'webm', 'webp', 'xlsx', 'xz', 'zip',
]);
const STORED_MIME = /^(?:audio|image|video)\/|(?:gzip|zip|pdf|msword|officedocument|opendocument|rar|7z|x-xz|bzip)/i;

function archiveTooLarge(message) {
  return new MailError('ATTACHMENT_ARCHIVE_TOO_LARGE', message, { status: 413 });
}

function abortError() {
  const error = new Error('Attachment archive was cancelled');
  error.name = 'AbortError';
  return error;
}

function fitUtf8(value, maxBytes) {
  if (Buffer.byteLength(value) <= maxBytes) return value;
  let result = '';
  let bytes = 0;
  for (const character of value) {
    const length = Buffer.byteLength(character);
    if (bytes + length > maxBytes) break;
    result += character;
    bytes += length;
  }
  return result;
}

function cleanName(value, maxBytes) {
  let name = String(value ?? '').toWellFormed().normalize('NFC');
  // Controls and bidi overrides can disguise an extension or change how a
  // following path separator is displayed. Separators and Windows-special
  // characters are neutralized rather than interpreted as directories.
  name = name
    .replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '_')
    .replace(/[<>:"/\\|?*]/g, '_')
    .trim()
    .replace(/[ .]+$/g, '');
  if (!name || name === '.' || name === '..') return '';
  if (/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])$/i.test(name.split('.')[0].replace(/[ .]+$/g, ''))) name = `_${name}`;
  if (Buffer.byteLength(name) <= maxBytes) return name;
  const dot = name.lastIndexOf('.');
  const extension = dot > 0 ? name.slice(dot) : '';
  const safeExtension = Buffer.byteLength(extension) <= 24 ? extension : '';
  const base = safeExtension ? name.slice(0, dot) : name;
  const room = Math.max(1, maxBytes - Buffer.byteLength(safeExtension));
  return `${fitUtf8(base, room).replace(/[ .]+$/g, '') || '_'}${safeExtension}`;
}

/** A flat, extractable archive entry name; the original attachment name is untouched. */
export function safeArchiveEntryName(name, index = 0, maxBytes = ENTRY_NAME_BYTES) {
  return cleanName(name, maxBytes) || `attachment-${index + 1}`;
}

/** The server-generated filename used for Content-Disposition and the browser save. */
export function safeArchiveFilename(subject) {
  const cleanSubject = cleanName(String(subject ?? '').replace(/\s+/g, ' '), SUBJECT_NAME_BYTES);
  return cleanSubject ? `附件 - ${cleanSubject}.zip` : '附件.zip';
}

function numberedName(name, number) {
  if (number === 1) return name;
  const dot = name.lastIndexOf('.');
  const extension = dot > 0 && Buffer.byteLength(name.slice(dot)) <= 24 ? name.slice(dot) : '';
  const base = extension ? name.slice(0, dot) : name;
  const suffix = ` (${number})`;
  const room = Math.max(1, ENTRY_NAME_BYTES - Buffer.byteLength(extension) - Buffer.byteLength(suffix));
  return `${fitUtf8(base, room).replace(/[ .]+$/g, '') || '_'}${suffix}${extension}`;
}

/** Deterministic names: case-insensitive collisions receive a numeric suffix. */
export function uniqueArchiveEntryNames(files) {
  const used = new Set();
  return files.map((file, index) => {
    const base = safeArchiveEntryName(file?.name, index);
    let candidate = base;
    let number = 1;
    while (used.has(candidate.toLowerCase())) {
      number += 1;
      candidate = numberedName(base, number);
    }
    used.add(candidate.toLowerCase());
    return candidate;
  });
}

function shouldStore(file) {
  const name = String(file?.name || '').toLowerCase();
  const extension = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1) : '';
  const mime = String(file?.contentType || '').toLowerCase();
  return !file?.content?.length || STORED_EXTENSIONS.has(extension) || STORED_MIME.test(mime);
}

/**
 * Fetch-independent ZIP creation. It returns only after the complete archive
 * has passed its output budget, so the HTTP layer can still send a JSON error.
 */
export async function createAttachmentArchive({ subject = '', files = [], signal, limits = ATTACHMENT_ARCHIVE_LIMITS } = {}) {
  if (signal?.aborted) throw abortError();
  const list = Array.isArray(files) ? files : [];
  if (!list.length) throw new MailError('MAIL_INVALID', '这封邮件没有可下载的附件', { status: 400 });
  if (list.length > limits.maxEntries) {
    throw archiveTooLarge(`一次最多打包 ${limits.maxEntries} 个附件，请分别下载`);
  }
  let rawBytes = 0;
  const prepared = list.map((file) => {
    const content = Buffer.isBuffer(file?.content) ? file.content : Buffer.from(file?.content || []);
    rawBytes += content.length;
    if (rawBytes > limits.maxRawBytes) throw archiveTooLarge('附件合计超过 100 MiB，当前无法一次打包');
    return { ...file, content };
  });
  const names = uniqueArchiveEntryNames(prepared);

  return await new Promise((resolve, reject) => {
    const zip = new ZipFile();
    const output = zip.outputStream;
    const chunks = [];
    let archiveBytes = 0;
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      if (error) {
        output.destroy();
        reject(error);
      } else {
        resolve(value);
      }
    };
    const onAbort = () => finish(abortError());
    signal?.addEventListener('abort', onAbort, { once: true });
    output.on('data', (chunk) => {
      if (settled) return;
      archiveBytes += chunk.length;
      if (archiveBytes > limits.maxArchiveBytes) {
        finish(archiveTooLarge('压缩包超过 110 MiB，当前无法一次下载，请分别下载'));
        return;
      }
      chunks.push(chunk);
    });
    output.on('end', () => {
      if (signal?.aborted) {
        finish(abortError());
        return;
      }
      finish(null, {
        buffer: Buffer.concat(chunks, archiveBytes),
        filename: safeArchiveFilename(subject),
        count: prepared.length,
        rawBytes,
        archiveBytes,
      });
    });
    output.on('error', (error) => finish(error));
    zip.on('error', (error) => finish(error));
    try {
      for (let index = 0; index < prepared.length; index += 1) {
        zip.addBuffer(prepared[index].content, names[index], {
          mtime: FIXED_ZIP_MTIME,
          forceDosTimestamp: true,
          compress: !shouldStore(prepared[index]),
        });
      }
      zip.end();
    } catch (error) {
      finish(error);
    }
  });
}
