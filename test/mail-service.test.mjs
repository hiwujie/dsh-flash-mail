// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as config from '../lib/config.js';
import { MailError } from '../lib/errors.js';
import { createMailService, invalidateUnread } from '../lib/service.js';

const home = await mkdtemp(join(tmpdir(), 'dsh-flash-mail-service-'));
process.env.FLASH_MAIL_HOME = home;

after(async () => {
  delete process.env.FLASH_MAIL_HOME;
  await rm(home, { recursive: true, force: true });
});

await config.saveAccount({ email: 'alice@example.com', provider: 'gmail', password: 'app-password' });
await config.saveAccount({ email: 'bob@qq.com', provider: 'qq', password: 'qq-auth-code' });
await config.selectAccount('alice@example.com');
const accountInfo = await config.loadConfig();
const aliceId = accountInfo.accounts.find((account) => account.email === 'alice@example.com').id;
const bobId = accountInfo.accounts.find((account) => account.email === 'bob@qq.com').id;

const calls = [];
const fakeMail = {
  async verifyAccount(account) {
    calls.push(['verify', account.email]);
    return { folder: { displayName: 'INBOX', totalCount: 4, unreadCount: 1 }, smtp: { verified: true } };
  },
  async status(account) {
    calls.push(['status', account.email]);
    return { displayName: 'INBOX', unreadCount: 2, totalCount: 5 };
  },
  async listMessages(account, params) {
    calls.push(['list', account.email, params]);
    return {
      items: [{ id: 'msg-1', subject: 'Hello', preview: '', from: { email: 'a@example.com' }, isRead: false, isStarred: false, hasAttachments: false }],
      total: 1,
      offset: params.offset,
      limit: params.limit,
      folder: params.folder,
    };
  },
  async getMessage(account, id, options) {
    calls.push(['read', account.email, id, options]);
    return { id, subject: 'Hello', bodyType: 'TEXT', body: 'Body', isStarred: false, attachments: [], inlineImages: 0 };
  },
  async markRead(account, id, isRead) {
    calls.push(['mark', account.email, id, isRead]);
    return true;
  },
  async setStarred(account, id, starred) {
    calls.push(['star', account.email, id, starred]);
    return true;
  },
  async deleteMessage(account, id, options) {
    calls.push(['delete', account.email, id, options.hard]);
    return true;
  },
  async sendMessage(account, payload) {
    calls.push(['send', account.email, payload]);
    return { accepted: payload.to.length, messageId: '<test@example.com>' };
  },
  async getAttachment(account, id, attachmentId) {
    calls.push(['attachment', account.email, id, attachmentId]);
    return { name: 'note.txt', contentType: 'text/plain', content: Buffer.from('hello') };
  },
  clearMessageCache() {
    calls.push(['clear']);
  },
  async closeConnections() {
    calls.push(['close']);
  },
};

async function withTempHome(run) {
  const previous = process.env.FLASH_MAIL_HOME;
  const directory = await mkdtemp(join(tmpdir(), 'dsh-flash-mail-service-home-'));
  process.env.FLASH_MAIL_HOME = directory;
  try {
    return await run(directory);
  } finally {
    process.env.FLASH_MAIL_HOME = previous;
    await rm(directory, { recursive: true, force: true });
  }
}

test('mail operations default to the active account and accept id, email and account selectors', async () => {
  const service = createMailService({ mail: fakeMail, prefix: '/custom' });
  calls.length = 0;

  const activeStatus = await service.status();
  assert.equal(activeStatus.account.email, 'alice@example.com');
  assert.equal(activeStatus.connected, true);
  assert.equal(activeStatus.unreadCount, 2);
  assert.equal(activeStatus.totalCount, 5);
  assert.equal(activeStatus.folderName, 'INBOX');
  assert.equal(activeStatus.account.active, true);
  assert.ok(activeStatus.syncedAt);

  const bobStatus = await service.status({ account: 'bob@qq.com' });
  assert.equal(bobStatus.account.email, 'bob@qq.com');
  assert.equal(calls.findLast((entry) => entry[0] === 'status')[1], 'bob@qq.com');

  const byId = await service.status({ account: bobId });
  assert.equal(byId.account.email, 'bob@qq.com');

  const accountObject = accountInfo.accounts.find((account) => account.email === 'alice@example.com');
  assert.deepEqual(await service.folderStatus({ account: accountObject }), {
    displayName: 'INBOX',
    unreadCount: 2,
    totalCount: 5,
  });

  const listed = await service.listMessages({
    account: 'bob@qq.com',
    folder: 'sentitems',
    offset: 10,
    limit: 5,
    filter: 'unread',
    query: 'hi',
    force: true,
  });
  assert.equal(listed.items[0].id, 'msg-1');
  const listCall = calls.findLast((entry) => entry[0] === 'list');
  assert.equal(listCall[1], 'bob@qq.com');
  assert.deepEqual(listCall[2], {
    folder: 'sentitems',
    offset: 10,
    limit: 5,
    query: 'hi',
    filter: 'unread',
    from: '',
    to: '',
    subject: '',
    body: '',
    text: '',
    attachmentName: '',
    since: '',
    until: '',
    force: true,
  });

  const message = await service.getMessage({ account: 'bob@qq.com', id: 'msg-1', inlineImages: 'url' });
  assert.equal(message.id, 'msg-1');
  const readCall = calls.findLast((entry) => entry[0] === 'read');
  assert.equal(readCall[1], 'bob@qq.com');
  assert.equal(readCall[2], 'msg-1');
  assert.equal(readCall[3].inlineImages, 'url');
  assert.equal(readCall[3].attachmentUrl({ id: 'file 1' }), '/custom/api/attachment?item=msg-1&attachment=file%201');

  const unread = await service.unread({ account: 'bob@qq.com', force: true });
  assert.equal(unread.account.email, 'bob@qq.com');
  assert.equal(unread.unreadCount, 2);
  assert.equal(unread.folderName, 'INBOX');

  const attachment = await service.getAttachment({ account: 'bob@qq.com', item: 'msg-1', attachment: 'att-1' });
  assert.equal(attachment.name, 'note.txt');
  assert.deepEqual(calls.findLast((entry) => entry[0] === 'attachment'), ['attachment', 'bob@qq.com', 'msg-1', 'att-1']);

  await service.markRead({ account: 'bob@qq.com', id: 'msg-1', read: false });
  assert.deepEqual(calls.findLast((entry) => entry[0] === 'mark'), ['mark', 'bob@qq.com', 'msg-1', false]);

  await service.deleteMessage({ account: 'bob@qq.com', id: 'msg-1', hard: true });
  assert.deepEqual(calls.findLast((entry) => entry[0] === 'delete'), ['delete', 'bob@qq.com', 'msg-1', true]);

  const sent = await service.sendMessage({ account: 'bob@qq.com', to: ['a@example.com'], cc: [], subject: 'Hi', text: 'Hello' });
  assert.deepEqual(sent, { accepted: 1, messageId: '<test@example.com>' });
  const sendCall = calls.findLast((entry) => entry[0] === 'send');
  assert.equal(sendCall[1], 'bob@qq.com');
  assert.deepEqual(sendCall[2], {
    to: ['a@example.com'],
    cc: [],
    bcc: [],
    subject: 'Hi',
    text: 'Hello',
    html: '',
    attachments: [],
    inReplyTo: '',
    references: [],
  });
});

test('cache:false bypasses the memory and disk caches', async () => {
  await withTempHome(async (directory) => {
    await config.saveAccount({ email: 'alice@example.com', provider: 'gmail', password: 'pw' });
    const service = createMailService({ mail: fakeMail, cache: false });
    calls.length = 0;

    await service.listMessages();
    await service.listMessages();
    await service.getMessage({ id: 'msg-1' });
    await service.getMessage({ id: 'msg-1' });
    await service.unread();
    await service.unread();

    assert.equal(calls.filter((entry) => entry[0] === 'list').length, 2);
    assert.equal(calls.filter((entry) => entry[0] === 'read').length, 2);
    assert.equal(calls.filter((entry) => entry[0] === 'status').length, 2);
    await assert.rejects(() => readdir(join(directory, 'cache')), (error) => error.code === 'ENOENT');
  });
});

test('saving an account clears list, message and unread caches and the transport caches', async () => {
  invalidateUnread();
  const service = createMailService({ mail: fakeMail });
  calls.length = 0;

  // A fresh status seeds the mailbox counts the list cache is validated against.
  await service.unread();
  await service.listMessages();
  await service.getMessage({ id: 'msg-1' });
  assert.equal(calls.filter((entry) => entry[0] === 'status').length, 1);
  assert.equal(calls.filter((entry) => entry[0] === 'list').length, 1);
  assert.equal(calls.filter((entry) => entry[0] === 'read').length, 1);

  await service.listMessages();
  await service.getMessage({ id: 'msg-1' });
  await service.unread();
  assert.equal(calls.filter((entry) => entry[0] === 'list').length, 1, 'the list should come from the cache');
  assert.equal(calls.filter((entry) => entry[0] === 'read').length, 1, 'the body should come from the cache');
  assert.equal(calls.filter((entry) => entry[0] === 'status').length, 1, 'the unread count should come from the cache');

  const saved = await service.saveAccount({ id: aliceId, email: 'alice@example.com', provider: 'gmail' });
  assert.equal(saved.account.email, 'alice@example.com');
  assert.ok(calls.some((entry) => entry[0] === 'clear'));
  assert.ok(calls.some((entry) => entry[0] === 'close'));

  await service.listMessages();
  await service.getMessage({ id: 'msg-1' });
  await service.unread();
  assert.equal(calls.filter((entry) => entry[0] === 'list').length, 2);
  assert.equal(calls.filter((entry) => entry[0] === 'read').length, 2);
  assert.equal(calls.filter((entry) => entry[0] === 'status').length, 2);
});

test('setStarred patches the cached message, invalidates lists and leaves the unread cache alone', async () => {
  invalidateUnread();
  const service = createMailService({ mail: fakeMail });
  calls.length = 0;
  const select = { account: 'alice@example.com' };

  await service.unread(select);
  await service.listMessages({ ...select, force: true });
  await service.getMessage({ ...select, id: 'msg-1', force: true });
  assert.equal(calls.filter((entry) => entry[0] === 'status').length, 1);
  assert.equal(calls.filter((entry) => entry[0] === 'list').length, 1);
  assert.equal(calls.filter((entry) => entry[0] === 'read').length, 1);

  assert.equal(await service.setStarred({ ...select, id: 'msg-1', starred: true }), true);
  assert.deepEqual(calls.findLast((entry) => entry[0] === 'star'), ['star', 'alice@example.com', 'msg-1', true]);
  assert.equal((await service.getMessage({ ...select, id: 'msg-1' })).isStarred, true);
  assert.equal(calls.filter((entry) => entry[0] === 'read').length, 1, 'the cached message is patched in place');
  await service.listMessages(select);
  assert.equal(calls.filter((entry) => entry[0] === 'list').length, 2, 'list pages are invalidated by starring');
  const unread = await service.unread(select);
  assert.equal(unread.account.email, 'alice@example.com');
  assert.equal(calls.filter((entry) => entry[0] === 'status').length, 1, 'starring does not invalidate the unread cache');

  assert.equal(await service.setStarred({ ...select, id: 'msg-1', starred: false }), true);
  assert.deepEqual(calls.findLast((entry) => entry[0] === 'star'), ['star', 'alice@example.com', 'msg-1', false]);
  assert.equal((await service.getMessage({ ...select, id: 'msg-1' })).isStarred, false);
  assert.equal(calls.filter((entry) => entry[0] === 'read').length, 1);

  await assert.rejects(
    () => service.setStarred({ ...select, id: '', starred: true }),
    (error) => error.code === 'MAIL_INVALID' && error.status === 400,
  );
  await assert.rejects(
    () => service.setStarred({ account: 'nobody@example.com', id: 'msg-1', starred: true }),
    (error) => error.code === 'ACCOUNT_NOT_FOUND',
  );
  assert.equal(calls.filter((entry) => entry[0] === 'star').length, 2, 'invalid calls never reach the transport');
});

test('missing identifiers and unknown selectors fail with the shared error codes', async () => {
  const service = createMailService({ mail: fakeMail });
  calls.length = 0;

  await assert.rejects(
    () => service.status({ account: 'nobody@example.com' }),
    (error) => error.code === 'ACCOUNT_NOT_FOUND' && error.status === 404,
  );
  await assert.rejects(
    () => service.listMessages({ account: 'nobody@example.com' }),
    (error) => error.code === 'ACCOUNT_NOT_FOUND',
  );
  await assert.rejects(
    () => service.getMessage({ id: '   ' }),
    (error) => error.code === 'MAIL_INVALID' && error.status === 400 && error.message === '缺少邮件 ID',
  );
  await assert.rejects(
    () => service.getAttachment({}),
    (error) => error.code === 'MAIL_INVALID' && error.message === '缺少邮件 ID',
  );
  await assert.rejects(
    () => service.getAttachment({ item: 'msg-1' }),
    (error) => error.code === 'MAIL_INVALID' && error.message === '缺少附件 ID',
  );
  await assert.rejects(
    () => service.sendMessage({ to: [] }),
    (error) => error.code === 'MAIL_INVALID' && error.message === '缺少收件人',
  );
  await assert.rejects(
    () => service.selectAccount(''),
    (error) => error.code === 'MAIL_INVALID' && error.message === '缺少账号 ID',
  );
  assert.equal(
    calls.filter((entry) => ['status', 'list', 'read', 'mark', 'delete', 'send', 'attachment'].includes(entry[0])).length,
    0,
    'invalid requests must not reach the transport',
  );
});

test('unconfigured mailboxes fail mail operations and report not-configured status', async () => {
  const service = createMailService({ mail: fakeMail });
  const first = await service.deleteAccount(aliceId);
  assert.equal(first.accounts.some((account) => account.email === 'alice@example.com'), false);
  assert.equal(first.account.email, 'bob@qq.com');
  const second = await service.deleteAccount(bobId);
  assert.equal(second.accounts.length, 0);
  assert.equal(second.account.configured, false);

  await assert.rejects(
    () => service.listMessages(),
    (error) => error.code === 'NOT_CONFIGURED' && error.status === 409,
  );
  await assert.rejects(() => service.getMessage({ id: 'msg-1' }), (error) => error.code === 'NOT_CONFIGURED');
  await assert.rejects(
    () => service.sendMessage({ to: ['a@example.com'] }),
    (error) => error.code === 'NOT_CONFIGURED',
  );

  const unread = await service.unread();
  assert.equal(unread.connected, false);
  assert.equal(unread.reason, 'not-configured');
  assert.equal(unread.unreadCount, 0);
  assert.ok(unread.syncedAt);
  const status = await service.status();
  assert.equal(status.connected, false);
  assert.equal(status.reason, 'not-configured');
  assert.equal('syncedAt' in status, false);
});

test('receive refreshes current or all accounts, invalidates their lists and isolates failures', async () => {
  await withTempHome(async () => {
    await config.saveAccount({ email: 'one@example.com', provider: 'gmail', password: 'pw-one-secret' });
    await config.saveAccount({ email: 'two@example.com', provider: 'qq', password: 'pw-two-secret' });
    const configBefore = await config.loadConfig();
    const oneId = configBefore.accounts.find((account) => account.email === 'one@example.com').id;
    const twoId = configBefore.accounts.find((account) => account.email === 'two@example.com').id;
    await config.selectAccount('one@example.com');

    const localCalls = [];
    let status = {
      'one@example.com': { displayName: 'INBOX', unreadCount: 1, totalCount: 4 },
      'two@example.com': { displayName: 'INBOX', unreadCount: 2, totalCount: 6 },
    };
    let failing = new Set();
    const receiveMail = {
      async status(account) {
        localCalls.push(['status', account.email]);
        if (failing.has(account.email)) throw new MailError('IMAP_ERROR', `mailbox down for ${account.email}`, { status: 502 });
        return { ...status[account.email] };
      },
      async listMessages(account, params) {
        localCalls.push(['list', account.email, params]);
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
      clearMessageCache() {
        localCalls.push(['clear']);
      },
      async closeConnections() {
        localCalls.push(['close']);
      },
    };
    const service = createMailService({ mail: receiveMail });

    // Seed statuses and list caches for both accounts so invalidation is observable.
    await service.status({ account: 'one@example.com' });
    await service.status({ account: 'two@example.com' });
    await service.listMessages({ account: 'one@example.com' });
    await service.listMessages({ account: 'two@example.com' });
    await service.listMessages({ account: 'one@example.com' });
    await service.listMessages({ account: 'two@example.com' });
    assert.equal(localCalls.filter((entry) => entry[0] === 'status').length, 2);
    assert.equal(localCalls.filter((entry) => entry[0] === 'list').length, 2, 'both list pages start cached');

    status = {
      'one@example.com': { displayName: 'INBOX', unreadCount: 3, totalCount: 9 },
      'two@example.com': { displayName: 'INBOX', unreadCount: 2, totalCount: 6 },
    };
    localCalls.length = 0;
    const current = await service.receive();
    assert.equal(current.scope, 'current');
    assert.ok(current.checkedAt);
    assert.equal(Number.isNaN(Date.parse(current.checkedAt)), false);
    assert.equal(current.results.length, 1);
    assert.deepEqual(current.results[0], {
      accountId: oneId,
      email: 'one@example.com',
      displayName: 'one',
      connected: true,
      unreadCount: 3,
      totalCount: 9,
      syncedAt: current.results[0].syncedAt,
    });
    assert.ok(current.results[0].syncedAt);
    assert.deepEqual(localCalls.filter((entry) => entry[0] === 'status'), [['status', 'one@example.com']]);

    // The refreshed account's list cache is dropped; the other account's cache is untouched.
    await service.listMessages({ account: 'one@example.com' });
    await service.listMessages({ account: 'two@example.com' });
    assert.deepEqual(
      localCalls.filter((entry) => entry[0] === 'list').map((entry) => entry[1]),
      ['one@example.com'],
    );

    // The fresh status updates the unread cache (no additional status call).
    const unreadOne = await service.unread({ account: 'one@example.com' });
    assert.equal(unreadOne.unreadCount, 3);
    const unreadTwo = await service.unread({ account: 'two@example.com' });
    assert.equal(unreadTwo.unreadCount, 2);
    assert.equal(localCalls.filter((entry) => entry[0] === 'status').length, 1);

    // 'all' covers every configured account in config order, keeps the active
    // account unchanged and isolates a failing account.
    status = {
      'one@example.com': { displayName: 'INBOX', unreadCount: 4, totalCount: 10 },
      'two@example.com': { displayName: 'INBOX', unreadCount: 2, totalCount: 6 },
    };
    failing = new Set(['two@example.com']);
    localCalls.length = 0;
    const all = await service.receive({ scope: 'all' });
    assert.equal(all.scope, 'all');
    assert.ok(all.checkedAt);
    assert.equal(all.results.length, 2);
    assert.deepEqual(all.results.map((result) => result.email), ['one@example.com', 'two@example.com']);
    assert.equal(all.results[0].connected, true);
    assert.equal(all.results[0].unreadCount, 4);
    assert.equal(all.results[0].totalCount, 10);
    assert.equal(all.results[0].accountId, oneId);
    assert.equal(all.results[1].connected, false);
    assert.equal(all.results[1].accountId, twoId);
    assert.equal(all.results[1].email, 'two@example.com');
    assert.equal(all.results[1].displayName, 'two');
    assert.equal(all.results[1].error, 'mailbox down for two@example.com');
    assert.equal('syncedAt' in all.results[1], false);
    assert.equal('unreadCount' in all.results[1], false);
    assert.equal(JSON.stringify(all).includes('pw-one-secret'), false);
    assert.equal(JSON.stringify(all).includes('pw-two-secret'), false);
    assert.equal(JSON.stringify(all).includes('password'), false);
    assert.equal((await config.loadConfig()).active.email, 'one@example.com', 'receiving never switches the active account');
    assert.deepEqual(
      localCalls.filter((entry) => entry[0] === 'status').map((entry) => entry[1]),
      ['one@example.com', 'two@example.com'],
    );

    // Only refreshed accounts lose their cache; the failed account keeps its previous page.
    localCalls.length = 0;
    await service.listMessages({ account: 'one@example.com' });
    await service.listMessages({ account: 'two@example.com' });
    assert.deepEqual(
      localCalls.filter((entry) => entry[0] === 'list').map((entry) => entry[1]),
      ['one@example.com'],
      'the successful account is refreshed and the failed account keeps its cached page',
    );

    // Invalid scopes fail before touching any account.
    localCalls.length = 0;
    for (const scope of ['bogus', '', 'ALL', null, 5, ['all']]) {
      await assert.rejects(
        () => service.receive({ scope }),
        (error) => error.code === 'MAIL_INVALID' && error.status === 400,
        String(scope),
      );
    }
    assert.equal(localCalls.length, 0);
  });
});

test('receive returns no results when no accounts are configured and dedupes concurrent refreshes', async () => {
  await withTempHome(async () => {
    const untouched = createMailService({
      mail: {
        async status() {
          throw new Error('status must not be called without an account');
        },
        async listMessages() {
          throw new Error('list must not be called without an account');
        },
      },
    });
    const emptyCurrent = await untouched.receive();
    assert.equal(emptyCurrent.scope, 'current');
    assert.deepEqual(emptyCurrent.results, []);
    assert.equal(Number.isNaN(Date.parse(emptyCurrent.checkedAt)), false);
    const emptyAll = await untouched.receive({ scope: 'all' });
    assert.equal(emptyAll.scope, 'all');
    assert.deepEqual(emptyAll.results, []);
  });

  await withTempHome(async () => {
    await config.saveAccount({ email: 'solo@example.com', provider: 'gmail', password: 'solo-secret' });
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    let started;
    const statusStarted = new Promise((resolve) => {
      started = resolve;
    });
    let statusCalls = 0;
    const gatedMail = {
      async status() {
        statusCalls += 1;
        started();
        await gate;
        return { displayName: 'INBOX', unreadCount: 5, totalCount: 7 };
      },
      async listMessages(account, params) {
        return { items: [], total: 0, offset: params.offset, limit: params.limit, folder: params.folder };
      },
      clearMessageCache() {},
      async closeConnections() {},
    };
    const service = createMailService({ mail: gatedMail });
    const first = service.receive();
    const second = service.receive();
    await statusStarted;
    await new Promise((resolve) => setTimeout(resolve, 10));
    release();
    const [resultA, resultB] = await Promise.all([first, second]);
    assert.equal(statusCalls, 1, 'concurrent receive calls share one in-flight refresh per account');
    for (const result of [resultA, resultB]) {
      assert.equal(result.scope, 'current');
      assert.equal(result.results.length, 1);
      assert.equal(result.results[0].connected, true);
      assert.equal(result.results[0].unreadCount, 5);
      assert.equal(result.results[0].totalCount, 7);
    }
    assert.equal(JSON.stringify(resultA).includes('solo-secret'), false);
  });
});
