// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin

/**
 * Minimal RFC 5545 .ics reader/writer for VEVENTs. It unfolds folded lines,
 * parses content lines and parameters, converts UTC / date-only / TZID date
 * forms (unknown time zones fall back to UTC), and serializes events back to a
 * VCALENDAR. Content is treated strictly as untrusted text: nothing is
 * evaluated, and callers validate/strip values before storing them.
 */
const CRLF = '\r\n';
const DAY_MS = 24 * 60 * 60 * 1000;

/** Unfold RFC 5545 folded lines (CRLF/LF followed by one space or tab). */
export function unfoldIcsLines(text) {
  const normalized = String(text ?? '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n');
  const logical = [];
  for (const line of normalized.split('\n')) {
    if ((line.startsWith(' ') || line.startsWith('\t')) && logical.length) {
      logical[logical.length - 1] += line.slice(1);
    } else {
      logical.push(line);
    }
  }
  return logical;
}

/** Parse one `NAME;PARAM=VAL:value` content line. Returns null when malformed. */
export function parseContentLine(line) {
  let colon = -1;
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (char === '"') quoted = !quoted;
    else if (char === ':' && !quoted) {
      colon = index;
      break;
    }
  }
  if (colon < 0) return null;
  const head = line.slice(0, colon);
  const value = line.slice(colon + 1);
  const parts = [];
  let current = '';
  quoted = false;
  for (const char of head) {
    if (char === '"') {
      quoted = !quoted;
      current += char;
    } else if (char === ';' && !quoted) {
      parts.push(current);
      current = '';
    } else {
      current += char;
    }
  }
  parts.push(current);
  const name = parts[0].trim().toUpperCase();
  if (!name) return null;
  const params = {};
  for (const part of parts.slice(1)) {
    const equals = part.indexOf('=');
    if (equals < 0) continue;
    const key = part.slice(0, equals).trim().toUpperCase();
    let valuePart = part.slice(equals + 1).trim();
    if (valuePart.startsWith('"') && valuePart.endsWith('"') && valuePart.length >= 2) {
      valuePart = valuePart.slice(1, -1);
    }
    if (key) params[key] = valuePart;
  }
  return { name, params, value };
}

/** Unescape RFC 5545 TEXT: \\n, \\N, \\\\, \\, and \\;. */
export function unescapeIcsText(value) {
  return String(value ?? '').replace(/\\([\\;,nN])/g, (_, char) => (char === 'n' || char === 'N' ? '\n' : char));
}

/** Escape TEXT for serialization. */
export function escapeIcsText(value) {
  return String(value ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/\r\n?/g, '\n')
    .replace(/\n/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,');
}

function validDateParts(year, month, day, hour = 0, minute = 0, second = 0) {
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

function isValidTimeZone(timeZone) {
  if (!timeZone) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone }).format(new Date(0));
    return true;
  } catch {
    return false;
  }
}

function timeZoneOffsetMs(timeZone, date) {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const parts = {};
  for (const part of formatter.formatToParts(date)) {
    if (part.type !== 'literal') parts[part.type] = part.value;
  }
  const asUtc = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour),
    Number(parts.minute),
    Number(parts.second),
  );
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

/** Convert wall-clock components in a time zone to UTC epoch ms (unknown TZ => UTC). */
export function zonedTimeToUtcMs({ year, month, day, hour = 0, minute = 0, second = 0 }, timeZone) {
  const wall = Date.UTC(year, month - 1, day, hour, minute, second);
  if (!isValidTimeZone(timeZone)) return wall;
  let guess = wall;
  for (let index = 0; index < 3; index += 1) {
    const offset = timeZoneOffsetMs(timeZone, new Date(guess));
    const next = wall - offset;
    if (next === guess) break;
    guess = next;
  }
  return guess;
}

/**
 * Parse a DTSTART/DTEND/EXDATE value. Returns `{ allDay, value, ms }` where
 * value is YYYY-MM-DD for date-only values or an ISO UTC string otherwise,
 * and null when the value cannot be understood.
 */
export function parseIcsDateValue(value, params = {}) {
  const raw = String(value ?? '').trim();
  if (!raw) return null;
  const type = String(params.VALUE || '').toUpperCase();
  if (type === 'DATE' || /^\d{8}$/.test(raw) || /^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    const match = /^(\d{4})(\d{2})(\d{2})$/.exec(raw) || /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
    if (!match) return null;
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    if (!validDateParts(year, month, day)) return null;
    return { allDay: true, value: `${match[1]}-${match[2]}-${match[3]}`, ms: Date.UTC(year, month - 1, day) };
  }
  let match = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z)?$/.exec(raw);
  if (match) {
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const hour = Number(match[4]);
    const minute = Number(match[5]);
    const second = Number(match[6]);
    if (!validDateParts(year, month, day, hour, minute, second)) return null;
    const zone = params.TZID;
    const ms = match[7]
      ? Date.UTC(year, month - 1, day, hour, minute, second)
      : zone
        ? zonedTimeToUtcMs({ year, month, day, hour, minute, second }, zone)
        : Date.UTC(year, month - 1, day, hour, minute, second);
    return { allDay: false, value: new Date(ms).toISOString(), ms };
  }
  // Tolerate ISO-style values from lenient producers.
  match = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d{1,9})?)?(Z|[+-]\d{2}:?\d{2})?$/.exec(raw);
  if (match) {
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    if (match[4] === undefined) {
      if (!validDateParts(year, month, day)) return null;
      return { allDay: true, value: `${match[1]}-${match[2]}-${match[3]}`, ms: Date.UTC(year, month - 1, day) };
    }
    const hour = Number(match[4]);
    const minute = Number(match[5]);
    const second = match[6] === undefined ? 0 : Number(match[6]);
    if (!validDateParts(year, month, day, hour, minute, second)) return null;
    const zone = params.TZID;
    let ms;
    if (match[7]) {
      ms = Date.parse(raw);
    } else if (zone) {
      ms = zonedTimeToUtcMs({ year, month, day, hour, minute, second }, zone);
    } else {
      ms = Date.UTC(year, month - 1, day, hour, minute, second);
    }
    if (!Number.isFinite(ms)) return null;
    return { allDay: false, value: new Date(ms).toISOString(), ms };
  }
  return null;
}

function parseDurationMs(value) {
  const match = /^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(String(value || '').trim().toUpperCase());
  if (!match) return null;
  const weeks = Number(match[1] || 0);
  const days = Number(match[2] || 0);
  const hours = Number(match[3] || 0);
  const minutes = Number(match[4] || 0);
  const seconds = Number(match[5] || 0);
  return (((weeks * 7 + days) * 24 + hours) * 60 + minutes) * 60 * 1000 + seconds * 1000;
}

function parseAddress(value, params = {}) {
  let email = String(value ?? '').trim();
  if (/^mailto:/i.test(email)) email = email.slice('mailto:'.length);
  else if (/^[a-z][a-z0-9+.-]*:/i.test(email)) {
    const colon = email.indexOf(':');
    email = email.slice(colon + 1);
  }
  return { name: unescapeIcsText(params.CN || '').trim(), email: email.trim() };
}

function buildParsedEvent(properties) {
  const first = (name) => properties.find((prop) => prop.name === name) || null;
  const all = (name) => properties.filter((prop) => prop.name === name);
  const dtstartProp = first('DTSTART');
  const dtendProp = first('DTEND');
  const durationProp = first('DURATION');
  const start = dtstartProp ? parseIcsDateValue(dtstartProp.value, dtstartProp.params) : null;
  const endParsed = dtendProp ? parseIcsDateValue(dtendProp.value, dtendProp.params) : null;
  let startValue = '';
  let endValue = '';
  let allDay = Boolean(start?.allDay);
  if (start) {
    if (start.allDay) {
      startValue = start.value;
      if (endParsed?.allDay) endValue = endParsed.value;
      else if (endParsed && !endParsed.allDay) endValue = endParsed.value.slice(0, 10);
      else endValue = new Date(start.ms + DAY_MS).toISOString().slice(0, 10);
    } else {
      startValue = start.value;
      if (endParsed && !endParsed.allDay) {
        endValue = endParsed.value;
      } else if (endParsed && endParsed.allDay) {
        endValue = new Date(endParsed.ms).toISOString();
      } else if (durationProp) {
        const durationMs = parseDurationMs(durationProp.value);
        endValue = durationMs !== null && durationMs > 0 ? new Date(start.ms + durationMs).toISOString() : '';
      } else {
        endValue = new Date(start.ms + 60 * 60 * 1000).toISOString();
      }
    }
  }
  const attendees = all('ATTENDEE').map((prop) => parseAddress(prop.value, prop.params));
  const organizerProp = first('ORGANIZER');
  const exdates = [];
  for (const prop of all('EXDATE')) {
    for (const part of String(prop.value).split(',')) {
      const parsed = parseIcsDateValue(part.trim(), prop.params);
      if (parsed) exdates.push(parsed.value);
    }
  }
  return {
    uid: unescapeIcsText(first('UID')?.value ?? '').trim(),
    title: unescapeIcsText(first('SUMMARY')?.value ?? '').trim(),
    description: unescapeIcsText(first('DESCRIPTION')?.value ?? ''),
    location: unescapeIcsText(first('LOCATION')?.value ?? '').trim(),
    start: startValue,
    end: endValue,
    allDay,
    rrule: String(first('RRULE')?.value ?? '').trim(),
    attendees,
    organizer: organizerProp ? parseAddress(organizerProp.value, organizerProp.params) : null,
    exdates,
  };
}

/** Parse all VEVENTs from an .ics document. Malformed properties are skipped, never evaluated. */
export function parseIcs(text) {
  const events = [];
  let inEvent = false;
  let nested = 0;
  let properties = [];
  for (const line of unfoldIcsLines(text)) {
    if (!line.trim()) continue;
    const prop = parseContentLine(line);
    if (!prop) continue;
    if (prop.name === 'BEGIN') {
      if (!inEvent && prop.value.trim().toUpperCase() === 'VEVENT') {
        inEvent = true;
        nested = 0;
        properties = [];
      } else if (inEvent) {
        nested += 1;
      }
      continue;
    }
    if (prop.name === 'END') {
      if (inEvent && nested > 0) {
        nested -= 1;
        continue;
      }
      if (inEvent && prop.value.trim().toUpperCase() === 'VEVENT') {
        events.push(buildParsedEvent(properties));
        inEvent = false;
        nested = 0;
        properties = [];
      }
      continue;
    }
    if (inEvent && nested === 0) properties.push(prop);
  }
  return events;
}

function compactDate(value) {
  return String(value).replace(/-/g, '');
}

function compactUtc(date) {
  return `${date.getUTCFullYear()}${String(date.getUTCMonth() + 1).padStart(2, '0')}${String(date.getUTCDate()).padStart(2, '0')}T${String(date.getUTCHours()).padStart(2, '0')}${String(date.getUTCMinutes()).padStart(2, '0')}${String(date.getUTCSeconds()).padStart(2, '0')}Z`;
}

function quoteParam(value) {
  return `"${String(value ?? '').replace(/[\r\n"]/g, ' ')}"`;
}

function foldLine(line, limit = 75) {
  const text = String(line);
  if (text.length <= limit) return [text];
  const chunks = [text.slice(0, limit)];
  let index = limit;
  while (index < text.length) {
    chunks.push(` ${text.slice(index, index + limit - 1)}`);
    index += limit - 1;
  }
  return chunks;
}

/**
 * Serialize calendar events to a VCALENDAR document. Accepts both the stored
 * event shape and objects with the same fields.
 */
export function serializeIcs(events = [], { now = new Date() } = {}) {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//dsh-flash-mail//dsh-flash-mail Calendar//EN', 'CALSCALE:GREGORIAN'];
  const stamp = compactUtc(now instanceof Date ? now : new Date(now));
  for (const event of Array.isArray(events) ? events : []) {
    let startLine;
    let endLine;
    if (event.allDay) {
      startLine = `DTSTART;VALUE=DATE:${compactDate(event.start)}`;
      endLine = `DTEND;VALUE=DATE:${compactDate(event.end)}`;
    } else {
      startLine = `DTSTART:${compactUtc(new Date(event.start))}`;
      endLine = `DTEND:${compactUtc(new Date(event.end))}`;
    }
    lines.push('BEGIN:VEVENT');
    lines.push(`UID:${escapeIcsText(event.uid || event.id || '')}`);
    lines.push(`DTSTAMP:${stamp}`);
    lines.push(startLine);
    lines.push(endLine);
    lines.push(`SUMMARY:${escapeIcsText(event.title || '')}`);
    if (event.description) lines.push(`DESCRIPTION:${escapeIcsText(event.description)}`);
    if (event.location) lines.push(`LOCATION:${escapeIcsText(event.location)}`);
    if (event.rrule) lines.push(`RRULE:${event.rrule}`);
    if (event.organizer?.email) {
      const name = event.organizer.name ? `;CN=${quoteParam(event.organizer.name)}` : '';
      lines.push(`ORGANIZER${name}:mailto:${event.organizer.email}`);
    }
    for (const attendee of Array.isArray(event.attendees) ? event.attendees : []) {
      if (!attendee?.email) continue;
      const name = attendee.name ? `;CN=${quoteParam(attendee.name)}` : '';
      lines.push(`ATTENDEE${name}:mailto:${attendee.email}`);
    }
    lines.push('END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return `${lines.flatMap((line) => foldLine(line)).join(CRLF)}${CRLF}`;
}

export { DAY_MS };
