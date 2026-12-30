// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin

/**
 * Structured search filters shared by the service, IMAP and EWS layers.
 * Text filters are bounded strings; since/until accept a calendar date
 * (`YYYY-MM-DD`) or an ISO 8601 date-time. The service normalizes both to
 * UTC ISO instants, with a date-only `until` becoming the exclusive start of
 * the next day so the whole chosen day is included.
 */
import { MailError } from './errors.js';

const MAX_FILTER_LENGTH = 200;
const DAY_MS = 24 * 60 * 60 * 1000;
const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_DATE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|[+-]\d{2}:?\d{2})?$/;

function invalid(message) {
  return new MailError('MAIL_INVALID', message, { status: 400 });
}

function cleanText(value, label) {
  if (value === undefined || value === null) return '';
  const text = String(value).trim();
  if (text.length > MAX_FILTER_LENGTH) throw invalid(`${label}过长（最多 200 个字符）`);
  return text;
}

function validCalendar(year, month, day, hour, minute, second) {
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) return false;
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  return (
    check.getUTCFullYear() === year &&
    check.getUTCMonth() === month - 1 &&
    check.getUTCDate() === day &&
    check.getUTCHours() === hour &&
    check.getUTCMinutes() === minute &&
    check.getUTCSeconds() === second
  );
}

/**
 * Parse a since/until value into `{ ms, dateOnly }` (epoch milliseconds).
 * Date-only values are UTC midnight; ISO values without a zone are treated as
 * UTC so the filter does not depend on the server timezone.
 */
function parseDateFilter(value, label) {
  const raw = typeof value === 'string' ? value.trim() : value === undefined || value === null ? '' : String(value).trim();
  if (!raw) return null;
  if (raw.length > MAX_FILTER_LENGTH) throw invalid(`${label}过长（最多 200 个字符）`);

  const dateOnly = DATE_ONLY.exec(raw);
  if (dateOnly) {
    const year = Number(dateOnly[1]);
    const month = Number(dateOnly[2]);
    const day = Number(dateOnly[3]);
    if (!validCalendar(year, month, day, 0, 0, 0)) throw invalid(`${label}日期无效`);
    return { ms: Date.UTC(year, month - 1, day), dateOnly: true };
  }

  const iso = ISO_DATE.exec(raw);
  if (!iso) throw invalid(`${label}日期无效（需要 YYYY-MM-DD 或 ISO 日期）`);
  const year = Number(iso[1]);
  const month = Number(iso[2]);
  const day = Number(iso[3]);
  const hour = Number(iso[4]);
  const minute = Number(iso[5]);
  const second = iso[6] === undefined ? 0 : Number(iso[6]);
  if (!validCalendar(year, month, day, hour, minute, second)) throw invalid(`${label}日期无效`);
  let ms;
  if (iso[8]) {
    ms = Date.parse(raw);
  } else {
    const millisecond = iso[7] === undefined ? 0 : Number(iso[7].padEnd(3, '0').slice(0, 3));
    ms = Date.UTC(year, month - 1, day, hour, minute, second, millisecond);
  }
  if (!Number.isFinite(ms)) throw invalid(`${label}日期无效`);
  return { ms, dateOnly: false };
}

function normalizeDateFilter(value, label, { endExclusive = false } = {}) {
  const parsed = parseDateFilter(value, label);
  if (!parsed) return '';
  const ms = parsed.dateOnly && endExclusive ? parsed.ms + DAY_MS : parsed.ms;
  return new Date(ms).toISOString();
}

/**
 * Validate and normalize the structured search filters. Returns empty strings
 * for omitted fields and UTC ISO strings for since/until.
 */
export function normalizeSearchFilters({ from, to, subject, body, text, attachmentName, since, until } = {}) {
  return {
    from: cleanText(from, '发件人筛选'),
    to: cleanText(to, '收件人筛选'),
    subject: cleanText(subject, '主题筛选'),
    body: cleanText(body, '正文筛选'),
    text: cleanText(text, '全文筛选'),
    attachmentName: cleanText(attachmentName, '附件名筛选'),
    since: normalizeDateFilter(since, 'since'),
    until: normalizeDateFilter(until, 'until', { endExclusive: true }),
  };
}

/**
 * Convert a raw since/until filter to a Date boundary for transport clients
 * (safe to call with already-normalized values). A date-only `until` becomes
 * the start of the next day, matching the exclusive upper bound.
 */
export function searchDateBoundary(value, { until = false } = {}) {
  const raw = typeof value === 'string' ? value.trim() : value === undefined || value === null ? '' : String(value).trim();
  if (!raw) return null;
  const dateOnly = DATE_ONLY.test(raw);
  let ms;
  if (dateOnly) {
    ms = Date.parse(`${raw}T00:00:00.000Z`);
  } else if (raw.includes('T')) {
    ms = Date.parse(/[Zz]|[+-]\d{2}:?\d{2}$/.test(raw) ? raw : `${raw}Z`);
  } else {
    ms = Date.parse(`${raw}T00:00:00.000Z`);
  }
  if (!Number.isFinite(ms)) return null;
  if (until && dateOnly) ms += DAY_MS;
  return new Date(ms);
}

export { MAX_FILTER_LENGTH };
