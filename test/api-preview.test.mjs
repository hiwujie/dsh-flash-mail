// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin
// Modified 2026-12-27: preview reads skip contact collection and honor an explicit account selector.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApiHandler } from '../lib/api.js';
import { fakeRequest, fakeResponse, json } from './helpers.mjs';

const home = await mkdtemp(join(tmpdir(), 'dsh-flash-mail-preview-'));
process.env.FLASH_MAIL_HOME = home;

const seenAccounts = [];
let markReadCalls = 0;
const fakeMail = {
  async verifyAccount() {
    return { folder: { displayName: 'INBOX', totalCount: 1, unreadCount: 0 }, smtp: null };
  },
  async status() {
    return { displayName: 'INBOX', totalCount: 1, unreadCount: 0 };
  },
  async getMessage(account, id) {
    seenAccounts.push(account?.email || '');
    return {
      id,
      subject: 'Preview me',
      from: { name: 'Bob', email: 'bob@example.com' },
      bodyType: 'TEXT',
      body: 'Body',
      isRead: false,
      attachments: [],
    };
  },
  async markRead() {
    markReadCalls += 1;
    return true;
  },
};

const handler = createApiHandler({ prefix: '/dsh-flash-mail', mail: fakeMail });

async function call(method, url, body) {
  const response = fakeResponse();
  await handler(fakeRequest(method, url, body), response);
  return response;
}

after(async () => {
  delete process.env.FLASH_MAIL_HOME;
  await rm(home, { recursive: true, force: true });
});

test('a preview read uses the explicit account and does not collect contacts', async () => {
  const saved = await call('POST', '/dsh-flash-mail/api/setup/save', {
    email: 'me@gmail.com',
    provider: 'gmail',
    password: 'app-password',
  });
  assert.equal(saved.statusCode, 200);

  const preview = await call('GET', '/dsh-flash-mail/api/message?id=msg-1&preview=1&account=me%40gmail.com');
  assert.equal(preview.statusCode, 200);
  assert.equal(json(preview.body).subject, 'Preview me');
  assert.deepEqual(seenAccounts, ['me@gmail.com'], 'the account selector reaches the transport');
  assert.equal(markReadCalls, 0, 'a preview never marks the message read');

  const afterPreview = json((await call('GET', '/dsh-flash-mail/api/contacts?q=bob')).body);
  assert.deepEqual(afterPreview.contacts, [], 'a preview must not learn contacts');

  const normal = await call('GET', '/dsh-flash-mail/api/message?id=msg-1');
  assert.equal(normal.statusCode, 200);
  const afterNormal = json((await call('GET', '/dsh-flash-mail/api/contacts?q=bob')).body);
  assert.equal(afterNormal.contacts.length, 1, 'a normal read still collects the sender');
  assert.equal(afterNormal.contacts[0].email, 'bob@example.com');
});
