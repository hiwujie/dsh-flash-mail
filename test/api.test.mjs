// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApiHandler } from '../lib/api.js';
import { fakeRequest, fakeResponse, json } from './helpers.mjs';

const home = await mkdtemp(join(tmpdir(), 'dsh-flash-mail-api-'));
process.env.FLASH_MAIL_HOME = home;

const calls = [];
const fakeMail = {
  async verifyAccount(account) {
    calls.push(['verify', account.email]);
    return { folder: { displayName: 'INBOX', totalCount: 4, unreadCount: 1 }, smtp: { verified: true } };
  },
  async status(account) {
    calls.push(['status', account.email]);
    return { displayName: 'INBOX', totalCount: 4, unreadCount: 1 };
  },
  async listMessages(account, params) {
    calls.push(['list', account.email, params]);
    return {
      items: [{ id: 'msg-1', subject: 'Hello', preview: '', from: { email: 'a@example.com' }, isRead: false, hasAttachments: false }],
      total: 1,
      offset: params.offset,
      limit: params.limit,
      folder: params.folder,
    };
  },
  async getMessage(account, id, options) {
    calls.push(['read', account.email, id, options.inlineImages]);
    return { id, subject: 'Hello', bodyType: 'TEXT', body: 'Body', attachments: [], inlineImages: 0 };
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
    return { accepted: 1, messageId: '<test@example.com>' };
  },
  async getAttachment(account, id, attachmentId) {
    calls.push(['attachment', account.email, id, attachmentId]);
    return { name: 'note.txt', contentType: 'text/plain', content: Buffer.from('hello') };
  },
  clearMessageCache() {
    calls.push(['clear']);
  },
};

after(async () => {
  delete process.env.FLASH_MAIL_HOME;
  await rm(home, { recursive: true, force: true });
});

const handler = createApiHandler({ prefix: '/dsh-flash-mail', mail: fakeMail });

async function call(method, url, body) {
  const response = fakeResponse();
  await handler(fakeRequest(method, url, body), response);
  return response;
}

test('panel HTML is served with a restrictive CSP and the mount point redirects', async () => {
  const panel = await call('GET', '/dsh-flash-mail/panel/');
  assert.equal(panel.statusCode, 200);
  assert.match(panel.headers['content-type'], /text\/html/);
  assert.match(panel.headers['content-security-policy'], /frame-ancestors 'self'/);
  assert.equal(panel.headers['cache-control'], 'no-store');

  const redirect = await call('GET', '/dsh-flash-mail');
  assert.equal(redirect.statusCode, 302);
  assert.equal(redirect.headers.location, '/dsh-flash-mail/panel/');

  const missing = await call('GET', '/dsh-flash-mail/panel/not-a-file');
  assert.equal(missing.statusCode, 404);
});

test('a fresh install reports no accounts and unconfigured mail routes return 409', async () => {
  const setup = await call('GET', '/dsh-flash-mail/api/setup');
  assert.equal(setup.statusCode, 200);
  const payload = json(setup.body);
  assert.equal(payload.account.configured, false);
  assert.equal(payload.accounts.length, 0);
  assert.ok(payload.providers.some((provider) => provider.id === 'gmail'));

  const messages = await call('GET', '/dsh-flash-mail/api/messages');
  assert.equal(messages.statusCode, 409);
  assert.equal(json(messages.body).error.code, 'NOT_CONFIGURED');

  const unread = await call('GET', '/dsh-flash-mail/api/unread');
  assert.equal(unread.statusCode, 200);
  assert.equal(json(unread.body).unreadCount, 0);
});

test('setup saves a preset account without exposing the password', async () => {
  const saved = await call('POST', '/dsh-flash-mail/api/setup/save', {
    email: 'alice@gmail.com',
    provider: 'gmail',
    password: 'gmail-app-password',
  });
  assert.equal(saved.statusCode, 200);
  const payload = json(saved.body);
  assert.equal(payload.account.email, 'alice@gmail.com');
  assert.equal(payload.account.provider, 'gmail');
  assert.equal(payload.account.hasPassword, true);
  assert.equal(payload.account.imapHost, 'imap.gmail.com');
  assert.equal(payload.accounts.length, 1);
  assert.equal(saved.body.includes('gmail-app-password'), false);
  assert.equal('password' in payload.account, false);
});

test('connection tests use the preset servers and accept a candidate without saving it', async () => {
  const response = await call('POST', '/dsh-flash-mail/api/setup/test', {
    email: 'bob@qq.com',
    provider: 'qq',
    password: 'qq-auth-code',
  });
  assert.equal(response.statusCode, 200);
  assert.equal(json(response.body).smtp.verified, true);
  assert.ok(calls.some((entry) => entry[0] === 'verify' && entry[1] === 'bob@qq.com'));

  const setup = json((await call('GET', '/dsh-flash-mail/api/setup')).body);
  assert.equal(setup.accounts.length, 1);
});

test('multiple accounts save, activate and switch by id', async () => {
  const second = await call('POST', '/dsh-flash-mail/api/setup/save', {
    email: 'bob@qq.com',
    provider: 'qq',
    password: 'qq-auth-code',
  });
  assert.equal(second.statusCode, 200);
  const afterSecond = json(second.body);
  assert.equal(afterSecond.accounts.length, 2);
  assert.equal(afterSecond.account.email, 'bob@qq.com');

  const gmail = afterSecond.accounts.find((account) => account.email === 'alice@gmail.com');
  const switched = await call('POST', '/dsh-flash-mail/api/accounts/select', { id: gmail.id });
  assert.equal(switched.statusCode, 200);
  assert.equal(json(switched.body).account.email, 'alice@gmail.com');

  const status = await call('GET', '/dsh-flash-mail/api/status');
  assert.equal(status.statusCode, 200);
  assert.equal(json(status.body).account.email, 'alice@gmail.com');
});

test('messages, reading, sending and attachments all use the active account', async () => {
  const list = await call('GET', '/dsh-flash-mail/api/messages?folder=inbox&filter=unread&q=hello&limit=10');
  assert.equal(list.statusCode, 200);
  assert.equal(json(list.body).items[0].id, 'msg-1');
  const listCall = calls.findLast((entry) => entry[0] === 'list');
  assert.equal(listCall[1], 'alice@gmail.com');
  assert.equal(listCall[2].filter, 'unread');
  assert.equal(listCall[2].query, 'hello');

  const message = await call('GET', '/dsh-flash-mail/api/message?id=msg-1');
  assert.equal(message.statusCode, 200);
  assert.equal(json(message.body).subject, 'Hello');
  assert.equal(calls.findLast((entry) => entry[0] === 'read')[3], 'url');

  const mark = await call('POST', '/dsh-flash-mail/api/read', { id: 'msg-1', read: false });
  assert.equal(mark.statusCode, 200);
  assert.equal(calls.findLast((entry) => entry[0] === 'mark')[3], false);

  const send = await call('POST', '/dsh-flash-mail/api/send', {
    to: 'someone@example.com',
    cc: 'copy@example.com',
    subject: 'Test',
    text: 'Hello',
  });
  assert.equal(send.statusCode, 200);
  const sendCall = calls.findLast((entry) => entry[0] === 'send');
  assert.equal(sendCall[1], 'alice@gmail.com');
  assert.deepEqual(sendCall[2].to, ['someone@example.com']);
  assert.deepEqual(sendCall[2].cc, ['copy@example.com']);

  const attachment = await call('GET', '/dsh-flash-mail/api/attachment?item=msg-1&attachment=0');
  assert.equal(attachment.statusCode, 200);
  assert.equal(attachment.headers['content-type'], 'text/plain');
  assert.equal(attachment.body, 'hello');
});

test('the star route toggles starred state and starred filter/folder reach the transport', async () => {
  const starred = await call('POST', '/dsh-flash-mail/api/star', { id: 'msg-1', starred: true });
  assert.equal(starred.statusCode, 200);
  assert.deepEqual(json(starred.body), { ok: true, starred: true });
  assert.deepEqual(calls.findLast((entry) => entry[0] === 'star'), ['star', 'alice@gmail.com', 'msg-1', true]);

  const unstarred = await call('POST', '/dsh-flash-mail/api/star', { id: 'msg-1', starred: false });
  assert.deepEqual(json(unstarred.body), { ok: true, starred: false });
  assert.deepEqual(calls.findLast((entry) => entry[0] === 'star'), ['star', 'alice@gmail.com', 'msg-1', false]);

  const defaultStarred = await call('POST', '/dsh-flash-mail/api/star', { id: 'msg-1' });
  assert.deepEqual(json(defaultStarred.body), { ok: true, starred: true });
  assert.deepEqual(calls.findLast((entry) => entry[0] === 'star'), ['star', 'alice@gmail.com', 'msg-1', true]);

  const starCalls = calls.filter((entry) => entry[0] === 'star').length;
  const badValue = await call('POST', '/dsh-flash-mail/api/star', { id: 'msg-1', starred: 'yes' });
  assert.equal(badValue.statusCode, 400);
  assert.equal(json(badValue.body).error.code, 'MAIL_INVALID');
  const missingId = await call('POST', '/dsh-flash-mail/api/star', { starred: true });
  assert.equal(missingId.statusCode, 400);
  assert.equal(json(missingId.body).error.code, 'MAIL_INVALID');
  assert.equal(calls.filter((entry) => entry[0] === 'star').length, starCalls, 'invalid star requests never reach the transport');
  assert.equal((await call('GET', '/dsh-flash-mail/api/star')).statusCode, 405);

  const filterStarred = await call('GET', '/dsh-flash-mail/api/messages?folder=inbox&filter=starred&refresh=1');
  assert.equal(filterStarred.statusCode, 200);
  let listCall = calls.findLast((entry) => entry[0] === 'list');
  assert.equal(listCall[2].folder, 'inbox');
  assert.equal(listCall[2].filter, 'starred');

  const virtualStarred = await call('GET', '/dsh-flash-mail/api/messages?folder=starred&filter=unread&q=star&refresh=1');
  assert.equal(virtualStarred.statusCode, 200);
  assert.equal(json(virtualStarred.body).folder, 'starred');
  listCall = calls.findLast((entry) => entry[0] === 'list');
  assert.equal(listCall[2].folder, 'starred');
  assert.equal(listCall[2].filter, 'unread');
  assert.equal(listCall[2].query, 'star');
});

test('invalid input is rejected and deleting an account falls back to another', async () => {
  const invalid = await call('POST', '/dsh-flash-mail/api/setup/save', {
    email: 'custom@example.com',
    provider: 'custom',
    password: 'x',
  });
  assert.equal(invalid.statusCode, 400);
  assert.equal(json(invalid.body).error.code, 'INVALID_CONFIG');

  const noRecipient = await call('POST', '/dsh-flash-mail/api/send', { to: 'not-an-address', subject: 'x', text: 'x' });
  assert.equal(noRecipient.statusCode, 400);
  assert.equal(json(noRecipient.body).error.code, 'MAIL_INVALID');

  const setup = json((await call('GET', '/dsh-flash-mail/api/setup')).body);
  const deleted = await call('POST', '/dsh-flash-mail/api/setup/reset', { id: setup.account.id });
  assert.equal(deleted.statusCode, 200);
  const payload = json(deleted.body);
  assert.equal(payload.accounts.length, 1);
  assert.equal(payload.account.email, 'bob@qq.com');

  const method = await call('POST', '/dsh-flash-mail/api/setup');
  assert.equal(method.statusCode, 405);
  const unknown = await call('GET', '/dsh-flash-mail/api/unknown');
  assert.equal(unknown.statusCode, 404);
});
