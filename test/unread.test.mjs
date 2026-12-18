// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApiHandler } from '../lib/api.js';
import * as config from '../lib/config.js';
import { fakeRequest, fakeResponse, json } from './helpers.mjs';

const home = await mkdtemp(join(tmpdir(), 'dsh-exchange-mail-unread-'));
process.env.EXCHANGE_MAIL_HOME = home;
await config.saveAccount({
  email: 'alice@example.com',
  provider: 'exchange',
  password: 'secret-password',
  endpoint: 'https://mail.example.com/EWS/Exchange.asmx',
  username: 'alice',
  domain: 'EXAMPLE',
});

let statusCalls = 0;
const fakeMail = {
  async status() {
    statusCalls += 1;
    return { displayName: 'Inbox', unreadCount: 7, totalCount: 20 };
  },
  async markRead() {
    return true;
  },
  async deleteMessage() {
    return true;
  },
};

const handler = createApiHandler({ prefix: '/dsh-exchange-mail', mail: fakeMail });

after(async () => {
  delete process.env.EXCHANGE_MAIL_HOME;
  await rm(home, { recursive: true, force: true });
});

async function call(method, url, body) {
  const response = fakeResponse();
  await handler(fakeRequest(method, url, body), response);
  return response;
}

test('unread endpoint caches the active account count', async () => {
  statusCalls = 0;
  const first = json((await call('GET', '/dsh-exchange-mail/api/unread')).body);
  assert.equal(first.connected, true);
  assert.equal(first.unreadCount, 7);
  const second = json((await call('GET', '/dsh-exchange-mail/api/unread')).body);
  assert.equal(second.unreadCount, 7);
  assert.equal(statusCalls, 1);
});

test('refresh bypasses the cache and read/delete invalidate it', async () => {
  statusCalls = 0;
  await call('GET', '/dsh-exchange-mail/api/unread?refresh=1');
  await call('GET', '/dsh-exchange-mail/api/unread');
  assert.equal(statusCalls, 1);

  const read = await call('POST', '/dsh-exchange-mail/api/read', { id: 'ews:msg', read: true });
  assert.equal(read.statusCode, 200);
  await call('GET', '/dsh-exchange-mail/api/unread');
  assert.equal(statusCalls, 2);

  const removed = await call('POST', '/dsh-exchange-mail/api/delete', { id: 'ews:msg' });
  assert.equal(removed.statusCode, 200);
  await call('GET', '/dsh-exchange-mail/api/unread');
  assert.equal(statusCalls, 3);
});
