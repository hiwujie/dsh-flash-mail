// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApiHandler } from '../lib/api.js';
import * as config from '../lib/config.js';
import { createMailService } from '../lib/service.js';
import { fakeRequest, fakeResponse, json } from './helpers.mjs';

const home = await mkdtemp(join(tmpdir(), 'dsh-flash-mail-search-'));
process.env.FLASH_MAIL_HOME = home;

after(async () => {
  delete process.env.FLASH_MAIL_HOME;
  await rm(home, { recursive: true, force: true });
});

await config.saveAccount({ email: 'me@example.com', provider: 'gmail', password: 'app-password' });

const listCalls = [];
const fakeMail = {
  async listMessages(account, options) {
    listCalls.push({ account: account.email, options });
    return {
      items: [{ id: 'msg-1', subject: 'Hello', isRead: false, hasAttachments: false }],
      total: 1,
      offset: options.offset ?? 0,
      limit: options.limit ?? 30,
      folder: options.folder || 'inbox',
    };
  },
  clearMessageCache() {},
  async closeConnections() {},
};

test('listMessages normalizes and forwards from/to/subject/body/text/attachmentName/since/until', async () => {
  listCalls.length = 0;
  const service = createMailService({ mail: fakeMail, cache: false });
  const result = await service.listMessages({
    from: ' alice@example.com ',
    to: ' bob@example.com ',
    subject: 'Report',
    body: 'total',
    text: 'quarterly',
    attachmentName: ' report.pdf ',
    since: '2026-12-01',
    until: '2026-12-22',
    filter: 'unread',
    query: 'hello',
  });
  assert.equal(result.items[0].id, 'msg-1');
  const options = listCalls[0].options;
  assert.equal(options.from, 'alice@example.com');
  assert.equal(options.to, 'bob@example.com');
  assert.equal(options.subject, 'Report');
  assert.equal(options.body, 'total');
  assert.equal(options.text, 'quarterly');
  assert.equal(options.attachmentName, 'report.pdf');
  assert.equal(options.since, '2026-12-01T00:00:00.000Z');
  assert.equal(options.until, '2026-12-23T00:00:00.000Z', 'date-only until includes the whole day');
  assert.equal(options.filter, 'unread');
  assert.equal(options.query, 'hello');

  await service.listMessages({
    account: 'me@example.com',
    since: '2026-12-01T08:30:00+08:00',
    until: '2026-12-22T10:00:00',
  });
  const iso = listCalls[1].options;
  assert.equal(iso.since, '2026-12-01T00:30:00.000Z');
  assert.equal(iso.until, '2026-12-22T10:00:00.000Z');
  assert.equal(iso.from, '');
  assert.equal(iso.to, '');
  assert.equal(iso.subject, '');
  assert.equal(iso.body, '');
  assert.equal(iso.text, '');
  assert.equal(iso.attachmentName, '');
});

test('invalid search filters fail with MAIL_INVALID before reaching the transport', async () => {
  listCalls.length = 0;
  const service = createMailService({ mail: fakeMail, cache: false });
  const invalid = [
    { since: '2026-13-01' },
    { since: 'not-a-date' },
    { until: '2026-02-30' },
    { since: '2026-12-01T25:00:00Z' },
    { from: 'x'.repeat(201) },
    { to: 'x'.repeat(201) },
    { subject: 'y'.repeat(201) },
    { body: 'z'.repeat(201) },
    { text: 't'.repeat(201) },
    { attachmentName: 'a'.repeat(201) },
    { since: '2026-12-01'.padEnd(201, '0') },
  ];
  for (const filters of invalid) {
    await assert.rejects(
      () => service.listMessages(filters),
      (error) => error.code === 'MAIL_INVALID' && error.status === 400,
      JSON.stringify(filters).slice(0, 40),
    );
  }
  assert.equal(listCalls.length, 0, 'invalid filters never call the mail transport');
});

test('the list cache key includes every structured filter', async () => {
  listCalls.length = 0;
  const service = createMailService({ mail: fakeMail });
  const filters = [
    { from: 'alice@example.com' },
    { from: 'alice@example.com' },
    { from: 'bob@example.com' },
    { subject: 'Invoice' },
    { body: 'total' },
    { to: 'bob@example.com' },
    { text: 'quarterly' },
    { attachmentName: 'report.pdf' },
    { since: '2026-12-01' },
    { until: '2026-12-22' },
    { from: 'alice@example.com', since: '2026-12-01' },
    { limit: 5 },
    { from: 'alice@example.com' },
  ];
  for (const item of filters) await service.listMessages(item);
  assert.equal(listCalls.length, 11, 'distinct filter sets must not share a cache entry');
  const fromFilters = listCalls.filter((entry) => entry.options.from === 'alice@example.com');
  assert.equal(fromFilters.length, 2, 'the plain alice filter and the alice+since filter differ');
  assert.equal(fromFilters[0].options.since, '');
  assert.equal(fromFilters[1].options.since, '2026-12-01T00:00:00.000Z');
});

test('GET /api/messages parses search params, rejects invalid dates and caches per filter set', async () => {
  listCalls.length = 0;
  const handler = createApiHandler({ prefix: '/dsh-flash-mail', mail: fakeMail });
  async function call(method, url) {
    const response = fakeResponse();
    await handler(fakeRequest(method, url), response);
    return response;
  }
  const response = await call(
    'GET',
    '/dsh-flash-mail/api/messages?folder=sentitems&filter=unread&q=hello&from=alice%40example.com&to=bob%40example.com&subject=Report&body=total&text=quarterly&attachmentName=report.pdf&since=2026-12-01&until=2026-12-22',
  );
  assert.equal(response.statusCode, 200);
  const options = listCalls[0].options;
  assert.equal(options.folder, 'sentitems');
  assert.equal(options.filter, 'unread');
  assert.equal(options.query, 'hello');
  assert.equal(options.from, 'alice@example.com');
  assert.equal(options.to, 'bob@example.com');
  assert.equal(options.subject, 'Report');
  assert.equal(options.body, 'total');
  assert.equal(options.text, 'quarterly');
  assert.equal(options.attachmentName, 'report.pdf');
  assert.equal(options.since, '2026-12-01T00:00:00.000Z');
  assert.equal(options.until, '2026-12-23T00:00:00.000Z');

  const badSince = await call('GET', '/dsh-flash-mail/api/messages?since=2026-13-01');
  assert.equal(badSince.statusCode, 400);
  assert.equal(json(badSince.body).error.code, 'MAIL_INVALID');
  const badUntil = await call('GET', '/dsh-flash-mail/api/messages?until=not-a-date');
  assert.equal(badUntil.statusCode, 400);
  assert.equal(json(badUntil.body).error.code, 'MAIL_INVALID');
  const longFrom = await call('GET', `/dsh-flash-mail/api/messages?from=${'a'.repeat(201)}`);
  assert.equal(longFrom.statusCode, 400);
  assert.equal(json(longFrom.body).error.code, 'MAIL_INVALID');
  assert.equal(listCalls.length, 1, 'rejected filters never reach the transport');

  await call('GET', '/dsh-flash-mail/api/messages?from=carol%40example.com');
  await call('GET', '/dsh-flash-mail/api/messages?from=dave%40example.com');
  assert.equal(listCalls.length, 3, 'different from filters must bypass each other\'s cache entry');
  await call('GET', '/dsh-flash-mail/api/messages?from=carol%40example.com');
  assert.equal(listCalls.length, 3, 'an identical filter set is served from cache');
});
