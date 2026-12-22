// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApiHandler } from '../lib/api.js';
import { MailError } from '../lib/errors.js';
import { apply } from '../lib/index.js';
import { fakeRequest, fakeResponse, json } from './helpers.mjs';

const home = await mkdtemp(join(tmpdir(), 'dsh-flash-mail-api-receive-'));
process.env.FLASH_MAIL_HOME = home;

after(async () => {
  delete process.env.FLASH_MAIL_HOME;
  await rm(home, { recursive: true, force: true });
});

let stat = {
  'one@example.com': { displayName: 'INBOX', unreadCount: 1, totalCount: 2 },
  'two@example.com': { displayName: 'INBOX', unreadCount: 5, totalCount: 8 },
};
const failing = new Set();
const calls = [];
const fakeMail = {
  async status(account) {
    calls.push(['status', account.email]);
    if (failing.has(account.email)) throw new MailError('IMAP_ERROR', '测试账号暂不可用', { status: 502 });
    return { ...stat[account.email] };
  },
  async listMessages(account, params) {
    calls.push(['list', account.email, params]);
    return {
      items: [
        {
          id: `msg-${account.email}`,
          subject: 'Hello',
          preview: '',
          from: { email: 'a@example.com' },
          isRead: false,
          isStarred: false,
          hasAttachments: false,
        },
      ],
      total: 1,
      offset: params.offset,
      limit: params.limit,
      folder: params.folder,
    };
  },
  clearMessageCache() {},
  async closeConnections() {},
};

const handler = createApiHandler({ prefix: '/dsh-flash-mail', mail: fakeMail });

async function call(method, url, body) {
  const response = fakeResponse();
  await handler(fakeRequest(method, url, body), response);
  return response;
}

test('POST /api/receive returns empty results before any account is configured and validates methods/scopes', async () => {
  const current = await call('POST', '/dsh-flash-mail/api/receive');
  assert.equal(current.statusCode, 200);
  const currentBody = json(current.body);
  assert.equal(currentBody.ok, true);
  assert.equal(currentBody.scope, 'current');
  assert.deepEqual(currentBody.results, []);
  assert.equal(Number.isNaN(Date.parse(currentBody.checkedAt)), false);

  const all = await call('POST', '/dsh-flash-mail/api/receive', { scope: 'all' });
  assert.equal(all.statusCode, 200);
  assert.equal(json(all.body).scope, 'all');
  assert.deepEqual(json(all.body).results, []);

  for (const scope of ['bogus', '', 'ALL', null, 5, ['all']]) {
    const bad = await call('POST', '/dsh-flash-mail/api/receive', { scope });
    assert.equal(bad.statusCode, 400, JSON.stringify(scope));
    assert.equal(json(bad.body).error.code, 'MAIL_INVALID');
  }
  assert.equal((await call('GET', '/dsh-flash-mail/api/receive')).statusCode, 405);
  assert.equal((await call('PUT', '/dsh-flash-mail/api/receive', { scope: 'all' })).statusCode, 405);
  assert.equal(calls.length, 0, 'no transport calls before accounts exist');
});

test('POST /api/receive refreshes the active account, all accounts, caches and per-account failures', async () => {
  const two = await call('POST', '/dsh-flash-mail/api/setup/save', {
    email: 'two@example.com',
    provider: 'qq',
    password: 'two-secret-password',
  });
  assert.equal(two.statusCode, 200);
  const one = await call('POST', '/dsh-flash-mail/api/setup/save', {
    email: 'one@example.com',
    provider: 'gmail',
    password: 'one-secret-password',
  });
  assert.equal(one.statusCode, 200);
  const setupBefore = json((await call('GET', '/dsh-flash-mail/api/setup')).body);
  const oneId = setupBefore.accounts.find((account) => account.email === 'one@example.com').id;
  const twoId = setupBefore.accounts.find((account) => account.email === 'two@example.com').id;
  assert.equal(setupBefore.account.email, 'one@example.com');

  // Cached unread and cached list pages are force-refreshed / invalidated by receive.
  stat = {
    'one@example.com': { displayName: 'INBOX', unreadCount: 1, totalCount: 2 },
    'two@example.com': { displayName: 'INBOX', unreadCount: 5, totalCount: 8 },
  };
  calls.length = 0;
  const cachedUnread = json((await call('GET', '/dsh-flash-mail/api/unread')).body);
  assert.equal(cachedUnread.unreadCount, 1);
  await call('GET', '/dsh-flash-mail/api/messages');
  await call('GET', '/dsh-flash-mail/api/messages');
  assert.equal(calls.filter((entry) => entry[0] === 'status').length, 1);
  assert.equal(calls.filter((entry) => entry[0] === 'list').length, 1, 'the list starts cached');

  stat['one@example.com'] = { displayName: 'INBOX', unreadCount: 3, totalCount: 4 };
  calls.length = 0;
  const current = await call('POST', '/dsh-flash-mail/api/receive', {});
  assert.equal(current.statusCode, 200);
  const currentBody = json(current.body);
  assert.equal(currentBody.ok, true);
  assert.equal(currentBody.scope, 'current');
  assert.equal(currentBody.results.length, 1);
  assert.deepEqual(currentBody.results[0], {
    accountId: oneId,
    email: 'one@example.com',
    displayName: 'one',
    connected: true,
    unreadCount: 3,
    totalCount: 4,
    syncedAt: currentBody.results[0].syncedAt,
  });
  assert.ok(currentBody.results[0].syncedAt);
  assert.equal(Number.isNaN(Date.parse(currentBody.checkedAt)), false);
  assert.equal(JSON.stringify(currentBody).includes('one-secret-password'), false);
  assert.equal(JSON.stringify(currentBody).includes('password'), false);
  assert.deepEqual(calls.filter((entry) => entry[0] === 'status'), [['status', 'one@example.com']]);

  const afterReceiveUnread = json((await call('GET', '/dsh-flash-mail/api/unread')).body);
  assert.equal(afterReceiveUnread.unreadCount, 3, 'the fresh status seeded the unread cache');
  assert.equal(calls.filter((entry) => entry[0] === 'status').length, 1);
  await call('GET', '/dsh-flash-mail/api/messages');
  assert.equal(calls.filter((entry) => entry[0] === 'list').length, 1, 'the refreshed account list is fetched again');

  const explicit = await call('POST', '/dsh-flash-mail/api/receive', { scope: 'current' });
  assert.equal(explicit.statusCode, 200);
  assert.equal(json(explicit.body).scope, 'current');
  assert.deepEqual(json(explicit.body).results.map((result) => result.email), ['one@example.com']);

  // 'all' follows config order, includes the active account and does not switch it.
  stat['one@example.com'] = { displayName: 'INBOX', unreadCount: 6, totalCount: 9 };
  stat['two@example.com'] = { displayName: 'INBOX', unreadCount: 5, totalCount: 8 };
  failing.clear();
  calls.length = 0;
  const all = await call('POST', '/dsh-flash-mail/api/receive', { scope: 'all' });
  assert.equal(all.statusCode, 200);
  const allBody = json(all.body);
  assert.equal(allBody.ok, true);
  assert.equal(allBody.scope, 'all');
  assert.deepEqual(allBody.results.map((result) => result.email), ['two@example.com', 'one@example.com']);
  assert.equal(allBody.results[0].accountId, twoId);
  assert.equal(allBody.results[0].connected, true);
  assert.equal(allBody.results[0].unreadCount, 5);
  assert.equal(allBody.results[1].accountId, oneId);
  assert.equal(allBody.results[1].connected, true);
  assert.equal(allBody.results[1].unreadCount, 6);
  assert.equal(allBody.results[1].totalCount, 9);
  assert.deepEqual(
    calls.filter((entry) => entry[0] === 'status').map((entry) => entry[1]),
    ['two@example.com', 'one@example.com'],
  );
  assert.equal(json((await call('GET', '/dsh-flash-mail/api/setup')).body).account.email, 'one@example.com');

  // One failing account is isolated and the HTTP response stays 200.
  failing.add('two@example.com');
  const partial = await call('POST', '/dsh-flash-mail/api/receive', { scope: 'all' });
  assert.equal(partial.statusCode, 200);
  const partialBody = json(partial.body);
  assert.equal(partialBody.ok, true);
  assert.equal(partialBody.scope, 'all');
  assert.equal(partialBody.results.length, 2);
  assert.equal(partialBody.results[0].connected, false);
  assert.equal(partialBody.results[0].error, '测试账号暂不可用');
  assert.equal(partialBody.results[0].accountId, twoId);
  assert.equal(partialBody.results[0].displayName, 'two');
  assert.equal('syncedAt' in partialBody.results[0], false);
  assert.equal('unreadCount' in partialBody.results[0], false);
  assert.equal(partialBody.results[1].connected, true);
  assert.equal(partialBody.results[1].email, 'one@example.com');
  assert.equal(JSON.stringify(partialBody).includes('two-secret-password'), false);
  assert.equal(JSON.stringify(partialBody).includes('one-secret-password'), false);
});

test('the receive route stays behind the /api auth policy', () => {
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
  assert.equal(routes[0].auth({ url: new URL('http://localhost/dsh-flash-mail/api/receive') }), 'required');
  assert.equal(routes[0].auth({ url: new URL('http://localhost/dsh-flash-mail/panel/') }), 'anonymous');
});
