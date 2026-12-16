// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as config from '../lib/config.js';
import { ExchangeClient } from '../lib/ews.js';
import { invalidateUnread, readUnread } from '../lib/api.js';

const home = await mkdtemp(join(tmpdir(), 'dsh-exchange-mail-unread-'));
process.env.EXCHANGE_MAIL_HOME = home;
await config.saveAccount({
  endpoint: 'https://mail.example.com/EWS/Exchange.asmx',
  username: 'alice',
  password: 'secret-password',
  domain: 'EXAMPLE',
  email: 'alice@example.com',
});

const originalVerify = ExchangeClient.prototype.verify;
let verifies = 0;

ExchangeClient.prototype.verify = async function fakeVerify() {
  verifies += 1;
  await new Promise((resolve) => setTimeout(resolve, 10));
  return { displayName: 'Inbox', unreadCount: 7, totalCount: 20 };
};

after(async () => {
  ExchangeClient.prototype.verify = originalVerify;
  invalidateUnread();
  delete process.env.EXCHANGE_MAIL_HOME;
  await rm(home, { recursive: true, force: true });
});

test('unread reads are cached for the cache window', async () => {
  invalidateUnread();
  verifies = 0;
  const first = await readUnread();
  assert.equal(first.connected, true);
  assert.equal(first.unreadCount, 7);
  const second = await readUnread();
  assert.equal(second.unreadCount, 7);
  assert.equal(verifies, 1);
});

test('refresh bypasses the cache and invalidation forces a new read', async () => {
  invalidateUnread();
  verifies = 0;
  await readUnread();
  await readUnread({ force: true });
  assert.equal(verifies, 2);
  invalidateUnread();
  await readUnread();
  assert.equal(verifies, 3);
});

test('concurrent callers share one in-flight verification', async () => {
  invalidateUnread();
  verifies = 0;
  const results = await Promise.all([readUnread(), readUnread(), readUnread()]);
  assert.equal(results[0].unreadCount, 7);
  assert.equal(verifies, 1);
});
