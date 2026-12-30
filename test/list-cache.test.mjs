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

const home = await mkdtemp(join(tmpdir(), 'dsh-flash-mail-list-cache-'));
process.env.FLASH_MAIL_HOME = home;
await config.saveAccount({ email: 'alice@example.com', provider: 'gmail', password: 'app-password' });

let listCalls = 0;
let readState = false;
let messageCalls = 0;
let statusState = { unreadCount: 0, totalCount: 1 };
const fakeMail = {
  async status() {
    return { displayName: 'INBOX', ...statusState };
  },
  async listMessages(_account, options = {}) {
    listCalls += 1;
    return {
      items: [{ id: 'msg-1', subject: 'Hello', isRead: readState, hasAttachments: false }],
      total: 1,
      offset: 0,
      limit: 30,
      folder: options.folder || 'inbox',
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

test('the message list is cached and read updates the cached summary', async () => {
  listCalls = 0;
  const first = json((await call('GET', '/dsh-flash-mail/api/messages')).body);
  const second = json((await call('GET', '/dsh-flash-mail/api/messages')).body);
  assert.equal(first.items[0].isRead, false);
  assert.equal(second.items[0].isRead, false);
  assert.equal(listCalls, 1);

  const read = await call('POST', '/dsh-flash-mail/api/read', { id: 'msg-1', read: true });
  assert.equal(read.statusCode, 200);
  const updated = json((await call('GET', '/dsh-flash-mail/api/messages')).body);
  assert.equal(updated.items[0].isRead, true);
  assert.equal(listCalls, 1, 'marking read should not force a list round-trip');

  const forced = json((await call('GET', '/dsh-flash-mail/api/messages?refresh=1')).body);
  assert.equal(forced.items[0].isRead, true);
  assert.equal(listCalls, 2, 'refresh=1 must bypass the cache');
});

test('an inbox unread decrease from another client bypasses the cached list', async () => {
  listCalls = 0;
  readState = false;
  statusState = { unreadCount: 1, totalCount: 1 };
  const fresh = createApiHandler({ prefix: '/dsh-flash-mail', mail: fakeMail });
  const fetch = async (url) => {
    const response = fakeResponse();
    await fresh(fakeRequest('GET', url), response);
    return response;
  };
  await fetch('/dsh-flash-mail/api/status');
  const cached = json((await fetch('/dsh-flash-mail/api/messages?limit=9')).body);
  assert.equal(cached.items[0].isRead, false);
  assert.equal(listCalls, 1);

  // Read elsewhere: the server flag flips and the inbox count drops without /api/read.
  readState = true;
  statusState = { unreadCount: 0, totalCount: 1 };
  await fetch('/dsh-flash-mail/api/status');
  const refreshed = json((await fetch('/dsh-flash-mail/api/messages?limit=9')).body);
  assert.equal(refreshed.items[0].isRead, true);
  assert.equal(listCalls, 2, 'a decreased unread count must not reuse a list cached before the read');
});
test('send and delete clear cached lists for the account', async () => {
  listCalls = 0;
  await call('GET', '/dsh-flash-mail/api/messages?folder=sentitems');
  const before = listCalls;
  await call('POST', '/dsh-flash-mail/api/send', { to: 'someone@example.com', subject: 'Hi', text: 'Hello' });
  await call('GET', '/dsh-flash-mail/api/messages?folder=sentitems');
  assert.equal(listCalls, before + 1);

  await call('GET', '/dsh-flash-mail/api/messages');
  const afterList = listCalls;
  await call('POST', '/dsh-flash-mail/api/delete', { id: 'msg-1' });
  await call('GET', '/dsh-flash-mail/api/messages');
  assert.equal(listCalls, afterList + 1);
});


test('message bodies are cached and read/delete update or evict them', async () => {
  listCalls = 0;
  messageCalls = 0;
  readState = false;
  const first = json((await call('GET', '/dsh-flash-mail/api/message?id=msg-1')).body);
  const second = json((await call('GET', '/dsh-flash-mail/api/message?id=msg-1')).body);
  assert.equal(first.body, 'Body');
  assert.equal(second.body, 'Body');
  assert.equal(messageCalls, 1, 'the second open should reuse the body cache');

  await call('POST', '/dsh-flash-mail/api/read', { id: 'msg-1', read: true });
  const afterRead = json((await call('GET', '/dsh-flash-mail/api/message?id=msg-1')).body);
  assert.equal(afterRead.isRead, true);
  assert.equal(messageCalls, 1, 'read updates the cached body instead of refetching');

  await call('POST', '/dsh-flash-mail/api/delete', { id: 'msg-1' });
  await call('GET', '/dsh-flash-mail/api/message?id=msg-1');
  assert.equal(messageCalls, 2, 'delete evicts the cached body');
});


test('list and message caches survive a fresh API handler', async () => {
  listCalls = 0;
  messageCalls = 0;
  await call('GET', '/dsh-flash-mail/api/messages?limit=7');
  await call('GET', '/dsh-flash-mail/api/message?id=msg-disk');
  assert.equal(listCalls, 1);
  assert.equal(messageCalls, 1);

  const fresh = createApiHandler({ prefix: '/dsh-flash-mail', mail: fakeMail });
  const listResponse = fakeResponse();
  await fresh(fakeRequest('GET', '/dsh-flash-mail/api/messages?limit=7'), listResponse);
  assert.equal(listResponse.statusCode, 200);
  assert.equal(listCalls, 1, 'a new handler must recover the list from disk');

  const messageResponse = fakeResponse();
  await fresh(fakeRequest('GET', '/dsh-flash-mail/api/message?id=msg-disk'), messageResponse);
  assert.equal(messageResponse.statusCode, 200);
  assert.equal(messageCalls, 1, 'a new handler must recover the body from disk');
});


test('a changed mailbox count invalidates the list cache immediately', async () => {
  listCalls = 0;
  statusState = { unreadCount: 0, totalCount: 1 };
  const fresh = createApiHandler({ prefix: '/dsh-flash-mail', mail: fakeMail });
  const fetch = async (url) => {
    const response = fakeResponse();
    await fresh(fakeRequest('GET', url), response);
    return response;
  };
  await fetch('/dsh-flash-mail/api/status');
  await fetch('/dsh-flash-mail/api/messages?limit=8');
  assert.equal(listCalls, 1);

  statusState = { unreadCount: 1, totalCount: 2 };
  await fetch('/dsh-flash-mail/api/status');
  const after = await fetch('/dsh-flash-mail/api/messages?limit=8');
  assert.equal(after.statusCode, 200);
  assert.equal(listCalls, 2, 'a new inbox count must bypass the stale list');
});

test('an inbox count change and manual receive keep other folder caches', async () => {
  listCalls = 0;
  statusState = { unreadCount: 0, totalCount: 1 };
  const fresh = createApiHandler({ prefix: '/dsh-flash-mail', mail: fakeMail });
  const fetch = async (method, url, body) => {
    const response = fakeResponse();
    await fresh(fakeRequest(method, url, body), response);
    return response;
  };
  await fetch('GET', '/dsh-flash-mail/api/status');
  await fetch('GET', '/dsh-flash-mail/api/messages?folder=Archive%2F2026');
  await fetch('GET', '/dsh-flash-mail/api/messages?folder=sentitems');
  assert.equal(listCalls, 2, 'both folder pages are cached');

  statusState = { unreadCount: 2, totalCount: 3 };
  await fetch('GET', '/dsh-flash-mail/api/status');
  assert.equal((await fetch('GET', '/dsh-flash-mail/api/messages')).statusCode, 200);
  assert.equal(listCalls, 3, 'the changed inbox count refetches only the inbox');
  await fetch('GET', '/dsh-flash-mail/api/messages?folder=Archive%2F2026');
  await fetch('GET', '/dsh-flash-mail/api/messages?folder=sentitems');
  assert.equal(listCalls, 3, 'other folders keep their cached pages after an inbox count change');

  const receive = await fetch('POST', '/dsh-flash-mail/api/receive', { scope: 'current' });
  assert.equal(receive.statusCode, 200);
  await fetch('GET', '/dsh-flash-mail/api/messages?folder=Archive%2F2026');
  await fetch('GET', '/dsh-flash-mail/api/messages?folder=sentitems');
  assert.equal(listCalls, 3, 'manual receive must not evict other folders');
  await fetch('GET', '/dsh-flash-mail/api/messages');
  assert.equal(listCalls, 4, 'manual receive still drops the inbox list cache');
  statusState = { unreadCount: 0, totalCount: 1 };
});
