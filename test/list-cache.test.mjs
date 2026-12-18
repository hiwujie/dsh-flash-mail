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
let messageCalls = 0;
let statusState = { unreadCount: 0, totalCount: 1 };
const fakeMail = {
  async status() {
    return { displayName: 'INBOX', ...statusState };
  },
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
  async getMessage(_account, id) {
    messageCalls += 1;
    return { id, subject: 'Hello', bodyType: 'TEXT', body: 'Body', isRead: readState, attachments: [], inlineImages: 0 };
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


test('message bodies are cached and read/delete update or evict them', async () => {
  listCalls = 0;
  messageCalls = 0;
  readState = false;
  const first = json((await call('GET', '/dsh-exchange-mail/api/message?id=msg-1')).body);
  const second = json((await call('GET', '/dsh-exchange-mail/api/message?id=msg-1')).body);
  assert.equal(first.body, 'Body');
  assert.equal(second.body, 'Body');
  assert.equal(messageCalls, 1, 'the second open should reuse the body cache');

  await call('POST', '/dsh-exchange-mail/api/read', { id: 'msg-1', read: true });
  const afterRead = json((await call('GET', '/dsh-exchange-mail/api/message?id=msg-1')).body);
  assert.equal(afterRead.isRead, true);
  assert.equal(messageCalls, 1, 'read updates the cached body instead of refetching');

  await call('POST', '/dsh-exchange-mail/api/delete', { id: 'msg-1' });
  await call('GET', '/dsh-exchange-mail/api/message?id=msg-1');
  assert.equal(messageCalls, 2, 'delete evicts the cached body');
});


test('list and message caches survive a fresh API handler', async () => {
  listCalls = 0;
  messageCalls = 0;
  await call('GET', '/dsh-exchange-mail/api/messages?limit=7');
  await call('GET', '/dsh-exchange-mail/api/message?id=msg-disk');
  assert.equal(listCalls, 1);
  assert.equal(messageCalls, 1);

  const fresh = createApiHandler({ prefix: '/dsh-exchange-mail', mail: fakeMail });
  const listResponse = fakeResponse();
  await fresh(fakeRequest('GET', '/dsh-exchange-mail/api/messages?limit=7'), listResponse);
  assert.equal(listResponse.statusCode, 200);
  assert.equal(listCalls, 1, 'a new handler must recover the list from disk');

  const messageResponse = fakeResponse();
  await fresh(fakeRequest('GET', '/dsh-exchange-mail/api/message?id=msg-disk'), messageResponse);
  assert.equal(messageResponse.statusCode, 200);
  assert.equal(messageCalls, 1, 'a new handler must recover the body from disk');
});


test('a changed mailbox count invalidates the list cache immediately', async () => {
  listCalls = 0;
  statusState = { unreadCount: 0, totalCount: 1 };
  const fresh = createApiHandler({ prefix: '/dsh-exchange-mail', mail: fakeMail });
  const fetch = async (url) => {
    const response = fakeResponse();
    await fresh(fakeRequest('GET', url), response);
    return response;
  };
  await fetch('/dsh-exchange-mail/api/status');
  await fetch('/dsh-exchange-mail/api/messages?limit=8');
  assert.equal(listCalls, 1);

  statusState = { unreadCount: 1, totalCount: 2 };
  await fetch('/dsh-exchange-mail/api/status');
  const after = await fetch('/dsh-exchange-mail/api/messages?limit=8');
  assert.equal(after.statusCode, 200);
  assert.equal(listCalls, 2, 'a new inbox count must bypass the stale list');
});
