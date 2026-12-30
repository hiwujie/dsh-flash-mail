// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin
// Modified 2026-12-28: Office attachment preview through the optional Host officeKit service.
// Modified 2026-12-30: sniff container content before conversion; reject HTML/XML/RTF masquerading as Office.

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

const OLE_COMPOUND_SIGNATURE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const ZIP_SIGNATURES = [
  [0x50, 0x4b, 0x03, 0x04],
  [0x50, 0x4b, 0x05, 0x06],
  [0x50, 0x4b, 0x07, 0x08],
];
const LEGACY_TO_OOXML = Object.freeze({ doc: 'docx', xls: 'xlsx', ppt: 'pptx' });
const OOXML_TO_LEGACY = Object.freeze({ docx: 'doc', xlsx: 'xls', pptx: 'ppt' });

function startsWithBytes(bytes, signature) {
  if (bytes.byteLength < signature.length) return false;
  for (let index = 0; index < signature.length; index += 1) {
    if (bytes[index] !== signature[index]) return false;
  }
  return true;
}

function decodeSniffPrefix(bytes) {
  const head = bytes.subarray(0, Math.min(bytes.byteLength, 2048));
  try {
    if (head.length >= 2 && head[0] === 0xff && head[1] === 0xfe) return new TextDecoder('utf-16le').decode(head);
    if (head.length >= 2 && head[0] === 0xfe && head[1] === 0xff) return new TextDecoder('utf-16be').decode(head);
    return new TextDecoder('utf-8').decode(head);
  } catch {
    return '';
  }
}

/**
 * Classify the real bytes behind a declared Office extension. Business systems
 * often export HTML or XML tables with a legacy `.xls`/`.doc` name, which the
 * legacy Office importer rejects. The returned kind is 'ole' (legacy binary),
 * 'zip' (OOXML container), 'html', 'xml', 'rtf', or '' when unknown.
 */
export function sniffOfficeContent(content) {
  const bytes = asBytes(content);
  if (!bytes || !bytes.byteLength) return '';
  if (startsWithBytes(bytes, OLE_COMPOUND_SIGNATURE)) return 'ole';
  if (ZIP_SIGNATURES.some((signature) => startsWithBytes(bytes, signature))) return 'zip';
  let text = decodeSniffPrefix(bytes).replace(/^\uFEFF/, '');
  text = text.replace(/^(?:\s*<!--[\s\S]*?-->)+/, '').trimStart().toLowerCase();
  if (text.startsWith('<?xml')) return 'xml';
  if (text.startsWith('{\\rtf')) return 'rtf';
  if (/^(?:<!doctype\s+html|<html[\s>]|<head[\s>]|<body[\s>]|<table[\s>]|<meta[\s>]|<title[\s>]|<link[\s>]|<style[\s>]|<script[\s>]|<!--)/.test(text)) return 'html';
  return '';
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
  const declared = officePreviewExtension({ name, contentType });
  if (!declared) {
    throw new MailError('OFFICE_PREVIEW_UNSUPPORTED', '该附件格式不支持 Office 预览，请下载后用本机应用打开', { status: 400 });
  }
  const bytes = asBytes(content);
  if (!bytes || !bytes.byteLength) {
    throw new MailError('OFFICE_PREVIEW_FAILED', '无法读取该 Office 附件，请下载后查看', { status: 422 });
  }
  if (bytes.byteLength > OFFICE_PREVIEW_MAX_BYTES) {
    throw new MailError('OFFICE_PREVIEW_TOO_LARGE', '该 Office 附件超过 25 MiB，无法在此预览，请下载后用本机应用打开', { status: 413 });
  }
  const kind = sniffOfficeContent(bytes);
  if (kind === 'html' || kind === 'xml' || kind === 'rtf') {
    throw new MailError(
      'OFFICE_PREVIEW_NOT_OFFICE',
      '该附件不是真正的 Office 文件：内容实为 HTML/XML 网页或 RTF 文本（常见于业务系统导出的 .xls/.doc 扩展名），无法按 Office 文档预览，请下载后用浏览器或本机 Office/WPS 打开',
      { status: 422 },
    );
  }
  // A real content container wins over a misleading extension: OOXML files are
  // ZIP packages and legacy binary Office files are OLE compound documents.
  let extension = declared;
  if (kind === 'zip') extension = LEGACY_TO_OOXML[declared] || declared;
  else if (kind === 'ole') extension = OOXML_TO_LEGACY[declared] || declared;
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
