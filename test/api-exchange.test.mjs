// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApiHandler } from '../lib/api.js';
import { fakeRequest, fakeResponse, json } from './helpers.mjs';

const home = await mkdtemp(join(tmpdir(), 'dsh-exchange-mail-api-ews-'));
process.env.EXCHANGE_MAIL_HOME = home;

const calls = [];
const fakeMail = {
  async verifyAccount(account) {
    calls.push(['verify', account.provider, account.endpoint]);
    return { folder: { displayName: 'Inbox', totalCount: 4, unreadCount: 1 }, smtp: null };
  },
  async status() {
    return { displayName: 'Inbox', totalCount: 4, unreadCount: 1 };
  },
  async listMessages() {
    return { items: [], total: 0, offset: 0, limit: 30, folder: 'inbox' };
  },
  async getMessage(account, id) {
    return { id, subject: 'Hello', bodyType: 'TEXT', body: 'Body', attachments: [], inlineImages: 0 };
  },
  async markRead() {
    return true;
  },
  async deleteMessage() {
    return true;
  },
  async sendMessage() {
    return { accepted: 1, messageId: '' };
  },
  async getAttachment() {
    return { name: 'note.txt', contentType: 'text/plain', content: Buffer.from('hello') };
  },
  clearMessageCache() {},
};

after(async () => {
  delete process.env.EXCHANGE_MAIL_HOME;
  await rm(home, { recursive: true, force: true });
});

const handler = createApiHandler({ prefix: '/dsh-exchange-mail', mail: fakeMail });

async function call(method, url, body) {
  const response = fakeResponse();
  await handler(fakeRequest(method, url, body), response);
  return response;
}

test('Exchange accounts can be tested and saved with their EWS fields', async () => {
  const candidate = {
    email: 'carol@example.com',
    provider: 'exchange',
    password: 'exchange-password',
    endpoint: 'https://mail.example.com/EWS/Exchange.asmx',
    username: 'carol',
    domain: 'EXAMPLE',
  };
  const tested = await call('POST', '/dsh-exchange-mail/api/setup/test', candidate);
  assert.equal(tested.statusCode, 200);
  assert.equal(json(tested.body).folder.displayName, 'Inbox');
  assert.deepEqual(calls.findLast((entry) => entry[0] === 'verify'), [
    'verify',
    'exchange',
    'https://mail.example.com/EWS/Exchange.asmx',
  ]);

  const saved = await call('POST', '/dsh-exchange-mail/api/setup/save', candidate);
  assert.equal(saved.statusCode, 200);
  const payload = json(saved.body);
  assert.equal(payload.account.provider, 'exchange');
  assert.equal(payload.account.kind, 'ews');
  assert.equal(payload.account.endpoint, 'https://mail.example.com/EWS/Exchange.asmx');
  assert.equal(payload.account.username, 'carol');
  assert.equal(payload.account.domain, 'EXAMPLE');
  assert.equal(payload.accounts.length, 1);
  assert.equal(saved.body.includes('exchange-password'), false);
});

test('plain HTTP Exchange endpoints are rejected before connecting', async () => {
  const response = await call('POST', '/dsh-exchange-mail/api/setup/test', {
    email: 'carol@example.com',
    provider: 'exchange',
    password: 'x',
    endpoint: 'http://mail.example.com/EWS/Exchange.asmx',
    username: 'carol',
    domain: 'EXAMPLE',
  });
  assert.equal(response.statusCode, 400);
  assert.equal(json(response.body).error.code, 'INVALID_CONFIG');
});

test('the Exchange account appears in the setup payload as active', async () => {
  const setup = json((await call('GET', '/dsh-exchange-mail/api/setup')).body);
  assert.equal(setup.account.provider, 'exchange');
  assert.equal(setup.account.active, true);
  assert.ok(setup.providers.some((provider) => provider.id === 'exchange' && provider.kind === 'ews'));
});
