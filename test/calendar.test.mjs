// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  deleteEvent,
  exportIcs,
  getEvent,
  importIcs,
  listEvents,
  queryEvents,
  saveEvent,
} from '../lib/calendar.js';
import { parseIcs } from '../lib/ics.js';

async function withTempHome(run) {
  const previous = process.env.FLASH_MAIL_HOME;
  const directory = await mkdtemp(join(tmpdir(), 'dsh-flash-mail-calendar-'));
  process.env.FLASH_MAIL_HOME = directory;
  try {
    return await run(directory);
  } finally {
    if (previous === undefined) delete process.env.FLASH_MAIL_HOME;
    else process.env.FLASH_MAIL_HOME = previous;
    await rm(directory, { recursive: true, force: true });
  }
}

function icsDocument(events) {
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', ...events, 'END:VCALENDAR', ''].join('\r\n');
}

test('saveEvent validates and normalizes fields, updates selectively and deletes', async () => {
  await withTempHome(async () => {
    const created = await saveEvent({
      title: '  Standup\u0000  ',
      description: 'Line1\r\nLine2\u0000',
      location: 'Room 1\n',
      start: '2026-12-22T09:00:00Z',
      end: '2026-12-22T10:00:00Z',
      attendees: 'Alice <alice@example.com>, bob@example.com',
      organizer: { name: 'Carol', email: 'carol@example.com' },
      rrule: 'RRULE:FREQ=DAILY;COUNT=3',
      source: 'ics',
    });
    assert.deepEqual(Object.keys(created), [
      'id',
      'uid',
      'title',
      'description',
      'location',
      'start',
      'end',
      'allDay',
      'rrule',
      'attendees',
      'organizer',
      'source',
      'createdAt',
      'updatedAt',
    ]);
    assert.equal(created.title, 'Standup');
    assert.equal(created.description, 'Line1\nLine2');
    assert.equal(created.location, 'Room 1');
    assert.equal(created.start, '2026-12-22T09:00:00.000Z');
    assert.equal(created.end, '2026-12-22T10:00:00.000Z');
    assert.equal(created.allDay, false);
    assert.equal(created.rrule, 'FREQ=DAILY;COUNT=3');
    assert.deepEqual(created.attendees, [
      { name: 'Alice', email: 'alice@example.com' },
      { name: '', email: 'bob@example.com' },
    ]);
    assert.deepEqual(created.organizer, { name: 'Carol', email: 'carol@example.com' });
    assert.equal(created.source, 'local', 'saveEvent never creates ics-source events');
    assert.ok(created.id && created.uid && created.createdAt && created.updatedAt);
    assert.deepEqual(await getEvent(created.id), created);

    const updated = await saveEvent({ id: created.id, title: 'Renamed' });
    assert.equal(updated.id, created.id);
    assert.equal(updated.uid, created.uid, 'uid is preserved on update');
    assert.equal(updated.title, 'Renamed');
    assert.equal(updated.start, created.start);
    assert.equal(updated.description, 'Line1\nLine2');
    assert.equal(updated.rrule, created.rrule);
    assert.equal(updated.source, 'local');
    assert.equal(updated.createdAt, created.createdAt);
    assert.equal('updatedAt' in updated, true);
    assert.deepEqual(await getEvent(created.id), updated);

    const allDay = await saveEvent({ title: 'Holiday', start: '2026-12-25', end: '2026-12-26', allDay: true });
    assert.equal(allDay.allDay, true);
    assert.equal(allDay.start, '2026-12-25');
    assert.equal(allDay.end, '2026-12-26');

    const invalidInputs = [
      {},
      { title: '', start: '2026-12-22T09:00:00Z', end: '2026-12-22T10:00:00Z' },
      { title: 'x'.repeat(501), start: '2026-12-22T09:00:00Z', end: '2026-12-22T10:00:00Z' },
      { title: 'T', start: '2026-12-22T09:00:00Z', end: '2026-12-22T10:00:00Z', description: 'd'.repeat(10001) },
      { title: 'T', start: '2026-12-22T09:00:00Z', end: '2026-12-22T10:00:00Z', location: 'l'.repeat(501) },
      { title: 'T', start: '2026-12-22T10:00:00Z', end: '2026-12-22T09:00:00Z' },
      { title: 'T', start: '2026-12-22', end: '2026-12-23' },
      { title: 'T', start: '2026-02-30T09:00:00Z', end: '2026-02-30T10:00:00Z' },
      { title: 'T', start: '2026-12-25', end: '2026-12-25', allDay: true },
      { title: 'T', start: '2026-12-25', end: '2026-12-26', allDay: 'yes' },
      { title: 'T', start: '2026-12-25T00:00:00Z', end: '2026-12-26', allDay: true },
      { title: 'T', start: '2026-12-22T09:00:00Z', end: '2026-12-22T10:00:00Z', rrule: 'FREQ=HOURLY' },
      { title: 'T', start: '2026-12-22T09:00:00Z', end: '2026-12-22T10:00:00Z', rrule: 'COUNT=3' },
      { title: 'T', start: '2026-12-22T09:00:00Z', end: '2026-12-22T10:00:00Z', rrule: 'FREQ=DAILY;BYDAY=XX' },
      { title: 'T', start: '2026-12-22T09:00:00Z', end: '2026-12-22T10:00:00Z', rrule: `FREQ=DAILY;${'X'.repeat(500)}` },
      { title: 'T', start: '2026-12-22T09:00:00Z', end: '2026-12-22T10:00:00Z', attendees: ['not-an-email'] },
      {
        title: 'T',
        start: '2026-12-22T09:00:00Z',
        end: '2026-12-22T10:00:00Z',
        attendees: Array.from({ length: 101 }, (_, index) => `user${index}@example.com`),
      },
      { title: 'T', start: '2026-12-22T09:00:00Z', end: '2026-12-22T10:00:00Z', organizer: 'bad-email' },
    ];
    for (const input of invalidInputs) {
      await assert.rejects(() => saveEvent(input), (error) => error.code === 'MAIL_INVALID' && error.status === 400, JSON.stringify(input).slice(0, 60));
    }
    await assert.rejects(() => saveEvent({ id: 'missing', title: 'X', start: '2026-12-22T09:00:00Z', end: '2026-12-22T10:00:00Z' }), (error) => error.code === 'CALENDAR_NOT_FOUND' && error.status === 404);
    await assert.rejects(() => getEvent('missing'), (error) => error.code === 'CALENDAR_NOT_FOUND' && error.status === 404);
    await assert.rejects(() => getEvent(''), (error) => error.code === 'MAIL_INVALID');
    await assert.rejects(() => deleteEvent(''), (error) => error.code === 'MAIL_INVALID');

    assert.equal(await deleteEvent(created.id), true);
    assert.equal(await deleteEvent(created.id), false);
    await assert.rejects(() => getEvent(created.id), (error) => error.code === 'CALENDAR_NOT_FOUND');
  });
});

test('listEvents expands occurrences in range with all-day handling, filtering and limits', async () => {
  await withTempHome(async () => {
    const timed = await saveEvent({
      title: 'Standup',
      location: 'Room A',
      start: '2026-12-22T09:00:00Z',
      end: '2026-12-22T10:00:00Z',
    });
    const allDay = await saveEvent({ title: 'Holiday', start: '2026-12-25', end: '2026-12-26', allDay: true });

    const range = await queryEvents({ start: '2026-12-22', end: '2026-12-26' });
    assert.equal(range.total, 2);
    assert.equal(range.truncated, false);
    assert.deepEqual(range.events.map((event) => event.id), [timed.id, allDay.id]);
    assert.deepEqual(Object.keys(range.events[0]).sort(), ['allDay', 'end', 'id', 'location', 'recurring', 'source', 'start', 'title', 'uid']);
    assert.equal(range.events[0].start, '2026-12-22T09:00:00.000Z');
    assert.equal(range.events[0].end, '2026-12-22T10:00:00.000Z');
    assert.equal(range.events[0].allDay, false);
    assert.equal(range.events[0].recurring, false);
    assert.equal(range.events[0].source, 'local');
    assert.equal(range.events[1].start, '2026-12-25');
    assert.equal(range.events[1].end, '2026-12-26');
    assert.equal(range.events[1].allDay, true);

    const narrow = await listEvents({ start: '2026-12-23T00:00:00Z', end: '2026-12-25T00:00:00Z' });
    assert.deepEqual(narrow, [], 'events outside the range are not returned');
    const limited = await queryEvents({ start: '2026-12-22', end: '2026-12-26', limit: 1 });
    assert.equal(limited.events.length, 1);
    assert.equal(limited.total, 2);
    assert.equal(limited.truncated, true);

    assert.equal((await listEvents({ start: '2026-12-22', end: '2026-12-26', query: 'stand' })).length, 1);
    assert.equal((await listEvents({ start: '2026-12-22', end: '2026-12-26', query: 'room a' })).length, 1);
    assert.equal((await listEvents({ start: '2026-12-22', end: '2026-12-26', query: 'nothing' })).length, 0);

    const now = Date.now();
    await saveEvent({
      title: 'Soon',
      start: new Date(now + 2 * 24 * 3600 * 1000).toISOString(),
      end: new Date(now + 2 * 24 * 3600 * 1000 + 3600 * 1000).toISOString(),
    });
    await saveEvent({
      title: 'Far',
      start: new Date(now + 40 * 24 * 3600 * 1000).toISOString(),
      end: new Date(now + 40 * 24 * 3600 * 1000 + 3600 * 1000).toISOString(),
    });
    const defaults = await listEvents();
    assert.equal(defaults.some((event) => event.title === 'Soon'), true);
    assert.equal(defaults.some((event) => event.title === 'Far'), false);

    await assert.rejects(() => listEvents({ start: 'not-a-date' }), (error) => error.code === 'MAIL_INVALID');
    await assert.rejects(() => listEvents({ start: '2026-12-26', end: '2026-12-22' }), (error) => error.code === 'MAIL_INVALID');
    await assert.rejects(() => listEvents({ start: '2026-02-30' }), (error) => error.code === 'MAIL_INVALID');
  });
});

test('recurrence expands daily, weekly, monthly and yearly rules with COUNT, UNTIL, INTERVAL and BYDAY', async () => {
  await withTempHome(async () => {
    const base = (start, end, rrule) => saveEvent({ title: rrule, start, end, rrule });

    await base('2026-12-22T09:00:00Z', '2026-12-22T10:00:00Z', 'FREQ=DAILY;COUNT=3');
    const daily = await listEvents({ start: '2026-12-22T00:00:00Z', end: '2026-12-30T00:00:00Z', query: 'COUNT=3' });
    assert.deepEqual(daily.map((event) => event.start), [
      '2026-12-22T09:00:00.000Z',
      '2026-12-23T09:00:00.000Z',
      '2026-12-24T09:00:00.000Z',
    ]);
    assert.equal(daily.every((event) => event.recurring === true), true);
    assert.equal(new Set(daily.map((event) => event.id)).size, 1, 'occurrences keep the master id');

    await base('2026-12-22T09:00:00Z', '2026-12-22T10:00:00Z', 'FREQ=DAILY;INTERVAL=2;UNTIL=20261228T090000Z');
    const untilDaily = await listEvents({ start: '2026-12-22T00:00:00Z', end: '2027-01-05T00:00:00Z', query: 'UNTIL' });
    assert.deepEqual(untilDaily.map((event) => event.start.slice(0, 10)), ['2026-12-22', '2026-12-24', '2026-12-26', '2026-12-28']);

    const weekly = await base('2026-12-22T09:00:00Z', '2026-12-22T10:00:00Z', 'FREQ=WEEKLY;BYDAY=MO,WE;COUNT=4');
    const weeklyEvents = await listEvents({ start: '2026-12-22T00:00:00Z', end: '2027-01-10T00:00:00Z', query: 'BYDAY' });
    assert.deepEqual(
      weeklyEvents.map((event) => event.start.slice(0, 10)),
      ['2026-12-23', '2026-12-28', '2026-12-30', '2027-01-04'],
      'the week containing DTSTART uses Monday-first BYDAY order and never precedes DTSTART',
    );
    assert.equal(weeklyEvents.every((event) => event.id === weekly.id), true);

    await base('2026-01-31T09:00:00Z', '2026-01-31T10:00:00Z', 'FREQ=MONTHLY;COUNT=3');
    const monthly = await listEvents({ start: '2026-01-01T00:00:00Z', end: '2026-06-01T00:00:00Z', query: 'MONTHLY;COUNT' });
    assert.deepEqual(monthly.map((event) => event.start.slice(0, 10)), ['2026-01-31', '2026-03-31', '2026-05-31']);

    await base('2026-01-05T09:00:00Z', '2026-01-05T10:00:00Z', 'FREQ=MONTHLY;BYDAY=1MO;COUNT=3');
    const monthlyByday = await listEvents({ start: '2026-01-01T00:00:00Z', end: '2026-04-01T00:00:00Z', query: '1MO' });
    assert.deepEqual(monthlyByday.map((event) => event.start.slice(0, 10)), ['2026-01-05', '2026-02-02', '2026-03-02']);

    await base('2024-02-29T09:00:00Z', '2024-02-29T10:00:00Z', 'FREQ=YEARLY;COUNT=2');
    const yearly = await listEvents({ start: '2024-01-01T00:00:00Z', end: '2029-01-01T00:00:00Z', query: 'YEARLY' });
    assert.deepEqual(yearly.map((event) => event.start.slice(0, 10)), ['2024-02-29', '2028-02-29']);

    await saveEvent({
      title: 'All-day repeat',
      start: '2026-12-22',
      end: '2026-12-23',
      allDay: true,
      rrule: 'FREQ=DAILY;COUNT=2',
    });
    const allDayRepeat = await listEvents({ start: '2026-12-22', end: '2026-12-25', query: 'All-day' });
    assert.deepEqual(
      allDayRepeat.map((event) => [event.start, event.end]),
      [
        ['2026-12-22', '2026-12-23'],
        ['2026-12-23', '2026-12-24'],
      ],
    );
  });
});

test('importIcs imports, updates by UID, handles local conflicts and invalid events, and exports round-trip', async () => {
  await withTempHome(async () => {
    const ics = icsDocument([
      'BEGIN:VEVENT',
      'UID:ics-1',
      'SUMMARY:Roadmap review',
      'DTSTART:20261222T090000Z',
      'DTEND:20261222T100000Z',
      'RRULE:FREQ=WEEKLY;BYDAY=TU;COUNT=2',
      'ATTENDEE;CN=Alice:mailto:alice@example.com',
      'ORGANIZER;CN=Bob:mailto:bob@example.com',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:ics-2',
      'SUMMARY:Offsite',
      'DTSTART;VALUE=DATE:20261224',
      'DTEND;VALUE=DATE:20261226',
      'LOCATION:HQ',
      'END:VEVENT',
    ]);
    assert.deepEqual(await importIcs({ ics }), { imported: 2, updated: 0, skipped: 0 });
    const occurrences = await listEvents({ start: '2026-12-20', end: '2026-12-31' });
    assert.equal(occurrences.length, 3);
    assert.equal(occurrences.every((event) => event.source === 'ics'), true);
    const roadmap = occurrences.filter((event) => event.title === 'Roadmap review');
    assert.deepEqual(roadmap.map((event) => event.start), ['2026-12-22T09:00:00.000Z', '2026-12-29T09:00:00.000Z']);
    assert.equal(roadmap[0].recurring, true);
    const offsite = occurrences.find((event) => event.title === 'Offsite');
    assert.equal(offsite.allDay, true);
    assert.equal(offsite.start, '2026-12-24');
    assert.equal(offsite.end, '2026-12-26');

    const master = await getEvent(roadmap[0].id);
    assert.equal(master.rrule, 'FREQ=WEEKLY;BYDAY=TU;COUNT=2');
    assert.deepEqual(master.attendees, [{ name: 'Alice', email: 'alice@example.com' }]);
    assert.deepEqual(master.organizer, { name: 'Bob', email: 'bob@example.com' });
    assert.equal(master.description, '');

    const exported = await exportIcs();
    assert.equal(exported.startsWith('BEGIN:VCALENDAR\r\n'), true);
    const reparsed = parseIcs(exported);
    assert.equal(reparsed.length, 2);
    assert.equal(reparsed.some((event) => event.uid === 'ics-1' && event.title === 'Roadmap review'), true);
    assert.equal(reparsed.some((event) => event.uid === 'ics-2' && event.allDay === true), true);

    const changed = ics.replace('SUMMARY:Roadmap review', 'SUMMARY:Roadmap v2').replace('SUMMARY:Offsite', 'SUMMARY:Offsite 2');
    assert.deepEqual(await importIcs({ ics: changed }), { imported: 0, updated: 2, skipped: 0 });
    const afterUpdate = await listEvents({ start: '2026-12-20', end: '2026-12-31' });
    assert.equal(afterUpdate.filter((event) => event.title === 'Roadmap v2').length, 2);
    assert.equal(afterUpdate.some((event) => event.title === 'Offsite 2'), true);
    assert.equal(afterUpdate.length, 3, 'updating by UID does not duplicate events');

    const local = await saveEvent({ title: 'Local event', start: '2026-12-22T11:00:00Z', end: '2026-12-22T12:00:00Z', uid: 'shared-uid' });
    assert.equal(local.uid, 'shared-uid');
    const conflict = icsDocument([
      'BEGIN:VEVENT',
      'UID:shared-uid',
      'SUMMARY:Imported conflict',
      'DTSTART:20261222T130000Z',
      'DTEND:20261222T140000Z',
      'END:VEVENT',
    ]);
    assert.deepEqual(await importIcs({ ics: conflict }), { imported: 1, updated: 0, skipped: 0 });
    const conflictEvents = await listEvents({ start: '2026-12-22T00:00:00Z', end: '2026-12-23T00:00:00Z' });
    const localAfter = conflictEvents.find((event) => event.title === 'Local event');
    const importedConflict = conflictEvents.find((event) => event.title === 'Imported conflict');
    assert.equal(localAfter.uid, 'shared-uid');
    assert.equal(importedConflict.source, 'ics');
    assert.notEqual(importedConflict.uid, 'shared-uid', 'a local UID owner is kept and the import gets a fresh UID');

    const mixed = icsDocument([
      'BEGIN:VEVENT',
      'UID:bad-1',
      'SUMMARY:Bad date',
      'DTSTART:20260230T090000Z',
      'DTEND:20260230T100000Z',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:bad-2',
      'DTSTART:20261222T090000Z',
      'DTEND:20261222T100000Z',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:good-1',
      'SUMMARY:Good event',
      'DTSTART:20261223T090000Z',
      'DTEND:20261223T100000Z',
      'END:VEVENT',
    ]);
    assert.deepEqual(await importIcs({ ics: mixed }), { imported: 1, updated: 0, skipped: 2 });

    const dup = icsDocument([
      'BEGIN:VEVENT',
      'UID:dup-1',
      'SUMMARY:First copy',
      'DTSTART:20261224T090000Z',
      'DTEND:20261224T100000Z',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:dup-1',
      'SUMMARY:Second copy',
      'DTSTART:20261224T090000Z',
      'DTEND:20261224T100000Z',
      'END:VEVENT',
    ]);
    assert.deepEqual(await importIcs({ ics: dup }), { imported: 1, updated: 1, skipped: 0 });
    const dupEvents = await listEvents({ start: '2026-12-24T00:00:00Z', end: '2026-12-25T00:00:00Z', query: 'copy' });
    assert.deepEqual(dupEvents.map((event) => event.title), ['Second copy']);

    await assert.rejects(() => importIcs({ ics: '' }), (error) => error.code === 'MAIL_INVALID' && error.status === 400);
    await assert.rejects(() => importIcs({}), (error) => error.code === 'MAIL_INVALID');
    await assert.rejects(
      () => importIcs({ ics: `BEGIN:VCALENDAR\r\n${'x'.repeat(5 * 1024 * 1024 + 1)}` }),
      (error) => error.code === 'PAYLOAD_TOO_LARGE' && error.status === 413,
    );
  });
});

test('the event store caps at 5000 events and one import at 2000 events', async () => {
  await withTempHome(async (directory) => {
    const base = Date.parse('2026-01-01T00:00:00Z');
    const seed = Array.from({ length: 5000 }, (_, index) => ({
      id: `seed-${index}`,
      uid: `seed-uid-${index}`,
      title: `Seed ${index}`,
      description: '',
      location: '',
      start: new Date(base + index * 60000).toISOString(),
      end: new Date(base + index * 60000 + 30000).toISOString(),
      allDay: false,
      rrule: '',
      attendees: [],
      organizer: null,
      source: 'local',
      createdAt: new Date(base + index).toISOString(),
      updatedAt: new Date(base + index).toISOString(),
    }));
    await mkdir(join(directory, 'data'), { recursive: true });
    await writeFile(join(directory, 'data', 'calendar.json'), JSON.stringify({ version: 1, events: seed }));
    const saved = await saveEvent({
      title: 'Newest',
      start: '2026-12-22T09:00:00Z',
      end: '2026-12-22T10:00:00Z',
    });
    assert.ok(saved.id);
    const doc = JSON.parse(await readFile(join(directory, 'data', 'calendar.json'), 'utf8'));
    assert.equal(doc.version, 1);
    assert.equal(doc.events.length, 5000);
    assert.equal(doc.events.some((event) => event.id === 'seed-0'), false);
    assert.equal(doc.events.some((event) => event.id === saved.id), true);
  });

  await withTempHome(async () => {
    const events = Array.from({ length: 2003 }, (_, index) =>
      [
        'BEGIN:VEVENT',
        `UID:cap-${index}`,
        `SUMMARY:Event ${index}`,
        'DTSTART:20261222T090000Z',
        'DTEND:20261222T100000Z',
        'END:VEVENT',
      ].join('\r\n'),
    );
    const result = await importIcs({ ics: icsDocument(events) });
    assert.deepEqual(result, { imported: 2000, updated: 0, skipped: 3 });
  });
});
