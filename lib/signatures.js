// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin
// Modified 2026-12-23: per-account version 2 signatures with rich HTML, names and default mappings.
// Version 1 plain-text documents are migrated lazily on read.

/**
 * Per-account mail signatures stored under `FLASH_MAIL_HOME/data/signatures.json`
 * through the atomic JSON store. Version 2 keeps multiple signatures per account:
 *
 *   { version: 2, accounts: { [accountId]: {
 *       signatures: [{ id, name, html, text, createdAt, updatedAt }],
 *       defaults: { compose: idOrEmpty, reply: idOrEmpty }
 *   } } }
 *
 * Version 1 (`accounts[id] = "plain text"`) remains readable and is converted to
 * one legacy signature with the new-mail default only. HTML is sanitized here
 * and again by the outgoing-message path in the client; plain text is used as
 * the fallback in plain-text compose mode.
 */
import { randomUUID } from 'node:crypto';
import { MailError } from './errors.js';
import { createJsonStore } from './store.js';

const SIGNATURES_VERSION = 2;
export const SIGNATURE_TEXT_MAX = 10_000;
export const SIGNATURE_HTML_MAX = 200_000;
export const SIGNATURE_NAME_MAX = 80;
export const SIGNATURE_COUNT_MAX = 20;
const SIGNATURE_ID_PATTERN = /^[A-Za-z0-9_-]{1,80}$/;
const SIGNATURE_FIELDS = ['compose', 'reply'];

const SIGNATURES = createJsonStore({
  name: 'signatures',
  defaultValue: () => ({ version: SIGNATURES_VERSION, accounts: {} }),
  validate: (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value) &&
    Boolean(value.accounts) && typeof value.accounts === 'object' && !Array.isArray(value.accounts),
});

function invalid(message) {
  return new MailError('MAIL_INVALID', message, { status: 400 });
}

function stripControls(value) {
  return String(value ?? '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
}

export function normalizeSignatureText(value) {
  if (typeof value !== 'string') {
    throw invalid('签名必须是文本');
  }
  const text = stripControls(value).trim();
  if (text.length > SIGNATURE_TEXT_MAX) {
    throw invalid(`签名最多 ${SIGNATURE_TEXT_MAX} 个字符`);
  }
  return text;
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function plainTextToSignatureHtml(text) {
  const value = stripControls(text).trim();
  if (!value) return '';
  return value.split(/\n{2,}/).map((paragraph) => `<p>${escapeHtml(paragraph).replace(/\n/g, '<br>')}</p>`).join('');
}

function decodeBasicEntities(value) {
  return String(value ?? '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&#x27;/gi, "'")
    .replace(/&amp;/gi, '&');
}

export function signatureHtmlToText(html) {
  let value = String(html ?? '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li|tr|h[1-6])>/gi, '\n')
    .replace(/<li\b[^>]*>/gi, '• ')
    .replace(/<[^>]*>/g, '');
  value = decodeBasicEntities(value)
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
  return value;
}

/** Strip executable markup while preserving outgoing formatting such as inline styles. */
export function sanitizeSignatureHtml(html) {
  let value = stripControls(html)
    .replace(/<(script|style|iframe|object|embed|form|meta|link)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<\s*\/?\s*(script|style|iframe|object|embed|form|meta|link)\b[^>]*>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/\s(href|src)\s*=\s*(?:"|')?\s*(?:javascript|vbscript|data):[^"'\s>]*/gi, '')
    .replace(/\sstyle\s*=\s*(?:"[^"]*expression\s*\([^"]*"|'[^']*expression\s*\([^']*')/gi, '');
  value = value.trim();
  if (value.length > SIGNATURE_HTML_MAX) {
    throw invalid(`签名 HTML 最多 ${SIGNATURE_HTML_MAX} 个字符`);
  }
  return value;
}

function normalizeSignatureName(value) {
  const name = stripControls(value).replace(/\s+/g, ' ').trim();
  if (!name) throw invalid('签名名称不能为空');
  if (name.length > SIGNATURE_NAME_MAX) throw invalid(`签名名称最多 ${SIGNATURE_NAME_MAX} 个字符`);
  return name;
}

function normalizeSignature(raw, { fresh = false, fallbackId = '' } = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw invalid('签名数据格式无效');
  const name = normalizeSignatureName(raw.name);
  const suppliedHtml = typeof raw.html === 'string' ? raw.html : '';
  const suppliedText = raw.text === undefined || raw.text === null ? '' : String(raw.text);
  let text = suppliedText ? normalizeSignatureText(suppliedText) : '';
  let html = suppliedHtml.trim();
  if (!html && text) html = plainTextToSignatureHtml(text);
  if (html) html = sanitizeSignatureHtml(html);
  if (!text && html) {
    text = htmlToPlainTextLimited(html);
  }
  const id = SIGNATURE_ID_PATTERN.test(String(raw.id || '')) ? String(raw.id) :
    (fresh ? `sig_${randomUUID()}` : (fallbackId || `sig_${randomUUID()}`));
  const now = new Date().toISOString();
  return {
    id,
    name,
    html,
    text,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : (fresh ? now : ''),
    updatedAt: fresh ? now : (typeof raw.updatedAt === 'string' ? raw.updatedAt : ''),
  };
}

function htmlToPlainTextLimited(html) {
  const text = signatureHtmlToText(html);
  if (text.length > SIGNATURE_TEXT_MAX) throw invalid(`签名文本最多 ${SIGNATURE_TEXT_MAX} 个字符`);
  return text;
}

function normalizeDefaults(rawDefaults, signatures, { strict = false } = {}) {
  const ids = new Set(signatures.map((signature) => signature.id));
  const defaults = { compose: '', reply: '' };
  const source = rawDefaults && typeof rawDefaults === 'object' && !Array.isArray(rawDefaults) ? rawDefaults : {};
  for (const field of SIGNATURE_FIELDS) {
    const id = typeof source[field] === 'string' ? source[field].trim() : '';
    if (!id) {
      defaults[field] = '';
      continue;
    }
    if (!ids.has(id)) {
      if (strict) throw invalid('默认签名必须属于当前邮箱的签名列表');
      defaults[field] = '';
      continue;
    }
    defaults[field] = id;
  }
  return defaults;
}

function migrateLegacyText(value) {
  const text = normalizeSignatureText(value);
  if (!text) return { signatures: [], defaults: { compose: '', reply: '' } };
  return {
    signatures: [{
      id: 'legacy',
      name: '默认签名',
      html: plainTextToSignatureHtml(text),
      text,
      createdAt: '',
      updatedAt: '',
    }],
    defaults: { compose: 'legacy', reply: '' },
  };
}

function normalizeCollection(raw) {
  if (typeof raw === 'string') return migrateLegacyText(raw);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !Array.isArray(raw.signatures)) {
    return { signatures: [], defaults: { compose: '', reply: '' } };
  }
  const signatures = [];
  const ids = new Set();
  const names = new Set();
  raw.signatures.forEach((entry, index) => {
    if (signatures.length >= SIGNATURE_COUNT_MAX) return;
    try {
      const signature = normalizeSignature(entry, { fallbackId: `sig_${index + 1}` });
      const key = signature.name.toLocaleLowerCase();
      if (ids.has(signature.id) || names.has(key)) return;
      ids.add(signature.id);
      names.add(key);
      signatures.push(signature);
    } catch {
      // Malformed legacy rows are ignored during reads; writes always validate.
    }
  });
  return { signatures, defaults: normalizeDefaults(raw.defaults, signatures) };
}

/** Read-only normalized collection for one account. */
export async function getSignatureCollection(accountId = '') {
  const key = String(accountId || '');
  if (!key) return { signatures: [], defaults: { compose: '', reply: '' } };
  const document = await SIGNATURES.read();
  return normalizeCollection(document?.accounts?.[key]);
}

/**
 * Replace one account's signatures and default mapping in one atomic write.
 * Returns the normalized saved collection. Invalid entries fail the whole save.
 */
export async function saveSignatureCollection(accountId, input = {}) {
  const key = String(accountId || '');
  if (!key) throw new MailError('NOT_CONFIGURED', '请先配置邮箱账号', { status: 409 });
  const rawSignatures = Array.isArray(input.signatures) ? input.signatures : [];
  if (rawSignatures.length > SIGNATURE_COUNT_MAX) throw invalid(`每个邮箱最多 ${SIGNATURE_COUNT_MAX} 个签名`);
  const signatures = [];
  const ids = new Set();
  const names = new Set();
  for (const raw of rawSignatures) {
    const signature = normalizeSignature(raw, { fresh: true });
    if (ids.has(signature.id)) throw invalid('签名 ID 重复');
    const nameKey = signature.name.toLocaleLowerCase();
    if (names.has(nameKey)) throw invalid('签名名称不能重复');
    ids.add(signature.id);
    names.add(nameKey);
    signatures.push(signature);
  }
  const defaults = normalizeDefaults(input.defaults, signatures, { strict: true });
  await SIGNATURES.update((document) => {
    const base = document && typeof document === 'object' && document.accounts && typeof document.accounts === 'object'
      ? document.accounts
      : {};
    const accounts = { ...base };
    if (signatures.length) accounts[key] = { signatures, defaults };
    else delete accounts[key];
    return { version: SIGNATURES_VERSION, accounts };
  });
  return { accountId: key, signatures, defaults };
}

/** Legacy plain-text read: new-mail default, else the first signature. */
export async function getSignature(accountId = '') {
  const key = String(accountId || '');
  if (!key) return '';
  const { signatures, defaults } = await getSignatureCollection(key);
  const chosen = signatures.find((signature) => signature.id === defaults.compose) || signatures[0];
  return chosen?.text || '';
}

/** Legacy plain-text write: replace the account with one signature. */
export async function saveSignature(accountId, value) {
  const key = String(accountId || '');
  if (!key) throw new MailError('NOT_CONFIGURED', '请先配置邮箱账号', { status: 409 });
  const text = normalizeSignatureText(value ?? '');
  if (!text) {
    await saveSignatureCollection(key, { signatures: [], defaults: { compose: '', reply: '' } });
    return '';
  }
  const saved = await saveSignatureCollection(key, {
    signatures: [{ id: 'legacy', name: '默认签名', html: plainTextToSignatureHtml(text), text }],
    defaults: { compose: 'legacy', reply: '' },
  });
  return saved.signatures[0]?.text || '';
}
