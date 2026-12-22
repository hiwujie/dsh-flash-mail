// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin

/**
 * Local calendar event store + minimal recurrence expansion + .ics import and
 * export. Metadata lives in `FLASH_MAIL_HOME/data/calendar.json` through the
 * generic atomic JSON store (0600/0700, capped at 5000 events). All dates are
 * handled in UTC; recurrence rules are expanded in UTC (no DST/time-zone
 * aware recurrence — TZID is only used when reading/writing .ics values).
 */
import { randomUUID } from 'node:crypto';
import { MailError } from './errors.js';
import { parseIcs, serializeIcs } from './ics.js';
import { createJsonStore } from './store.js';

const CALENDAR_VERSION = 1;
const MAX_EVENTS = 5000;
const MAX_TITLE = 500;
const MAX_DESCRIPTION = 10000;
const MAX_LOCATION = 500;
const MAX_RRULE = 500;
const MAX_ATTENDEES = 100;
const MAX_UID = 500;
const MAX_IMPORT_EVENTS = 2000;
const MAX_ICS_BYTES = 5 * 1024 * 1024;
const MAX_OCCURRENCES = 200;
const DEFAULT_OCCURRENCES = 50;
const MAX_TOTAL_OCCURRENCES = 5000;
const MAX_EXPANSION_ITERATIONS = 10000;
const DAY_MS = 24 * 60 * 60 * 1000;
const SAFE_ID = /^[A-Za-z0-9_-]{1,100}$/;
const EMAIL_PATTERN = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
const TIMED_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|[+-]\d{2}:?\d{2})?$/;
const DATE_ONLY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const WEEKDAYS = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };

const calendarStore = createJsonStore({
  name: 'calendar',
  defaultValue: () => ({ version: CALENDAR_VERSION, events: [] }),
  validate: (value) =>
    Boolean(value) &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Array.isArray(value.events),
});

function invalid(message) {
  return new MailError('MAIL_INVALID', message, { status: 400 });
}

function validCalendarParts(year, month, day, hour = 0, minute = 0, second = 0) {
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

function cleanText(value, maximum, label, { multiline = false } = {}) {
  let text = String(value ?? '');
  if (multiline) {
    text = text
      .replace(/\r\n?/g, '\n')
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
  } else {
    text = text.replace(/[\u0000-\u001f\u007f]/g, '');
  }
  text = text.trim();
  if (text.length > maximum) throw invalid(`${label}过长（最多 ${maximum} 个字符）`);
  return text;
}

function parseAllDayDate(value, label) {
  const raw = String(value ?? '').trim();
  const match = DATE_ONLY_PATTERN.exec(raw);
  if (!match) throw invalid(`${label}必须是 YYYY-MM-DD 日期`);
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!validCalendarParts(year, month, day)) throw invalid(`${label}不是有效日期`);
  return raw;
}

function parseTimedDate(value, label) {
  const raw = String(value ?? '').trim();
  const match = TIMED_PATTERN.exec(raw);
  if (!match) throw invalid(`${label}必须是 ISO 日期时间`);
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = match[6] === undefined ? 0 : Number(match[6]);
  if (!validCalendarParts(year, month, day, hour, minute, second)) throw invalid(`${label}不是有效的日期时间`);
  let ms;
  if (match[8]) {
    ms = Date.parse(raw);
  } else {
    const millisecond = match[7] === undefined ? 0 : Number(match[7].padEnd(3, '0').slice(0, 3));
    ms = Date.UTC(year, month - 1, day, hour, minute, second, millisecond);
  }
  if (!Number.isFinite(ms)) throw invalid(`${label}不是有效的日期时间`);
  return new Date(ms).toISOString();
}

function formatDateOnly(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

function parsePerson(value, label) {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const email = cleanText(value.email, 254, `${label}邮箱`);
    const name = cleanText(value.name, 120, `${label}名称`);
    if (!EMAIL_PATTERN.test(email)) throw invalid(`${label}邮箱地址无效`);
    return { name, email };
  }
  const text = cleanText(value, 400, label);
  if (!text) throw invalid(`${label}不能为空`);
  const match = /^(.*?)\s*<([^<>]+)>\s*$/.exec(text);
  const email = (match ? match[2] : text).trim();
  const name = match ? match[1].trim().slice(0, 120) : '';
  if (!EMAIL_PATTERN.test(email)) throw invalid(`${label}邮箱地址无效`);
  return { name, email };
}

function normalizeAttendees(value) {
  if (value === undefined || value === null || value === '') return [];
  let list;
  if (Array.isArray(value)) list = value;
  else if (typeof value === 'string') {
    list = value
      .split(/[,;]+/)
      .map((item) => item.trim())
      .filter(Boolean);
  } else {
    throw invalid('attendees 必须是数组或逗号分隔的字符串');
  }
  if (list.length > MAX_ATTENDEES) throw invalid(`参与人最多 ${MAX_ATTENDEES} 个`);
  return list.map((item) => parsePerson(item, '参与人'));
}

function normalizeOrganizer(value) {
  if (value === undefined || value === null || value === '') return null;
  return parsePerson(value, '组织者');
}

function parseRruleDate(value) {
  const raw = String(value ?? '').trim().toUpperCase();
  if (!raw) return null;
  let match = /^(\d{4})(\d{2})(\d{2})$/.exec(raw);
  if (match) {
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    if (!validCalendarParts(year, month, day)) return null;
    return Date.UTC(year, month - 1, day);
  }
  match = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z?$/.exec(raw);
  if (match) {
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const hour = Number(match[4]);
    const minute = Number(match[5]);
    const second = Number(match[6]);
    if (!validCalendarParts(year, month, day, hour, minute, second)) return null;
    return Date.UTC(year, month - 1, day, hour, minute, second);
  }
  if (DATE_ONLY_PATTERN.test(raw)) {
    try {
      return parseRangeBoundMs(raw, { end: false });
    } catch {
      return null;
    }
  }
  if (raw.includes('T')) {
    const iso = /[Zz]|[+-]\d{2}:?\d{2}$/.test(raw) ? raw : `${raw}Z`;
    const ms = Date.parse(iso);
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

/** Normalize an RRULE value (accepts an optional `RRULE:` prefix). */
export function normalizeRRule(value) {
  if (value === undefined || value === null) return '';
  const raw = String(value).trim();
  if (!raw) return '';
  let body = raw.replace(/^RRULE:/i, '').trim();
  if (!body) return '';
  if (body.length > MAX_RRULE) throw invalid(`重复规则过长（最多 ${MAX_RRULE} 个字符）`);
  const normalized = [];
  const seen = new Set();
  let frequency = '';
  for (const part of body.split(';').map((item) => item.trim()).filter(Boolean)) {
    const equals = part.indexOf('=');
    if (equals <= 0) throw invalid('重复规则格式无效');
    const key = part.slice(0, equals).trim().toUpperCase();
    const token = part.slice(equals + 1).trim().replace(/[\u0000-\u001f\u007f]/g, '').toUpperCase();
    if (!/^[A-Z][A-Z0-9_]*$/.test(key) || !token || /[;:]/.test(token)) throw invalid('重复规则格式无效');
    if (seen.has(key)) throw invalid(`重复规则包含重复的 ${key}`);
    seen.add(key);
    if (key === 'FREQ') {
      if (!['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'].includes(token)) {
        throw new MailError('MAIL_INVALID', '仅支持 DAILY/WEEKLY/MONTHLY/YEARLY 重复规则', { status: 400 });
      }
      frequency = token;
    } else if (key === 'INTERVAL') {
      if (!/^\d+$/.test(token) || Number(token) < 1 || Number(token) > 1000) throw invalid('INTERVAL 无效');
    } else if (key === 'COUNT') {
      if (!/^\d+$/.test(token) || Number(token) < 1 || Number(token) > 100000) throw invalid('COUNT 无效');
    } else if (key === 'UNTIL') {
      if (parseRruleDate(token) === null) throw invalid('UNTIL 日期无效');
    } else if (key === 'BYDAY') {
      for (const day of token.split(',')) {
        if (!/^([+-]?\d{1,2})?(MO|TU|WE|TH|FR|SA|SU)$/.test(day)) throw invalid('BYDAY 无效');
        const ordinal = Number.parseInt(day.replace(/(MO|TU|WE|TH|FR|SA|SU)$/, ''), 10);
        if (Number.isFinite(ordinal) && (ordinal === 0 || Math.abs(ordinal) > 53)) throw invalid('BYDAY 序号无效');
      }
    }
    normalized.push(`${key}=${token}`);
  }
  if (!frequency) throw invalid('重复规则缺少 FREQ');
  return normalized.join(';');
}

function parseRRuleForExpansion(rrule) {
  if (!rrule) return null;
  const rule = { freq: '', interval: 1, count: null, untilMs: null, byday: [] };
  for (const part of String(rrule).split(';')) {
    const equals = part.indexOf('=');
    if (equals <= 0) continue;
    const key = part.slice(0, equals).trim().toUpperCase();
    const value = part.slice(equals + 1).trim().toUpperCase();
    if (key === 'FREQ') rule.freq = value;
    else if (key === 'INTERVAL') rule.interval = Math.max(1, Number.parseInt(value, 10) || 1);
    else if (key === 'COUNT') rule.count = Number.parseInt(value, 10) || null;
    else if (key === 'UNTIL') rule.untilMs = parseRruleDate(value);
    else if (key === 'BYDAY') {
      for (const day of value.split(',')) {
        const match = /^([+-]?\d{1,2})?(MO|TU|WE|TH|FR|SA|SU)$/.exec(day);
        if (!match) continue;
        rule.byday.push({
          weekday: WEEKDAYS[match[2]],
          ordinal: match[1] === undefined ? null : Number.parseInt(match[1], 10),
        });
      }
    }
  }
  if (!['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'].includes(rule.freq)) return null;
  return rule;
}

function daysInMonth(year, monthIndex) {
  return new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
}

function bydayDays(year, monthIndex, byday) {
  const total = daysInMonth(year, monthIndex);
  const days = new Set();
  for (const { weekday, ordinal } of byday) {
    const matches = [];
    for (let day = 1; day <= total; day += 1) {
      if (new Date(Date.UTC(year, monthIndex, day)).getUTCDay() === weekday) matches.push(day);
    }
    if (ordinal === null || ordinal === 0) {
      for (const day of matches) days.add(day);
    } else if (ordinal > 0) {
      const day = matches[ordinal - 1];
      if (day !== undefined) days.add(day);
    } else {
      const day = matches[matches.length + ordinal];
      if (day !== undefined) days.add(day);
    }
  }
  return [...days].sort((left, right) => left - right);
}

function forEachOccurrence(event, rule, rangeStartMs, rangeEndMs, visit) {
  const allDay = Boolean(event.allDay);
  const startMs = allDay ? Date.parse(`${event.start}T00:00:00Z`) : Date.parse(event.start);
  const endMs = allDay ? Date.parse(`${event.end}T00:00:00Z`) : Date.parse(event.end);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) return;
  const durationMs = endMs - startMs;
  const overlaps = (occurrenceStart) => occurrenceStart < rangeEndMs && occurrenceStart + durationMs > rangeStartMs;
  if (!rule) {
    if (overlaps(startMs)) visit(startMs, startMs + durationMs);
    return;
  }
  const { freq, interval, count, untilMs, byday } = rule;
  const startDate = new Date(startMs);
  const startYear = startDate.getUTCFullYear();
  const startMonth = startDate.getUTCMonth();
  const startDay = startDate.getUTCDate();
  const startHour = startDate.getUTCHours();
  const startMinute = startDate.getUTCMinutes();
  const startSecond = startDate.getUTCSeconds();
  const startMilli = startDate.getUTCMilliseconds();
  const startWeekday = startDate.getUTCDay();
  const hasByday = byday.length > 0;
  let generated = 0;
  let stopped = false;
  const consider = (candidate) => {
    if (stopped || candidate < startMs) return;
    if (untilMs !== null && candidate > untilMs) {
      stopped = true;
      return;
    }
    if (count !== null && generated >= count) {
      stopped = true;
      return;
    }
    generated += 1;
    if (overlaps(candidate)) {
      if (visit(candidate, candidate + durationMs) === false) stopped = true;
    }
    if (count !== null && generated >= count) stopped = true;
  };

  if (freq === 'DAILY') {
    const step = interval * DAY_MS;
    for (let index = 0; index < MAX_EXPANSION_ITERATIONS && !stopped; index += 1) {
      const candidate = startMs + index * step;
      if (candidate >= rangeEndMs) break;
      if (hasByday && !byday.some((day) => day.weekday === new Date(candidate).getUTCDay())) continue;
      consider(candidate);
    }
  } else if (freq === 'WEEKLY') {
    const weekMondayMs = startMs - ((startWeekday + 6) % 7) * DAY_MS;
    const offsets = hasByday
      ? [...new Set(byday.map((day) => (day.weekday + 6) % 7))].sort((left, right) => left - right)
      : [(startWeekday + 6) % 7];
    const stepWeeks = interval * 7 * DAY_MS;
    for (let week = 0; week < MAX_EXPANSION_ITERATIONS && !stopped; week += 1) {
      const weekStart = weekMondayMs + week * stepWeeks;
      if (weekStart >= rangeEndMs) break;
      for (const offset of offsets) {
        const candidate = weekStart + offset * DAY_MS;
        if (candidate < startMs) continue;
        if (candidate >= rangeEndMs) {
          stopped = true;
          break;
        }
        consider(candidate);
        if (stopped) break;
      }
    }
  } else if (freq === 'MONTHLY') {
    for (let index = 0; index < MAX_EXPANSION_ITERATIONS && !stopped; index += 1) {
      const monthIndex = startYear * 12 + startMonth + index * interval;
      const year = Math.floor(monthIndex / 12);
      const month = monthIndex % 12;
      if (Date.UTC(year, month, 1) >= rangeEndMs) break;
      const days = hasByday ? bydayDays(year, month, byday) : [startDay];
      for (const day of days) {
        if (day > daysInMonth(year, month)) continue;
        const candidate = Date.UTC(year, month, day, startHour, startMinute, startSecond, startMilli);
        if (candidate < startMs) continue;
        if (candidate >= rangeEndMs) {
          stopped = true;
          break;
        }
        consider(candidate);
        if (stopped) break;
      }
    }
  } else if (freq === 'YEARLY') {
    for (let index = 0; index < MAX_EXPANSION_ITERATIONS && !stopped; index += 1) {
      const year = startYear + index * interval;
      if (Date.UTC(year, 0, 1) >= rangeEndMs) break;
      const month = startMonth;
      const days = hasByday ? bydayDays(year, month, byday) : [startDay];
      for (const day of days) {
        if (day > daysInMonth(year, month)) continue;
        const candidate = Date.UTC(year, month, day, startHour, startMinute, startSecond, startMilli);
        if (candidate < startMs) continue;
        if (candidate >= rangeEndMs) {
          stopped = true;
          break;
        }
        consider(candidate);
        if (stopped) break;
      }
    }
  }
}

function parseRangeBoundMs(value, { end = false } = {}) {
  if (value === undefined || value === null || value === '') return null;
  const raw = typeof value === 'string' ? value.trim() : String(value);
  if (!raw) return null;
  const dateOnly = DATE_ONLY_PATTERN.exec(raw);
  if (dateOnly) {
    const year = Number(dateOnly[1]);
    const month = Number(dateOnly[2]);
    const day = Number(dateOnly[3]);
    if (!validCalendarParts(year, month, day)) throw invalid('查询起止日期无效');
    const ms = Date.UTC(year, month - 1, day);
    return end ? ms + DAY_MS : ms;
  }
  const timed = TIMED_PATTERN.exec(raw);
  if (!timed) throw invalid('查询起止时间无效（需要 ISO 时间或 YYYY-MM-DD）');
  const year = Number(timed[1]);
  const month = Number(timed[2]);
  const day = Number(timed[3]);
  const hour = Number(timed[4]);
  const minute = Number(timed[5]);
  const second = timed[6] === undefined ? 0 : Number(timed[6]);
  if (!validCalendarParts(year, month, day, hour, minute, second)) throw invalid('查询起止时间无效');
  let ms;
  if (timed[8]) {
    ms = Date.parse(raw);
  } else {
    const millisecond = timed[7] === undefined ? 0 : Number(timed[7].padEnd(3, '0').slice(0, 3));
    ms = Date.UTC(year, month - 1, day, hour, minute, second, millisecond);
  }
  if (!Number.isFinite(ms)) throw invalid('查询起止时间无效');
  return ms;
}

function normalizeRange(start, end) {
  const now = Date.now();
  let startMs = parseRangeBoundMs(start, { end: false });
  let endMs = parseRangeBoundMs(end, { end: true });
  if (startMs === null) startMs = now;
  if (endMs === null) endMs = startMs + 30 * DAY_MS;
  if (endMs <= startMs) throw invalid('查询结束时间必须晚于开始时间');
  return { startMs, endMs };
}

function clampLimit(value) {
  if (value === undefined || value === null || value === '') return DEFAULT_OCCURRENCES;
  const number = Number.parseInt(String(value), 10);
  if (!Number.isFinite(number)) return DEFAULT_OCCURRENCES;
  return Math.max(1, Math.min(MAX_OCCURRENCES, number));
}

function storedEvents(doc) {
  return Array.isArray(doc?.events)
    ? doc.events.filter(
        (event) => event && typeof event === 'object' && typeof event.id === 'string' && SAFE_ID.test(event.id),
      )
    : [];
}

function publicEvent(event) {
  return {
    id: String(event?.id ?? ''),
    uid: String(event?.uid ?? ''),
    title: String(event?.title ?? ''),
    description: String(event?.description ?? ''),
    location: String(event?.location ?? ''),
    start: String(event?.start ?? ''),
    end: String(event?.end ?? ''),
    allDay: Boolean(event?.allDay),
    rrule: String(event?.rrule ?? ''),
    attendees: (Array.isArray(event?.attendees) ? event.attendees : []).map((person) => ({
      name: String(person?.name ?? ''),
      email: String(person?.email ?? ''),
    })),
    organizer: event?.organizer?.email
      ? { name: String(event.organizer.name ?? ''), email: String(event.organizer.email) }
      : null,
    source: event?.source === 'ics' ? 'ics' : 'local',
    createdAt: String(event?.createdAt ?? ''),
    updatedAt: String(event?.updatedAt ?? ''),
  };
}

function trimEvents(events) {
  if (events.length <= MAX_EVENTS) return events;
  const ordered = events
    .map((event, index) => ({ event, index }))
    .sort(
      (left, right) =>
        String(left.event.createdAt).localeCompare(String(right.event.createdAt)) || left.index - right.index,
    );
  const drop = new Set(ordered.slice(0, events.length - MAX_EVENTS).map((item) => item.event.id));
  return events.filter((event) => !drop.has(event.id));
}

function normalizeEvent(input, existing, { now, source = 'local', uid: uidOverride } = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalid('事件参数无效');
  const allDay = input.allDay === undefined ? (existing ? existing.allDay : false) : input.allDay;
  if (typeof allDay !== 'boolean') throw invalid('allDay 必须是布尔值');
  const title = cleanText(input.title !== undefined ? input.title : existing?.title, MAX_TITLE, '事件标题');
  if (!title) throw invalid('事件标题不能为空');
  const description = cleanText(
    input.description !== undefined ? input.description : existing?.description ?? '',
    MAX_DESCRIPTION,
    '事件描述',
    { multiline: true },
  );
  const location = cleanText(input.location !== undefined ? input.location : existing?.location ?? '', MAX_LOCATION, '事件地点');
  const rawStart = input.start !== undefined ? input.start : existing?.start;
  const rawEnd = input.end !== undefined ? input.end : existing?.end;
  if (rawStart === undefined || rawStart === null || String(rawStart).trim() === '') throw invalid('缺少开始时间');
  if (rawEnd === undefined || rawEnd === null || String(rawEnd).trim() === '') throw invalid('缺少结束时间');
  let start;
  let end;
  if (allDay) {
    start = parseAllDayDate(rawStart, '开始日期');
    end = parseAllDayDate(rawEnd, '结束日期');
    if (end <= start) throw invalid('结束日期必须晚于开始日期');
  } else {
    start = parseTimedDate(rawStart, '开始时间');
    end = parseTimedDate(rawEnd, '结束时间');
    if (Date.parse(end) <= Date.parse(start)) throw invalid('结束时间必须晚于开始时间');
  }
  const rrule = input.rrule !== undefined ? normalizeRRule(input.rrule) : existing?.rrule || '';
  const attendees = input.attendees !== undefined ? normalizeAttendees(input.attendees) : existing?.attendees || [];
  const organizer = input.organizer !== undefined ? normalizeOrganizer(input.organizer) : existing?.organizer ?? null;
  const stamp = now || new Date().toISOString();
  let uid;
  if (existing?.uid) uid = existing.uid;
  else if (typeof uidOverride === 'string' && uidOverride.trim()) uid = cleanText(uidOverride, MAX_UID, '事件 UID');
  else if (typeof input.uid === 'string' && input.uid.trim()) uid = cleanText(input.uid, MAX_UID, '事件 UID');
  else uid = randomUUID();
  return {
    id: existing?.id || randomUUID(),
    uid,
    title,
    description,
    location,
    start,
    end,
    allDay,
    rrule,
    attendees,
    organizer,
    source: existing ? existing.source : source === 'ics' ? 'ics' : 'local',
    createdAt: existing?.createdAt || stamp,
    updatedAt: stamp,
  };
}

function requireEventId(value) {
  const id = typeof value === 'string' ? value.trim().slice(0, 100) : '';
  if (!id) throw invalid('缺少事件 ID');
  return id;
}

/** One master event by id (throws CALENDAR_NOT_FOUND when absent). */
export async function getEvent(id) {
  const target = requireEventId(id);
  const doc = await calendarStore.read();
  const event = storedEvents(doc).find((item) => item.id === target);
  if (!event) throw new MailError('CALENDAR_NOT_FOUND', '找不到指定的日历事件', { status: 404 });
  return publicEvent(event);
}

/** Create or update an event. Omitted fields keep their stored values on update. */
export async function saveEvent(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalid('事件参数无效');
  const rawId = input.id === undefined || input.id === null ? '' : typeof input.id === 'string' ? input.id.trim() : '';
  if (input.id !== undefined && input.id !== null && typeof input.id !== 'string') throw invalid('事件 ID 无效');
  if (rawId && !SAFE_ID.test(rawId)) throw invalid('事件 ID 无效');
  const now = new Date().toISOString();
  let saved = null;
  await calendarStore.update((current) => {
    const events = storedEvents(current).slice();
    let index = -1;
    if (rawId) {
      index = events.findIndex((event) => event.id === rawId);
      if (index < 0) throw new MailError('CALENDAR_NOT_FOUND', '找不到指定的日历事件', { status: 404 });
    }
    const existing = index >= 0 ? events[index] : null;
    const next = normalizeEvent({ ...input, id: rawId }, existing, { now, source: 'local' });
    if (index >= 0) events[index] = next;
    else events.push(next);
    saved = next;
    return { version: CALENDAR_VERSION, events: trimEvents(events) };
  });
  return publicEvent(saved);
}

/** Delete one event by id. Resolves whether it existed. */
export async function deleteEvent(id) {
  const target = requireEventId(id);
  let removed = false;
  await calendarStore.update((current) => {
    const events = storedEvents(current);
    const next = events.filter((event) => event.id !== target);
    if (next.length === events.length) return undefined;
    removed = true;
    return { version: CALENDAR_VERSION, events: next };
  });
  return removed;
}

function eventMatchesQuery(event, needle) {
  if (!needle) return true;
  const haystack = [
    event.title,
    event.location,
    event.description,
    ...(Array.isArray(event.attendees) ? event.attendees.flatMap((person) => [person.name, person.email]) : []),
    event.organizer?.name || '',
    event.organizer?.email || '',
  ];
  return haystack.some((value) => String(value || '').toLowerCase().includes(needle));
}

/**
 * Expand occurrences overlapping the range. Returns `{ events, total, truncated }`
 * where `events` is limited to `limit` (default 50, max 200) and `total` counts
 * matching occurrences (capped at the internal expansion cap).
 */
export async function queryEvents({ start, end, query = '', limit } = {}) {
  const { startMs, endMs } = normalizeRange(start, end);
  const maximum = clampLimit(limit);
  const needle = String(query ?? '').trim().toLowerCase().slice(0, 200);
  const doc = await calendarStore.read();
  const occurrences = [];
  let total = 0;
  let capHit = false;
  for (const event of storedEvents(doc)) {
    if (!eventMatchesQuery(event, needle)) continue;
    const rule = parseRRuleForExpansion(event.rrule);
    forEachOccurrence(event, rule, startMs, endMs, (occurrenceStart, occurrenceEnd) => {
      total += 1;
      if (occurrences.length < maximum) {
        occurrences.push({
          id: event.id,
          title: event.title,
          location: event.location,
          start: event.allDay ? formatDateOnly(occurrenceStart) : new Date(occurrenceStart).toISOString(),
          end: event.allDay ? formatDateOnly(occurrenceEnd) : new Date(occurrenceEnd).toISOString(),
          allDay: Boolean(event.allDay),
          recurring: Boolean(rule),
          uid: event.uid,
          source: event.source,
        });
      }
      if (total >= MAX_TOTAL_OCCURRENCES) {
        capHit = true;
        return false;
      }
      return true;
    });
    if (capHit) break;
  }
  occurrences.sort((left, right) => {
    const leftMs = left.allDay ? Date.parse(`${left.start}T00:00:00Z`) : Date.parse(left.start);
    const rightMs = right.allDay ? Date.parse(`${right.start}T00:00:00Z`) : Date.parse(right.start);
    return leftMs - rightMs || left.id.localeCompare(right.id);
  });
  return { events: occurrences, total, truncated: total > occurrences.length || capHit };
}

/** Occurrence list (array form) for the given range; see queryEvents for totals. */
export async function listEvents(options = {}) {
  return (await queryEvents(options)).events;
}

/** Import VEVENTs from an .ics document; dedupes by UID. */
export async function importIcs({ ics } = {}) {
  if (typeof ics !== 'string' || !ics.trim()) throw invalid('缺少 ICS 内容');
  if (Buffer.byteLength(ics, 'utf8') > MAX_ICS_BYTES) {
    throw new MailError('PAYLOAD_TOO_LARGE', 'ICS 文件过大（最大 5 MiB）', { status: 413 });
  }
  const parsed = parseIcs(ics);
  let imported = 0;
  let updated = 0;
  let skipped = Math.max(0, parsed.length - MAX_IMPORT_EVENTS);
  const batch = parsed.slice(0, MAX_IMPORT_EVENTS);
  const now = new Date().toISOString();
  await calendarStore.update((current) => {
    let events = storedEvents(current).slice();
    for (const raw of batch) {
      try {
        const uid = typeof raw.uid === 'string' ? raw.uid.trim() : '';
        const conflictIndex = uid ? events.findIndex((event) => event.uid === uid) : -1;
        if (conflictIndex >= 0 && events[conflictIndex].source === 'ics') {
          const next = normalizeEvent(raw, events[conflictIndex], { now, source: 'ics' });
          events[conflictIndex] = next;
          updated += 1;
        } else {
          // No UID conflict, or a local event owns that UID: keep the local
          // event intact and import this one under a fresh UID.
          const uidOverride = conflictIndex >= 0 ? randomUUID() : undefined;
          const next = normalizeEvent(raw, null, { now, source: 'ics', uid: uidOverride });
          events.push(next);
          imported += 1;
        }
      } catch (error) {
        if (error instanceof MailError) {
          skipped += 1;
          continue;
        }
        throw error;
      }
    }
    events = trimEvents(events);
    return { version: CALENDAR_VERSION, events };
  });
  return { imported, updated, skipped };
}

/** Serialize the whole local calendar as one VCALENDAR document. */
export async function exportIcs() {
  const doc = await calendarStore.read();
  return serializeIcs(storedEvents(doc).map(publicEvent));
}

export {
  CALENDAR_VERSION,
  MAX_EVENTS,
  MAX_ATTENDEES,
  MAX_IMPORT_EVENTS,
  MAX_ICS_BYTES,
  MAX_TOTAL_OCCURRENCES,
};
