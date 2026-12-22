// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApiHandler } from '../lib/api.js';
import { fakeRequest, fakeResponse, json } from './helpers.mjs';

const home = await mkdtemp(join(tmpdir(), 'dsh-flash-mail-api-contacts-'));
process.env.FLASH_MAIL_HOME = home;

let listFrom = { name: 'Alice', email: 'alice@example.com' };
const fakeMail = {
  async verifyAccount() {
    return { folder: { displayName: 'INBOX', totalCount: 1, unreadCount: 0 }, smtp: null };
  },
  async status() {
    return { displayName: 'INBOX', totalCount: 1, unreadCount: 0 };
  },
  async listMessages(account, params) {
    return {
      items: [{ id: 'msg-1', subject: 'Hello', from: listFrom, isRead: true, hasAttachments: false }],
      total: 1,
      offset: params.offset,
      limit: params.limit,
      folder: params.folder,
    };
  },
  async getMessage(account, id) {
    return {
      id,
      subject: 'Hello',
      from: { name: 'Bob', email: 'bob@example.com' },
      to: [{ name: 'Me', email: 'me@gmail.com' }],
      cc: [{ name: 'Carol', email: 'carol@example.com' }],
      bodyType: 'TEXT',
      body: 'Body',
      attachments: [],
    };
  },
  async markRead() {
    return true;
  },
  async deleteMessage() {
    return true;
  },
  async sendMessage() {
    return { accepted: 2, messageId: '<test@example.com>' };
  },
  async getAttachment() {
    return { name: 'a.txt', contentType: 'text/plain', content: Buffer.from('x') };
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

test('mail operations collect correspondents incrementally and expose them through the API', async () => {
  const saved = await call('POST', '/dsh-flash-mail/api/setup/save', {
    email: 'me@gmail.com',
    provider: 'gmail',
    password: 'app-password',
  });
  assert.equal(saved.statusCode, 200);

  const initial = json((await call('GET', '/dsh-flash-mail/api/settings')).body);
  assert.equal(initial.ok, true);
  assert.equal(initial.autoCollectContacts, true);

  const list = await call('GET', '/dsh-flash-mail/api/messages');
  assert.equal(list.statusCode, 200);
  let contacts = json((await call('GET', '/dsh-flash-mail/api/contacts')).body);
  assert.equal(contacts.contacts.some((contact) => contact.email === 'alice@example.com'), true);

  const message = await call('GET', '/dsh-flash-mail/api/message?id=msg-1');
  assert.equal(message.statusCode, 200);
  contacts = json((await call('GET', '/dsh-flash-mail/api/contacts?q=bob')).body);
  assert.deepEqual(contacts.contacts.map((contact) => contact.email), ['bob@example.com']);

  const sent = await call('POST', '/dsh-flash-mail/api/send', {
    to: 'dave@example.com',
    cc: 'erin@example.com',
    subject: 'Hello',
    text: 'Hi',
  });
  assert.equal(sent.statusCode, 200);
  contacts = json((await call('GET', '/dsh-flash-mail/api/contacts?q=example.com')).body);
  const emails = new Set(contacts.contacts.map((contact) => contact.email));
  for (const email of ['alice@example.com', 'bob@example.com', 'dave@example.com', 'erin@example.com']) {
    assert.equal(emails.has(email), true, email);
  }
  assert.equal(emails.has('me@gmail.com'), false);
  assert.equal(emails.has('carol@example.com'), false);
  assert.equal(emails.has('bob@example.com'), true);

  const manual = await call('POST', '/dsh-flash-mail/api/contacts/save', { email: 'dave@example.com', name: 'Dave' });
  assert.equal(manual.statusCode, 200);
  assert.equal(json(manual.body).contact.name, 'Dave');
  assert.equal(json(manual.body).contact.source, 'manual');

  const removed = await call('POST', '/dsh-flash-mail/api/contacts/remove', { id: json(manual.body).contact.id });
  assert.equal(removed.statusCode, 200);
  assert.equal(json(removed.body).removed, true);
});

test('turning automatic collection off stops adding new contacts', async () => {
  const update = await call('POST', '/dsh-flash-mail/api/settings', { autoCollectContacts: false });
  assert.equal(update.statusCode, 200);
  assert.equal(json(update.body).autoCollectContacts, false);

  listFrom = { name: 'Frank', email: 'frank@example.com' };
  await call('GET', '/dsh-flash-mail/api/messages?refresh=1');
  const contacts = json((await call('GET', '/dsh-flash-mail/api/contacts?q=frank')).body);
  assert.equal(contacts.contacts.length, 0);

  const bad = await call('POST', '/dsh-flash-mail/api/settings', { autoCollectContacts: 'no' });
  assert.equal(bad.statusCode, 400);
  assert.equal(json(bad.body).error.code, 'MAIL_INVALID');
});

test('settings route round-trips unreadPollMinutes, preserves autoCollectContacts and rejects invalid values', async () => {
  const initial = json((await call('GET', '/dsh-flash-mail/api/settings')).body);
  assert.equal(initial.ok, true);
  assert.equal(initial.unreadPollMinutes, 5);
  assert.equal(initial.autoCollectContacts, false);

  const pollOnly = await call('POST', '/dsh-flash-mail/api/settings', { unreadPollMinutes: 10 });
  assert.equal(pollOnly.statusCode, 200);
  assert.deepEqual(json(pollOnly.body), { ok: true, autoCollectContacts: false, unreadPollMinutes: 10 });

  const zero = await call('POST', '/dsh-flash-mail/api/settings', { unreadPollMinutes: 0 });
  assert.deepEqual(json(zero.body), { ok: true, autoCollectContacts: false, unreadPollMinutes: 0 });

  const toggled = await call('POST', '/dsh-flash-mail/api/settings', { autoCollectContacts: true });
  assert.deepEqual(json(toggled.body), { ok: true, autoCollectContacts: true, unreadPollMinutes: 0 });
  assert.deepEqual(json((await call('GET', '/dsh-flash-mail/api/settings')).body), {
    ok: true,
    autoCollectContacts: true,
    unreadPollMinutes: 0,
  });

  for (const value of ['10', 1.5, -1, 1441, null, true, [5], { value: 5 }]) {
    const response = await call('POST', '/dsh-flash-mail/api/settings', { unreadPollMinutes: value });
    assert.equal(response.statusCode, 400, JSON.stringify(value));
    assert.equal(json(response.body).error.code, 'MAIL_INVALID');
  }
  const stillZero = json((await call('GET', '/dsh-flash-mail/api/settings')).body);
  assert.deepEqual(stillZero, { ok: true, autoCollectContacts: true, unreadPollMinutes: 0 });

  const unknownOnly = await call('POST', '/dsh-flash-mail/api/settings', { unknown: 'ignored' });
  assert.equal(unknownOnly.statusCode, 200);
  assert.deepEqual(json(unknownOnly.body), { ok: true, autoCollectContacts: true, unreadPollMinutes: 0 });

  const wrongMethod = await call('PUT', '/dsh-flash-mail/api/settings', { unreadPollMinutes: 5 });
  assert.equal(wrongMethod.statusCode, 405);

  const combined = await call('POST', '/dsh-flash-mail/api/settings', { autoCollectContacts: true, unreadPollMinutes: 5 });
  assert.deepEqual(json(combined.body), { ok: true, autoCollectContacts: true, unreadPollMinutes: 5 });
});
