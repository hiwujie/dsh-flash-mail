// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  escapeIcsText,
  parseContentLine,
  parseIcs,
  parseIcsDateValue,
  serializeIcs,
  unescapeIcsText,
  unfoldIcsLines,
} from '../lib/ics.js';

test('unfoldIcsLines unfolds CRLF/LF continuation lines and strips a leading BOM', () => {
  const lines = unfoldIcsLines('\uFEFFBEGIN:VCALENDAR\r\nSUMMARY:Hello \r\n World\r\nDESCRIPTION:A \r\n B\r\n  C\r\nEND:VCALENDAR\r\n');
  assert.deepEqual(lines, ['BEGIN:VCALENDAR', 'SUMMARY:Hello World', 'DESCRIPTION:A B C', 'END:VCALENDAR', '']);
  assert.deepEqual(unfoldIcsLines('X:one\n\ttwo'), ['X:onetwo']);
});

test('content lines parse names, quoted parameters and values containing colons', () => {
  const prop = parseContentLine('ATTENDEE;CN="Doe, John; Jr";ROLE=REQ-PARTICIPANT:mailto:john@example.com');
  assert.equal(prop.name, 'ATTENDEE');
  assert.equal(prop.params.CN, 'Doe, John; Jr');
  assert.equal(prop.params.ROLE, 'REQ-PARTICIPANT');
  assert.equal(prop.value, 'mailto:john@example.com');
  const summary = parseContentLine('SUMMARY:Time 10:30: done');
  assert.equal(summary.value, 'Time 10:30: done');
  assert.equal(parseContentLine('no colon here'), null);
});

test('parseIcs reads UTC, all-day, TZID, floating and DURATION dates plus attendees/organizer/exdates', () => {
  const ics = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'BEGIN:VEVENT',
    'UID:utc-1',
    'SUMMARY:Team sync',
    'DTSTART:20261222T090000Z',
    'DTEND:20261222T100000Z',
    'RRULE:FREQ=WEEKLY;BYDAY=MO',
    'ATTENDEE;CN="Alice A":mailto:alice@example.com',
    'ATTENDEE:mailto:bob@example.com',
    'ORGANIZER;CN=Bob:mailto:bob@example.com',
    'EXDATE:20261229T090000Z,20270105T090000Z',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'UID:day-1',
    'SUMMARY:Holiday',
    'DTSTART;VALUE=DATE:20261225',
    'DTEND;VALUE=DATE:20261227',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'UID:tz-1',
    'SUMMARY:Shanghai call',
    'DTSTART;TZID=Asia/Shanghai:20261222T090000',
    'DTEND;TZID=Asia/Shanghai:20261222T100000',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'UID:float-1',
    'SUMMARY:Floating',
    'DTSTART:20261222T090000',
    'DURATION:PT1H30M',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'UID:unknown-tz',
    'SUMMARY:Unknown zone',
    'DTSTART;TZID=Not/AZone:20261222T090000',
    'DTEND;TZID=Not/AZone:20261222T093000',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
  const events = parseIcs(ics);
  assert.equal(events.length, 5);

  const utc = events[0];
  assert.equal(utc.uid, 'utc-1');
  assert.equal(utc.title, 'Team sync');
  assert.equal(utc.start, '2026-12-22T09:00:00.000Z');
  assert.equal(utc.end, '2026-12-22T10:00:00.000Z');
  assert.equal(utc.allDay, false);
  assert.equal(utc.rrule, 'FREQ=WEEKLY;BYDAY=MO');
  assert.deepEqual(utc.attendees, [
    { name: 'Alice A', email: 'alice@example.com' },
    { name: '', email: 'bob@example.com' },
  ]);
  assert.deepEqual(utc.organizer, { name: 'Bob', email: 'bob@example.com' });
  assert.deepEqual(utc.exdates, ['2026-12-29T09:00:00.000Z', '2027-01-05T09:00:00.000Z']);

  const allDay = events[1];
  assert.equal(allDay.allDay, true);
  assert.equal(allDay.start, '2026-12-25');
  assert.equal(allDay.end, '2026-12-27');

  const zoned = events[2];
  assert.equal(zoned.start, '2026-12-22T01:00:00.000Z');
  assert.equal(zoned.end, '2026-12-22T02:00:00.000Z');

  const floating = events[3];
  assert.equal(floating.start, '2026-12-22T09:00:00.000Z');
  assert.equal(floating.end, '2026-12-22T10:30:00.000Z', 'DURATION supplies the end');

  assert.equal(events[4].start, '2026-12-22T09:00:00.000Z', 'unknown TZID falls back to UTC');
  assert.equal(events[4].end, '2026-12-22T09:30:00.000Z');
});

test('parseIcs ignores nested VALARM blocks and unescapes text values', () => {
  const ics = [
    'BEGIN:VCALENDAR',
    'BEGIN:VEVENT',
    'UID:alarm-1',
    'SUMMARY:Outer\\, title\\; with\\nnewline',
    'DESCRIPTION:First line\\nSecond line',
    'LOCATION:Room 1',
    'DTSTART:20261222T090000Z',
    'DTEND:20261222T100000Z',
    'BEGIN:VALARM',
    'ACTION:DISPLAY',
    'SUMMARY:Alarm summary must be ignored',
    'DESCRIPTION:Alarm description',
    'TRIGGER:-PT15M',
    'END:VALARM',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
  const [event] = parseIcs(ics);
  assert.equal(event.title, 'Outer, title; with\nnewline');
  assert.equal(event.description, 'First line\nSecond line');
  assert.equal(event.location, 'Room 1');
  assert.deepEqual(parseIcs('not an ics file'), []);
  assert.deepEqual(parseIcs(''), []);
});

test('escape/unescape helpers round-trip commas, semicolons, newlines and backslashes', () => {
  const original = 'a, b; c\\d\nnext';
  const escaped = escapeIcsText(original);
  assert.equal(escaped, 'a\\, b\\; c\\\\d\\nnext');
  assert.equal(unescapeIcsText(escaped), original);
  assert.equal(unescapeIcsText('x\\Ny'), 'x\ny');
});

test('serializeIcs writes a CRLF VCALENDAR with escaped values, folding, UTC and all-day forms', () => {
  const events = [
    {
      id: 'e1',
      uid: 'uid-1',
      title: 'Planning, review; Q4',
      description: 'Line 1\nLine 2, with comma; and semicolon',
      location: 'Room 1, floor 2',
      start: '2026-12-22T09:00:00.000Z',
      end: '2026-12-22T10:00:00.000Z',
      allDay: false,
      rrule: 'FREQ=WEEKLY;BYDAY=MO',
      attendees: [{ name: 'Alice A', email: 'alice@example.com' }],
      organizer: { name: 'Bob', email: 'bob@example.com' },
    },
    {
      id: 'e2',
      uid: 'uid-2',
      title: 'Holiday',
      description: '',
      location: '',
      start: '2026-12-25',
      end: '2026-12-26',
      allDay: true,
      rrule: '',
      attendees: [],
      organizer: null,
    },
    {
      id: 'e3',
      uid: 'uid-3',
      title: `Long title ${'x'.repeat(160)}`,
      description: '',
      location: '',
      start: '2026-12-28T08:00:00.000Z',
      end: '2026-12-28T09:00:00.000Z',
      allDay: false,
      rrule: '',
      attendees: [],
      organizer: null,
    },
  ];
  const text = serializeIcs(events, { now: new Date('2026-12-22T00:00:00Z') });
  assert.equal(text.startsWith('BEGIN:VCALENDAR\r\n'), true);
  assert.equal(text.endsWith('END:VCALENDAR\r\n'), true);
  assert.equal(text.replace(/\r\n/g, '').includes('\n'), false, 'every newline is CRLF');
  assert.ok(text.includes('DTSTAMP:20261222T000000Z'));
  assert.ok(text.includes('DTSTART:20261222T090000Z\r\nDTEND:20261222T100000Z'));
  assert.ok(text.includes('DTSTART;VALUE=DATE:20261225\r\nDTEND;VALUE=DATE:20261226'));
  assert.ok(text.includes('SUMMARY:Planning\\, review\\; Q4'));
  assert.ok(text.includes('DESCRIPTION:Line 1\\nLine 2\\, with comma\\; and semicolon'));
  assert.ok(text.includes('LOCATION:Room 1\\, floor 2'));
  assert.ok(text.includes('RRULE:FREQ=WEEKLY;BYDAY=MO'));
  assert.ok(text.includes('ATTENDEE;CN="Alice A":mailto:alice@example.com'));
  assert.ok(text.includes('ORGANIZER;CN="Bob":mailto:bob@example.com'));
  const physical = text.split('\r\n').filter(Boolean);
  assert.equal(physical.every((line) => line.length <= 75), true, 'long lines are folded at 75 characters');

  const parsed = parseIcs(text);
  assert.equal(parsed.length, 3);
  assert.equal(parsed[0].title, events[0].title);
  assert.equal(parsed[0].description, events[0].description);
  assert.equal(parsed[0].location, events[0].location);
  assert.equal(parsed[0].start, events[0].start);
  assert.equal(parsed[0].end, events[0].end);
  assert.equal(parsed[0].rrule, events[0].rrule);
  assert.deepEqual(parsed[0].attendees, events[0].attendees);
  assert.deepEqual(parsed[0].organizer, events[0].organizer);
  assert.equal(parsed[1].allDay, true);
  assert.equal(parsed[1].start, '2026-12-25');
  assert.equal(parsed[1].end, '2026-12-26');
  assert.equal(parsed[2].title, events[2].title);
});

test('parseIcsDateValue handles each supported date form and rejects bad dates', () => {
  assert.deepEqual(parseIcsDateValue('20261222', { VALUE: 'DATE' }), {
    allDay: true,
    value: '2026-12-22',
    ms: Date.UTC(2026, 11, 22),
  });
  assert.equal(parseIcsDateValue('20261222T090000Z').value, '2026-12-22T09:00:00.000Z');
  assert.equal(parseIcsDateValue('20261222T090000', { TZID: 'Asia/Shanghai' }).value, '2026-12-22T01:00:00.000Z');
  assert.equal(parseIcsDateValue('2026-02-30T09:00:00Z'), null);
  assert.equal(parseIcsDateValue('garbage'), null);
  assert.equal(parseIcsDateValue(''), null);
});
