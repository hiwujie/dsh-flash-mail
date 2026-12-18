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

const home = await mkdtemp(join(tmpdir(), 'dsh-exchange-mail-list-cache-'));
process.env.EXCHANGE_MAIL_HOME = home;
await config.saveAccount({ email: 'alice@example.com', provider: 'gmail', password: 'app-password' });

let listCalls = 0;
let readState = false;
const fakeMail = {
  async listMessages() {
    listCalls += 1;
    return {
      items: [{ id: 'msg-1', subject: 'Hello', isRead: readState, hasAttachments: false }],
      total: 1,
      offset: 0,
      limit: 30,
      folder: 'inbox',
    };
  },
  async markRead(_account, _id, read) {
    readState = read;
    return true;
  },
  async deleteMessage() { return true; },
  async sendMessage() { return { accepted: 1, messageId: '' }; },
  clearMessageCache() {},
  async closeConnections() {},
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

test('the message list is cached and read updates the cached summary', async () => {
  listCalls = 0;
  const first = json((await call('GET', '/dsh-exchange-mail/api/messages')).body);
  const second = json((await call('GET', '/dsh-exchange-mail/api/messages')).body);
  assert.equal(first.items[0].isRead, false);
  assert.equal(second.items[0].isRead, false);
  assert.equal(listCalls, 1);

  const read = await call('POST', '/dsh-exchange-mail/api/read', { id: 'msg-1', read: true });
  assert.equal(read.statusCode, 200);
  const updated = json((await call('GET', '/dsh-exchange-mail/api/messages')).body);
  assert.equal(updated.items[0].isRead, true);
  assert.equal(listCalls, 1, 'marking read should not force a list round-trip');

  const forced = json((await call('GET', '/dsh-exchange-mail/api/messages?refresh=1')).body);
  assert.equal(forced.items[0].isRead, true);
  assert.equal(listCalls, 2, 'refresh=1 must bypass the cache');
});

test('send and delete clear cached lists for the account', async () => {
  listCalls = 0;
  await call('GET', '/dsh-exchange-mail/api/messages?folder=sentitems');
  const before = listCalls;
  await call('POST', '/dsh-exchange-mail/api/send', { to: 'someone@example.com', subject: 'Hi', text: 'Hello' });
  await call('GET', '/dsh-exchange-mail/api/messages?folder=sentitems');
  assert.equal(listCalls, before + 1);

  await call('GET', '/dsh-exchange-mail/api/messages');
  const afterList = listCalls;
  await call('POST', '/dsh-exchange-mail/api/delete', { id: 'msg-1' });
  await call('GET', '/dsh-exchange-mail/api/messages');
  assert.equal(listCalls, afterList + 1);
});
