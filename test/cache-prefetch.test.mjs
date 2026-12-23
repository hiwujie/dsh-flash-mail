// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin
// Cache-first status/list behavior and bounded message prefetch coverage.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApiHandler } from '../lib/api.js';
import * as config from '../lib/config.js';
import { fakeRequest, fakeResponse, json } from './helpers.mjs';

const home = await mkdtemp(join(tmpdir(), 'dsh-flash-mail-cache-prefetch-'));
process.env.FLASH_MAIL_HOME = home;
await config.saveAccount({ email: 'alice@example.com', provider: 'gmail', password: 'app-password' });

let listCalls = 0;
let messageCalls = 0;
let statusCalls = 0;
let readCalls = 0;
let messageGate = null;
let listGate = null;
let failMessageId = '';
let statusState = { unreadCount: 2, totalCount: 5 };
const fakeMail = {
  async status() {
    statusCalls += 1;
    return { displayName: 'INBOX', ...statusState };
  },
  async listMessages() {
    listCalls += 1;
    if (listGate) await listGate;
    return {
      items: [{ id: 'msg-1', subject: 'Hello', isRead: false, hasAttachments: false }],
      total: 1,
      offset: 0,
      limit: 30,
      folder: 'inbox',
    };
  },
  async getMessage(_account, id) {
    messageCalls += 1;
    if (messageGate) await messageGate;
    if (id === failMessageId) throw new Error('synthetic prefetch failure');
    return { id, subject: 'Hello', bodyType: 'TEXT', body: `Body ${id}`, isRead: false, attachments: [], inlineImages: 0 };
  },
  async markRead() {
    readCalls += 1;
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
const tick = (ms = 8) => new Promise((resolve) => setTimeout(resolve, ms));

test('cacheOnly unread answers without touching IMAP and only reports fresh cached data', async () => {
  statusCalls = 0;
  const miss = json((await call('GET', '/dsh-flash-mail/api/unread?cacheOnly=1')).body);
  assert.deepEqual(miss, { ok: true, cached: false });
  assert.equal(statusCalls, 0, 'cacheOnly miss must not start a live status request');

  const live = json((await call('GET', '/dsh-flash-mail/api/status')).body);
  assert.equal(statusCalls, 1);
  const hit = json((await call('GET', '/dsh-flash-mail/api/unread?cacheOnly=1')).body);
  assert.equal(hit.ok, true);
  assert.equal(hit.cached, true);
  assert.equal(hit.unreadCount, live.unreadCount);
  assert.equal(hit.totalCount, live.totalCount);
  assert.equal(hit.account.email, 'alice@example.com');
  assert.equal(statusCalls, 1, 'cacheOnly hit must not start a live status request');
});

test('list pages use a 30-minute stale-while-revalidate window', async () => {
  const realNow = Date.now;
  let now = realNow();
  Date.now = () => now;
  try {
    listCalls = 0;
    const first = await call('GET', '/dsh-flash-mail/api/messages?folder=stale-test&limit=8');
    assert.equal(first.statusCode, 200);
    assert.equal(listCalls, 1);

    // Ten minutes would have bypassed the old five-minute cache. It must now
    // return immediately and start the refresh in the background.
    now += 10 * 60 * 1000;
    let releaseList;
    listGate = new Promise((resolve) => { releaseList = resolve; });
    const stale = await call('GET', '/dsh-flash-mail/api/messages?folder=stale-test&limit=8');
    assert.equal(stale.statusCode, 200);
    assert.equal(listCalls, 2, 'background refresh starts after the 30-second freshness window');
    releaseList();
    listGate = null;
    let refreshed = false;
    for (let i = 0; i < 60; i += 1) {
      await tick(5);
      if (listCalls >= 2) { refreshed = true; break; }
    }
    assert.equal(refreshed, true, 'ten-minute-old cache resolves before the background list refresh completes');
    await tick(20);
    const fresh = await call('GET', '/dsh-flash-mail/api/messages?folder=stale-test&limit=8');
    assert.equal(fresh.statusCode, 200);
    assert.equal(listCalls, 2, 'the refreshed entry is served without another network call');

    now += 31 * 60 * 1000;
    const expired = await call('GET', '/dsh-flash-mail/api/messages?folder=stale-test&limit=8');
    assert.equal(expired.statusCode, 200);
    assert.equal(listCalls, 3, 'a cache older than 30 minutes waits for a fresh list');
  } finally {
    Date.now = realNow;
  }
});

test('message prefetch caches one id, deduplicates concurrent calls and has no read side effect', async () => {
  listCalls = 0;
  messageCalls = 0;
  readCalls = 0;
  failMessageId = '';
  let releaseGate;
  messageGate = new Promise((resolve) => { releaseGate = resolve; });
  const first = call('POST', '/dsh-flash-mail/api/message/prefetch', { id: 'msg-prefetch' });
  const second = call('POST', '/dsh-flash-mail/api/message/prefetch', { id: 'msg-prefetch' });
  for (let i = 0; i < 50 && messageCalls < 1; i += 1) await tick(10);
  assert.equal(messageCalls, 1, 'concurrent prefetch for one id is single-flight');
  releaseGate();
  messageGate = null;
  const [a, b] = await Promise.all([first, second]);
  assert.equal(a.statusCode, 200);
  assert.equal(b.statusCode, 200);
  const bodies = [json(a.body), json(b.body)];
  assert.equal(bodies.every((entry) => entry.ok === true && entry.cached === true), true);
  assert.equal(bodies.some((entry) => entry.prefetched === true), true);
  assert.equal(messageCalls, 1);
  assert.equal(readCalls, 0, 'prefetch never marks a message read');
  assert.equal(listCalls, 0, 'prefetch does not load or mutate the list');

  const cached = json((await call('POST', '/dsh-flash-mail/api/message/prefetch', { id: 'msg-prefetch' })).body);
  assert.deepEqual(cached, { ok: true, cached: true, prefetched: false });
  assert.equal(messageCalls, 1, 'a cached message is never fetched twice');

  const read = json((await call('GET', '/dsh-flash-mail/api/message?id=msg-prefetch')).body);
  assert.equal(read.body, 'Body msg-prefetch');
  assert.equal(messageCalls, 1, 'normal open reuses the prefetched body');
  assert.equal(readCalls, 0);

  failMessageId = 'msg-prefetch-fail';
  const failed = json((await call('POST', '/dsh-flash-mail/api/message/prefetch', { id: failMessageId })).body);
  assert.deepEqual(failed, { ok: true, cached: false, prefetched: false });
  failMessageId = '';
  const retried = json((await call('POST', '/dsh-flash-mail/api/message/prefetch', { id: 'msg-prefetch-fail' })).body);
  assert.equal(retried.cached, true, 'a failed prefetch does not poison the cache');

  const invalid = await call('POST', '/dsh-flash-mail/api/message/prefetch', {});
  assert.equal(invalid.statusCode, 400);
});

test('message cache accepts a 9 MB body under the raised 16 MB per-entry limit', async () => {
  const originalGetMessage = fakeMail.getMessage;
  const bigBody = 'x'.repeat(9 * 1024 * 1024);
  let bigCalls = 0;
  fakeMail.getMessage = async (_account, id) => {
    bigCalls += 1;
    return { id, subject: 'Big HTML', bodyType: 'HTML', body: `<div>${bigBody}</div>`, isRead: true, attachments: [], inlineImages: 0 };
  };
  try {
    const first = await call('GET', '/dsh-flash-mail/api/message?id=msg-9mb');
    assert.equal(first.statusCode, 200);
    const second = await call('GET', '/dsh-flash-mail/api/message?id=msg-9mb');
    assert.equal(second.statusCode, 200);
    assert.equal(bigCalls, 1, 'a 9 MB body fits the raised cache limit and is fetched once');
    const body = json(second.body);
    assert.equal(body.body.length, bigBody.length + 11);
  } finally {
    fakeMail.getMessage = originalGetMessage;
  }
});
