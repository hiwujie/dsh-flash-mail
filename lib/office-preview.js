// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin
// Modified 2026-12-28: Office attachment preview through the optional Host officeKit service.

/**
 * Convert a mail attachment into a PDF preview using the Host officeKit
 * service when it is mounted. The service owns LibreOffice Kit, conversion
 * limits, queuing and caching; this module only adapts one attachment's bytes.
 */
import { createHash } from 'node:crypto';
import { MailError } from './errors.js';

export const OFFICE_PREVIEW_MAX_BYTES = 25 * 1024 * 1024;
export const OFFICE_PREVIEW_EXTENSIONS = Object.freeze(['doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx']);

const EXTENSIONS = new Set(OFFICE_PREVIEW_EXTENSIONS);
const MIME_EXTENSIONS = new Map([
  ['application/msword', 'doc'],
  ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'docx'],
  ['application/vnd.ms-excel', 'xls'],
  ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'xlsx'],
  ['application/vnd.ms-powerpoint', 'ppt'],
  ['application/vnd.openxmlformats-officedocument.presentationml.presentation', 'pptx'],
]);

export function officeExtensionOf(name = '') {
  const raw = String(name || '').trim().toLowerCase();
  const dot = raw.lastIndexOf('.');
  if (dot < 0) return '';
  const extension = raw.slice(dot + 1);
  return EXTENSIONS.has(extension) ? extension : '';
}

export function officeExtensionFromType(contentType = '') {
  const mime = String(contentType || '').toLowerCase().split(';')[0].trim();
  return MIME_EXTENSIONS.get(mime) || '';
}

export function officePreviewExtension({ name = '', contentType = '' } = {}) {
  return officeExtensionOf(name) || officeExtensionFromType(contentType);
}

function asBytes(value) {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  if (typeof value === 'string') return Buffer.from(value);
  return null;
}

function officePreviewFailure(error) {
  if (error instanceof MailError) return error;
  switch (error?.code) {
    case 'busy':
      return new MailError('OFFICE_PREVIEW_BUSY', 'Office 预览服务正忙，请稍后重试，或下载附件后用本机应用打开', { status: 429, cause: error });
    case 'timeout':
      return new MailError('OFFICE_PREVIEW_TIMEOUT', 'Office 附件预览超时，请重试或下载附件后用本机应用打开', { status: 504, cause: error });
    case 'input-too-large':
      return new MailError('OFFICE_PREVIEW_TOO_LARGE', '该 Office 附件超过 25 MiB，无法在此预览，请下载后用本机应用打开', { status: 413, cause: error });
    case 'unavailable':
      return new MailError(
        'OFFICE_PREVIEW_UNAVAILABLE',
        '宿主 Office 预览引擎不可用（可能未安装或未启用 Office Kit / LibreOffice Kit），请在宿主中启用 Office 预览后重试，或下载附件后用本机应用打开',
        { status: 503, cause: error },
      );
    default:
      return new MailError(
        'OFFICE_PREVIEW_FAILED',
        '无法预览该 Office 附件（文件可能已损坏或转换失败），可以下载后用本机应用打开',
        { status: 422, cause: error },
      );
  }
}

/**
 * Convert one attachment to PDF through officeKit.convert(). The returned PDF
 * bytes are caller-owned and are never written to disk by this module.
 */
export async function convertOfficeAttachment({
  officeKit,
  accountId = '',
  itemId = '',
  attachmentId = '',
  name = '',
  contentType = '',
  content,
  signal,
} = {}) {
  if (!officeKit || typeof officeKit.convert !== 'function') {
    throw new MailError(
      'OFFICE_PREVIEW_DISABLED',
      '当前宿主未启用 Office 预览功能（officeKit 服务不可用），请启用宿主的 Office 预览功能后重试，或下载附件后用本机应用打开',
      { status: 503 },
    );
  }
  signal?.throwIfAborted?.();
  const extension = officePreviewExtension({ name, contentType });
  if (!extension) {
    throw new MailError('OFFICE_PREVIEW_UNSUPPORTED', '该附件格式不支持 Office 预览，请下载后用本机应用打开', { status: 400 });
  }
  const bytes = asBytes(content);
  if (!bytes || !bytes.byteLength) {
    throw new MailError('OFFICE_PREVIEW_FAILED', '无法读取该 Office 附件，请下载后查看', { status: 422 });
  }
  if (bytes.byteLength > OFFICE_PREVIEW_MAX_BYTES) {
    throw new MailError('OFFICE_PREVIEW_TOO_LARGE', '该 Office 附件超过 25 MiB，无法在此预览，请下载后用本机应用打开', { status: 413 });
  }
  const version = createHash('sha256').update(bytes).digest('hex');
  const key = JSON.stringify(['dsh-flash-mail', String(accountId), String(itemId), String(attachmentId)]);
  let result;
  try {
    result = await officeKit.convert({
      extension,
      priority: 'foreground',
      source: {
        key,
        version,
        bytes: bytes.byteLength,
        async read(readSignal, maxBytes) {
          readSignal?.throwIfAborted?.();
          if (Number.isFinite(maxBytes) && bytes.byteLength > maxBytes) {
            const error = new Error('The source exceeds the reserved byte capacity.');
            error.code = 'input-too-large';
            throw error;
          }
          return { bytes, version };
        },
      },
    }, signal);
  } catch (error) {
    if (signal?.aborted) throw error;
    throw officePreviewFailure(error);
  }
  signal?.throwIfAborted?.();
  const pdf = asBytes(result?.pdf);
  if (!pdf || !pdf.byteLength) {
    throw new MailError('OFFICE_PREVIEW_FAILED', 'Office 预览没有生成可显示的文档，请下载后用本机应用打开', { status: 422 });
  }
  return {
    name: String(name || 'attachment'),
    contentType: 'application/pdf',
    content: pdf,
    missingFonts: Array.isArray(result?.missingFonts)
      ? result.missingFonts.filter((font) => typeof font === 'string')
      : [],
  };
}
