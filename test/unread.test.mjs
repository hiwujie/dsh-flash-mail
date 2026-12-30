// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApiHandler } from '../lib/api.js';
import * as config from '../lib/config.js';
import { unreadCacheTtlMs } from '../lib/service.js';
import { fakeRequest, fakeResponse, json } from './helpers.mjs';

const home = await mkdtemp(join(tmpdir(), 'dsh-flash-mail-unread-'));
process.env.FLASH_MAIL_HOME = home;
await config.saveAccount({
  email: 'alice@example.com',
  provider: 'exchange',
  password: 'secret-password',
  endpoint: 'https://mail.example.com/EWS/Exchange.asmx',
  username: 'alice',
  domain: 'EXAMPLE',
});

let statusCalls = 0;
let statusHook = null;
const fakeMail = {
  async status() {
    statusCalls += 1;
    if (statusHook) return await statusHook();
    return { displayName: 'Inbox', unreadCount: 7, totalCount: 20 };
  },
  async markRead() {
    return true;
  },
  async deleteMessage() {
    return true;
  },
};

const handler = createApiHandler({ prefix: '/dsh-flash-mail', mail: fakeMail });

after(async () => {
  delete process.env.FLASH_MAIL_HOME;
  await rm(home, { recursive: true, force: true });
});

async function call(method, url, body) {
  const response = fakeResponse();
  await handler(fakeRequest(method, url, body), response);
  return response;
}

test('unread endpoint caches the active account count', async () => {
  statusCalls = 0;
  const first = json((await call('GET', '/dsh-flash-mail/api/unread')).body);
  assert.equal(first.connected, true);
  assert.equal(first.unreadCount, 7);
  const second = json((await call('GET', '/dsh-flash-mail/api/unread')).body);
  assert.equal(second.unreadCount, 7);
  assert.equal(statusCalls, 1);
});

test('refresh bypasses the cache and read/delete invalidate it', async () => {
  statusCalls = 0;
  await call('GET', '/dsh-flash-mail/api/unread?refresh=1');
  await call('GET', '/dsh-flash-mail/api/unread');
  assert.equal(statusCalls, 1);

  const read = await call('POST', '/dsh-flash-mail/api/read', { id: 'ews:msg', read: true });
  assert.equal(read.statusCode, 200);
  await call('GET', '/dsh-flash-mail/api/unread');
  assert.equal(statusCalls, 2);

  const removed = await call('POST', '/dsh-flash-mail/api/delete', { id: 'ews:msg' });
  assert.equal(removed.statusCode, 200);
  await call('GET', '/dsh-flash-mail/api/unread');
  assert.equal(statusCalls, 3);
});

test('unread cache freshness follows the configured unreadPollMinutes interval', async () => {
  assert.equal(unreadCacheTtlMs(5), 295000);
  assert.equal(unreadCacheTtlMs(1), 55000);
  assert.equal(unreadCacheTtlMs(0), 45000);

  const realNow = Date.now;
  try {
    const setOne = await call('POST', '/dsh-flash-mail/api/settings', { unreadPollMinutes: 1 });
    assert.equal(setOne.statusCode, 200);
    assert.equal(json(setOne.body).unreadPollMinutes, 1);

    statusCalls = 0;
    await call('GET', '/dsh-flash-mail/api/unread?refresh=1');
    assert.equal(statusCalls, 1);

    Date.now = () => realNow() + 50_000;
    await call('GET', '/dsh-flash-mail/api/unread');
    assert.equal(statusCalls, 1, 'a 1 minute interval caches for 55 seconds');

    Date.now = () => realNow() + 60_000;
    await call('GET', '/dsh-flash-mail/api/unread');
    assert.equal(statusCalls, 2, 'the cache refreshes once the configured TTL has passed');

    const setDefault = await call('POST', '/dsh-flash-mail/api/settings', { unreadPollMinutes: 5 });
    assert.equal(json(setDefault.body).unreadPollMinutes, 5);

    statusCalls = 0;
    Date.now = realNow;
    await call('GET', '/dsh-flash-mail/api/unread?refresh=1');
    assert.equal(statusCalls, 1);
    Date.now = () => realNow() + 290_000;
    await call('GET', '/dsh-flash-mail/api/unread');
    assert.equal(statusCalls, 1, 'the default 5 minute interval caches for 295 seconds');
    Date.now = () => realNow() + 300_000;
    await call('GET', '/dsh-flash-mail/api/unread');
    assert.equal(statusCalls, 2, 'the default cache expires after its TTL');

    const zero = await call('POST', '/dsh-flash-mail/api/settings', { unreadPollMinutes: 0 });
    assert.equal(json(zero.body).unreadPollMinutes, 0);
    statusCalls = 0;
    Date.now = realNow;
    await call('GET', '/dsh-flash-mail/api/unread?refresh=1');
    assert.equal(statusCalls, 1);
    Date.now = () => realNow() + 46_000;
    await call('GET', '/dsh-flash-mail/api/unread');
    assert.equal(statusCalls, 2, '0 disables polling but keeps the 45 second manual cache');
  } finally {
    Date.now = realNow;
    await call('POST', '/dsh-flash-mail/api/settings', { unreadPollMinutes: 5 });
    await call('GET', '/dsh-flash-mail/api/unread?refresh=1');
  }
});

test('an unread read that was in flight during markRead does not cache the stale count', async () => {
  statusCalls = 0;
  let unread = 1;
  let releaseFirst;
  const firstGate = new Promise((resolve) => { releaseFirst = resolve; });
  let gated = true;
  statusHook = async () => {
    if (gated) {
      gated = false;
      await firstGate;
    }
    return { displayName: 'Inbox', unreadCount: unread, totalCount: 5 };
  };
  try {
    // A badge poll starts while one message is unread and stalls inside STATUS.
    const inFlight = call('GET', '/dsh-flash-mail/api/unread?refresh=1');
    await new Promise((resolve) => setTimeout(resolve, 10));
    // The user reads that message before the poll returns.
    unread = 0;
    const read = await call('POST', '/dsh-flash-mail/api/read', { id: 'ews:msg', read: true });
    assert.equal(read.statusCode, 200);
    releaseFirst();
    const payload = json((await inFlight).body);
    assert.equal(payload.unreadCount, 0, 'the stale in-flight count is re-read after the read');
    const cached = json((await call('GET', '/dsh-flash-mail/api/unread')).body);
    assert.equal(cached.unreadCount, 0, 'the shared cache keeps the fresh count');
    assert.ok(statusCalls >= 2, 'the stale STATUS result was discarded');
  } finally {
    statusHook = null;
  }
});
