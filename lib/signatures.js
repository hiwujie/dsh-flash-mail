// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin
// Modified 2026-12-22: account-level plain-text signatures for the P1 composer.

/**
 * Per-account mail signatures stored as plain text under
 * `FLASH_MAIL_HOME/data/signatures.json` through the atomic JSON store.
 * Signatures are rendered through plainToHtml() in HTML mode and used
 * verbatim in plain-text mode; the composer still sanitizes outgoing HTML.
 */
import { MailError } from './errors.js';
import { createJsonStore } from './store.js';

const SIGNATURES_VERSION = 1;
export const SIGNATURE_TEXT_MAX = 10_000;
const SIGNATURES = createJsonStore({
  name: 'signatures',
  defaultValue: () => ({ version: SIGNATURES_VERSION, accounts: {} }),
  validate: (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value) &&
    Boolean(value.accounts) && typeof value.accounts === 'object' && !Array.isArray(value.accounts),
});

export function normalizeSignatureText(value) {
  if (typeof value !== 'string') {
    throw new MailError('MAIL_INVALID', '签名必须是文本', { status: 400 });
  }
  const text = value.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim();
  if (text.length > SIGNATURE_TEXT_MAX) {
    throw new MailError('MAIL_INVALID', `签名最多 ${SIGNATURE_TEXT_MAX} 个字符`, { status: 400 });
  }
  return text;
}

export async function getSignature(accountId = '') {
  const key = String(accountId || '');
  if (!key) return '';
  const document = await SIGNATURES.read();
  return typeof document?.accounts?.[key] === 'string' ? document.accounts[key] : '';
}

export async function saveSignature(accountId, value) {
  const key = String(accountId || '');
  if (!key) throw new MailError('NOT_CONFIGURED', '请先配置邮箱账号', { status: 409 });
  const text = normalizeSignatureText(value ?? '');
  let saved = '';
  await SIGNATURES.update((document) => {
    const base = document && typeof document === 'object' && document.accounts && typeof document.accounts === 'object'
      ? document.accounts
      : {};
    const accounts = { ...base };
    if (text) accounts[key] = text;
    else delete accounts[key];
    saved = text;
    return { version: SIGNATURES_VERSION, accounts };
  });
  return saved;
}
