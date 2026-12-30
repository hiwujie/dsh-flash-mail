// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin
// Modified 2026-12-21: added MAIL_UNSUPPORTED and DRAFT_NOT_FOUND.
// Modified 2026-12-22: added SCHEDULE_NOT_FOUND.
// Modified 2026-12-22: added CALENDAR_NOT_FOUND.
// Modified 2026-12-24: attachment archive limits and busy outcomes.
// Modified 2026-12-28: Office attachment preview error codes.
// Modified 2026-12-30: OFFICE_PREVIEW_NOT_OFFICE for HTML/XML/RTF disguised as Office.

/**
 * Error model shared by the HTTP layer, the CLI, the EWS client and the
 * IMAP/SMTP client. Every error carries a stable machine-readable `code`;
 * user-facing text is a fallback for logs and for clients that do not translate.
 */
export const ERROR_STATUS = {
  EWS_INVALID: 400,
  MAIL_INVALID: 400,
  INVALID_CONFIG: 400,
  MISSING_PASSWORD: 400,
  PAYLOAD_TOO_LARGE: 413,
  ATTACHMENT_ARCHIVE_TOO_LARGE: 413,
  OFFICE_PREVIEW_TOO_LARGE: 413,
  OFFICE_PREVIEW_FAILED: 422,
  OFFICE_PREVIEW_NOT_OFFICE: 422,
  OFFICE_PREVIEW_DISABLED: 503,
  OFFICE_PREVIEW_UNAVAILABLE: 503,
  OFFICE_PREVIEW_UNSUPPORTED: 400,
  OFFICE_PREVIEW_BUSY: 429,
  OFFICE_PREVIEW_TIMEOUT: 504,
  MAIL_UNSUPPORTED: 400,
  METHOD_NOT_ALLOWED: 405,
  EWS_CREDENTIALS: 401,
  AUTH_FAILED: 401,
  ACCOUNT_NOT_FOUND: 404,
  EWS_NOT_FOUND: 404,
  MESSAGE_NOT_FOUND: 404,
  FOLDER_NOT_FOUND: 404,
  CONTACT_NOT_FOUND: 404,
  DRAFT_NOT_FOUND: 404,
  SCHEDULE_NOT_FOUND: 404,
  CALENDAR_NOT_FOUND: 404,
  NOT_FOUND: 404,
  CONTACT_EXISTS: 409,
  NOT_CONFIGURED: 409,
  EWS_TIMEOUT: 504,
  MAIL_TIMEOUT: 504,
  EWS_UNREACHABLE: 502,
  MAIL_UNREACHABLE: 502,
  MAIL_TLS: 502,
  IMAP_ERROR: 502,
  SMTP_ERROR: 502,
  EWS_AUTH: 502,
  EWS_HTTP: 502,
  EWS_FAULT: 502,
  TOO_MANY_REQUESTS: 429,
  ATTACHMENT_ARCHIVE_BUSY: 429,
  INTERNAL: 500,
};

const NETWORK_CODES = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'ETIMEDOUT',
  'ECONNRESET',
  'EHOSTUNREACH',
  'EAI_AGAIN',
  'EPIPE',
  'ENETUNREACH',
]);
const TIMEOUT_CODES = new Set([
  'CONNECT_TIMEOUT',
  'GREETING_TIMEOUT',
  'UPGRADE_TIMEOUT',
  'ETIMEOUT',
  'ETIMEDOUT',
  'ERR_CANCELED',
  'ABORT_ERR',
]);
const TLS_CODES = new Set([
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'CERT_HAS_EXPIRED',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'ERR_SSL_WRONG_VERSION_NUMBER',
  'ERR_SSL_UNKNOWN_PROTOCOL',
]);

export class MailError extends Error {
  constructor(code, message, options = {}) {
    super(message, options.cause ? { cause: options.cause } : undefined);
    this.name = 'MailError';
    this.code = code;
    this.status = options.status ?? ERROR_STATUS[code] ?? 500;
  }
}

function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}

/** Convert any thrown value into the JSON error envelope used by the HTTP API. */
export function publicError(error) {
  if (error instanceof MailError) {
    return { status: error.status, error: { code: error.code, message: error.message } };
  }
  if (error?.authenticationFailed || error?.code === 'EAUTH') {
    return { status: 401, error: { code: 'AUTH_FAILED', message: '邮箱服务拒绝了当前凭据' } };
  }
  if (TIMEOUT_CODES.has(error?.code) || error?.name === 'AbortError') {
    return { status: 504, error: { code: 'MAIL_TIMEOUT', message: '连接邮箱服务超时' } };
  }
  if (TLS_CODES.has(error?.code)) {
    return { status: 502, error: { code: 'MAIL_TLS', message: `邮箱服务证书校验失败：${error.code}` } };
  }
  if (NETWORK_CODES.has(error?.code)) {
    return { status: 502, error: { code: 'MAIL_UNREACHABLE', message: `无法连接邮箱服务：${messageOf(error)}` } };
  }
  if (error?.code === 'INVALID_CONFIG') {
    return { status: 400, error: { code: 'INVALID_CONFIG', message: messageOf(error) } };
  }
  return { status: 500, error: { code: 'INTERNAL', message: messageOf(error) } };
}
