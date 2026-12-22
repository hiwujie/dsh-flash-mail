// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApiHandler } from '../lib/api.js';
import { apply } from '../lib/index.js';
import { parseIcs } from '../lib/ics.js';
import { fakeRequest, fakeResponse, json } from './helpers.mjs';

const home = await mkdtemp(join(tmpdir(), 'dsh-flash-mail-api-calendar-'));
process.env.FLASH_MAIL_HOME = home;

after(async () => {
  delete process.env.FLASH_MAIL_HOME;
  await rm(home, { recursive: true, force: true });
});

const fakeMail = {
  clearMessageCache() {},
  async closeConnections() {},
};
const handler = createApiHandler({ prefix: '/dsh-flash-mail', mail: fakeMail });

async function call(method, url, body) {
  const response = fakeResponse();
  await handler(fakeRequest(method, url, body), response);
  return response;
}

function icsDocument(events) {
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', ...events, 'END:VCALENDAR', ''].join('\r\n');
}

test('calendar routes create, read, update, list and delete events', async () => {
  const initial = await call('GET', '/dsh-flash-mail/api/calendar/events');
  assert.equal(initial.statusCode, 200);
  assert.deepEqual(json(initial.body), { ok: true, events: [], total: 0, truncated: false });

  const savedResponse = await call('POST', '/dsh-flash-mail/api/calendar/save', {
    title: 'Team sync',
    start: '2026-12-22T09:00:00Z',
    end: '2026-12-22T10:00:00Z',
    location: 'Room A',
    description: 'Weekly sync',
    attendees: ['alice@example.com'],
    organizer: { name: 'Bob', email: 'bob@example.com' },
    rrule: 'FREQ=WEEKLY;BYDAY=TU;COUNT=2',
  });
  assert.equal(savedResponse.statusCode, 200);
  const saved = json(savedResponse.body);
  assert.equal(saved.ok, true);
  const event = saved.event;
  assert.equal(event.title, 'Team sync');
  assert.equal(event.start, '2026-12-22T09:00:00.000Z');
  assert.equal(event.end, '2026-12-22T10:00:00.000Z');
  assert.equal(event.location, 'Room A');
  assert.equal(event.description, 'Weekly sync');
  assert.equal(event.allDay, false);
  assert.equal(event.rrule, 'FREQ=WEEKLY;BYDAY=TU;COUNT=2');
  assert.deepEqual(event.attendees, [{ name: '', email: 'alice@example.com' }]);
  assert.deepEqual(event.organizer, { name: 'Bob', email: 'bob@example.com' });
  assert.equal(event.source, 'local');
  assert.ok(event.id && event.uid && event.createdAt && event.updatedAt);

  const fetched = json((await call('GET', `/dsh-flash-mail/api/calendar/event?id=${event.id}`)).body);
  assert.deepEqual(fetched, { ok: true, event });

  const updated = json((await call('POST', '/dsh-flash-mail/api/calendar/save', { id: event.id, title: 'Team sync v2' })).body);
  assert.equal(updated.ok, true);
  assert.equal(updated.event.id, event.id);
  assert.equal(updated.event.title, 'Team sync v2');
  assert.equal(updated.event.start, event.start);
  assert.equal(updated.event.rrule, event.rrule);

  const holiday = json(
    (
      await call('POST', '/dsh-flash-mail/api/calendar/save', {
        title: 'Holiday',
        start: '2026-12-25',
        end: '2026-12-26',
        allDay: true,
      })
    ).body,
  ).event;
  assert.equal(holiday.allDay, true);
  assert.equal(holiday.start, '2026-12-25');
  assert.equal(holiday.end, '2026-12-26');

  const listed = json((await call('GET', '/dsh-flash-mail/api/calendar/events?start=2026-12-22&end=2026-12-31')).body);
  assert.equal(listed.ok, true);
  assert.equal(listed.total, 3, 'two weekly occurrences plus the all-day event');
  assert.equal(listed.truncated, false);
  assert.deepEqual(listed.events.map((item) => item.start), [
    '2026-12-22T09:00:00.000Z',
    '2026-12-25',
    '2026-12-29T09:00:00.000Z',
  ]);
  const limited = json((await call('GET', '/dsh-flash-mail/api/calendar/events?start=2026-12-22&end=2026-12-31&limit=1')).body);
  assert.equal(limited.events.length, 1);
  assert.equal(limited.total, 3);
  assert.equal(limited.truncated, true);
  const queried = json((await call('GET', '/dsh-flash-mail/api/calendar/events?start=2026-12-22&end=2026-12-31&q=holiday')).body);
  assert.deepEqual(queried.events.map((item) => item.title), ['Holiday']);
  const capped = json((await call('GET', '/dsh-flash-mail/api/calendar/events?start=2026-12-22&end=2026-12-31&limit=9999')).body);
  assert.equal(capped.events.length, 3, 'limit is clamped, not rejected');

  const deleted = json((await call('POST', '/dsh-flash-mail/api/calendar/delete', { id: event.id })).body);
  assert.deepEqual(deleted, { ok: true, removed: true });
  const deletedAgain = json((await call('POST', '/dsh-flash-mail/api/calendar/delete', { id: event.id })).body);
  assert.deepEqual(deletedAgain, { ok: true, removed: false });
  const gone = await call('GET', `/dsh-flash-mail/api/calendar/event?id=${event.id}`);
  assert.equal(gone.statusCode, 404);
  assert.equal(json(gone.body).error.code, 'CALENDAR_NOT_FOUND');
  await call('POST', '/dsh-flash-mail/api/calendar/delete', { id: holiday.id });
});

test('calendar routes validate parameters, report missing events and map errors', async () => {
  const invalidSaves = [
    {},
    { title: '', start: '2026-12-22T09:00:00Z', end: '2026-12-22T10:00:00Z' },
    { title: 'T', start: '2026-12-22T10:00:00Z', end: '2026-12-22T09:00:00Z' },
    { title: 'T', start: '2026-12-22', end: '2026-12-23' },
    { title: 'T', start: '2026-12-22T09:00:00Z', end: '2026-12-22T10:00:00Z', rrule: 'FREQ=HOURLY' },
    { title: 'T', start: '2026-12-22T09:00:00Z', end: '2026-12-22T10:00:00Z', attendees: 'bad-email' },
  ];
  for (const body of invalidSaves) {
    const response = await call('POST', '/dsh-flash-mail/api/calendar/save', body);
    assert.equal(response.statusCode, 400, JSON.stringify(body).slice(0, 40));
    assert.equal(json(response.body).error.code, 'MAIL_INVALID');
  }
  const unknownSave = await call('POST', '/dsh-flash-mail/api/calendar/save', {
    id: 'missing',
    title: 'T',
    start: '2026-12-22T09:00:00Z',
    end: '2026-12-22T10:00:00Z',
  });
  assert.equal(unknownSave.statusCode, 404);
  assert.equal(json(unknownSave.body).error.code, 'CALENDAR_NOT_FOUND');

  const missingId = await call('GET', '/dsh-flash-mail/api/calendar/event');
  assert.equal(missingId.statusCode, 400);
  assert.equal(json(missingId.body).error.code, 'MAIL_INVALID');
  const unknownEvent = await call('GET', '/dsh-flash-mail/api/calendar/event?id=missing');
  assert.equal(unknownEvent.statusCode, 404);
  assert.equal(json(unknownEvent.body).error.code, 'CALENDAR_NOT_FOUND');

  const missingDeleteId = await call('POST', '/dsh-flash-mail/api/calendar/delete', {});
  assert.equal(missingDeleteId.statusCode, 400);
  assert.equal(json(missingDeleteId.body).error.code, 'MAIL_INVALID');

  for (const query of ['start=not-a-date', 'start=2026-12-26&end=2026-12-22', 'start=2026-02-30']) {
    const response = await call('GET', `/dsh-flash-mail/api/calendar/events?${query}`);
    assert.equal(response.statusCode, 400, query);
    assert.equal(json(response.body).error.code, 'MAIL_INVALID');
  }

  assert.equal((await call('POST', '/dsh-flash-mail/api/calendar/events')).statusCode, 405);
  assert.equal((await call('GET', '/dsh-flash-mail/api/calendar/save')).statusCode, 405);
  assert.equal((await call('GET', '/dsh-flash-mail/api/calendar/delete')).statusCode, 405);
  assert.equal((await call('GET', '/dsh-flash-mail/api/calendar/import')).statusCode, 405);
  assert.equal((await call('POST', '/dsh-flash-mail/api/calendar/export')).statusCode, 405);
  assert.equal((await call('POST', '/dsh-flash-mail/api/calendar/event')).statusCode, 405);
});

test('calendar import/export routes round-trip .ics content', async () => {
  const ics = icsDocument([
    'BEGIN:VEVENT',
    'UID:api-ics-1',
    'SUMMARY:Imported from API',
    'DTSTART:2026-12-23T09:00:00Z',
    'DTEND:2026-12-23T10:00:00Z',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'UID:api-ics-2',
    'SUMMARY:Imported all day',
    'DTSTART;VALUE=DATE:2026-12-24',
    'DTEND;VALUE=DATE:2026-12-25',
    'END:VEVENT',
  ]);
  const imported = await call('POST', '/dsh-flash-mail/api/calendar/import', { ics });
  assert.equal(imported.statusCode, 200);
  assert.deepEqual(json(imported.body), { ok: true, imported: 2, updated: 0, skipped: 0 });
  const again = await call('POST', '/dsh-flash-mail/api/calendar/import', {
    ics: ics.replace('SUMMARY:Imported from API', 'SUMMARY:Updated from API'),
  });
  assert.deepEqual(json(again.body), { ok: true, imported: 0, updated: 2, skipped: 0 });

  const exported = await call('GET', '/dsh-flash-mail/api/calendar/export');
  assert.equal(exported.statusCode, 200);
  const payload = json(exported.body);
  assert.equal(payload.ok, true);
  assert.equal(payload.filename, 'dsh-flash-mail-calendar.ics');
  assert.equal(typeof payload.ics, 'string');
  const parsed = parseIcs(payload.ics);
  assert.equal(parsed.length, 2);
  assert.equal(parsed.some((event) => event.uid === 'api-ics-1' && event.title === 'Updated from API'), true);
  assert.equal(parsed.some((event) => event.uid === 'api-ics-2' && event.allDay === true), true);

  const missingIcs = await call('POST', '/dsh-flash-mail/api/calendar/import', {});
  assert.equal(missingIcs.statusCode, 400);
  assert.equal(json(missingIcs.body).error.code, 'MAIL_INVALID');
  const huge = await call('POST', '/dsh-flash-mail/api/calendar/import', {
    ics: `BEGIN:VCALENDAR\r\n${'x'.repeat(5 * 1024 * 1024 + 1)}`,
  });
  assert.equal(huge.statusCode, 413);
  assert.equal(json(huge.body).error.code, 'PAYLOAD_TOO_LARGE');
});

test('calendar routes stay behind the /api auth policy', () => {
  const routes = [];
  const ctx = {
    effect(callback) {
      return callback();
    },
    inject(names, callback) {
      if (names.includes('systemPrompt')) {
        callback({
          effect: (fn) => fn(),
          systemPrompt: {
            context() {
              return () => {};
            },
          },
        });
      }
      if (names.includes('shellEnv')) {
        callback({
          effect: (fn) => fn(),
          shellEnv: {
            register() {
              return () => {};
            },
          },
        });
      }
    },
    webServer: {
      register(options) {
        routes.push(options);
        return () => {};
      },
    },
  };
  apply(ctx);
  assert.equal(routes.length, 1);
  const route = routes[0];
  for (const path of [
    '/dsh-flash-mail/api/calendar/events',
    '/dsh-flash-mail/api/calendar/event',
    '/dsh-flash-mail/api/calendar/save',
    '/dsh-flash-mail/api/calendar/delete',
    '/dsh-flash-mail/api/calendar/import',
    '/dsh-flash-mail/api/calendar/export',
  ]) {
    assert.equal(route.auth({ url: new URL(`http://localhost${path}`) }), 'required', path);
  }
  assert.equal(route.auth({ url: new URL('http://localhost/dsh-flash-mail/panel/') }), 'anonymous');
});
