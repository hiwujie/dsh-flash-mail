// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin
// POP3 read-only adapter and password-account configuration coverage.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as config from '../lib/config.js';
import * as pop3 from '../lib/pop3.js';

const home = await mkdtemp(join(tmpdir(), 'dsh-flash-mail-pop3-'));
process.env.FLASH_MAIL_HOME = home;
after(async () => {
  pop3.setPop3ClientFactory(null);
  delete process.env.FLASH_MAIL_HOME;
  await rm(home, { recursive: true, force: true });
});

function rawMail({ subject, from = 'Alice <alice@example.com>', body, attachment = false }) {
  if (!attachment) {
    return [
      `From: ${from}`,
      'To: me@example.com',
      `Subject: ${subject}`,
      'Date: Tue, 22 Dec 2026 10:00:00 +0000',
      `Message-ID: <${subject.replace(/\s/g, '-')}@example.com>`,
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=utf-8',
      '',
      body,
      '',
    ].join('\r\n');
  }
  const boundary = 'b1';
  return [
    `From: ${from}`,
    'To: me@example.com',
    `Subject: ${subject}`,
    'Date: Tue, 22 Dec 2026 11:00:00 +0000',
    'MIME-Version: 1.0',
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset=utf-8',
    '',
    body,
    `--${boundary}`,
    'Content-Type: text/plain; name="note.txt"',
    'Content-Disposition: attachment; filename="note.txt"',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from('attachment-body').toString('base64'),
    `--${boundary}--`,
    '',
  ].join('\r\n');
}

test('POP3 adapter exposes only INBOX, stable UIDL ids, read-only message/attachment access and rejects server-side mutations', async () => {
  const raws = new Map([
    [1, rawMail({ subject: 'First POP3', body: 'First body' })],
    [2, rawMail({ subject: 'Second POP3', body: 'Second body with file', attachment: true })],
  ]);
  let factoryAccount = null;
  const retrieved = [];
  pop3.setPop3ClientFactory((account) => {
    factoryAccount = account;
    return {
      async UIDL() { return [[1, 'uidl-first'], [2, 'uidl-second']]; },
      async TOP(number) { return raws.get(Number(number)); },
      async RETR(number) { retrieved.push(Number(number)); return raws.get(Number(number)); },
      async QUIT() { return 'bye'; },
    };
  });
  const account = { id: 'a1', email: 'pop@example.com', password: 'x', pop3Host: 'pop.example.com', pop3Port: 995, pop3Secure: true };
  const state = await pop3.status(account);
  assert.equal(state.totalCount, 2);
  assert.equal(state.readOnly, true);
  assert.equal(factoryAccount.email, 'pop@example.com');
  const folders = await pop3.listFolders(account);
  assert.deepEqual(folders.folders.map((folder) => folder.path), ['inbox']);
  const listed = await pop3.listMessages(account, { folder: 'inbox', limit: 30 });
  assert.equal(listed.total, 2);
  assert.equal(listed.items.length, 2);
  assert.equal(listed.items[0].subject, 'Second POP3');
  assert.equal(listed.items[0].isRead, true);
  assert.equal(listed.items[0].isStarred, false);
  assert.equal(listed.items[0].hasAttachments, true);
  assert.equal(listed.items[1].subject, 'First POP3');
  assert.match(listed.items[0].id, /^pop3:/);
  const found = await pop3.listMessages(account, { query: 'First' });
  assert.equal(found.total, 1);
  assert.equal(found.items[0].subject, 'First POP3');
  const message = await pop3.getMessage(account, listed.items[0].id);
  assert.equal(message.subject, 'Second POP3');
  assert.equal(message.bodyType, 'TEXT');
  assert.match(message.body, /Second body/);
  assert.equal(message.attachments.length, 1);
  assert.equal(message.attachments[0].name, 'note.txt');
  const attachment = await pop3.getAttachment(account, listed.items[0].id, '0');
  assert.equal(attachment.name, 'note.txt');
  assert.equal(attachment.content.toString('utf8'), 'attachment-body');
  retrieved.length = 0;
  const batch = await pop3.getAttachments(account, listed.items[0].id);
  assert.equal(retrieved.length, 1, 'an archive reads and parses the message once');
  assert.equal(batch.subject, 'Second POP3');
  assert.equal(batch.attachments.length, 1);
  assert.equal(batch.attachments[0].name, 'note.txt');
  assert.equal(batch.attachments[0].content.toString('utf8'), 'attachment-body');
  assert.equal(batch.attachments[0].contentType, 'text/plain');
  const foreign = listed.items[0].id;
  await assert.rejects(() => pop3.getMessage({ ...account, id: 'other' }, foreign), (error) => error.code === 'MESSAGE_NOT_FOUND');
  for (const operation of [
    () => pop3.markRead(account, listed.items[0].id),
    () => pop3.setStarred(account, listed.items[0].id, true),
    () => pop3.deleteMessage(account, listed.items[0].id),
    () => pop3.moveMessage(account, listed.items[0].id, { to: 'inbox' }),
    () => pop3.emptyTrash(account),
    () => pop3.createFolder(account, { name: 'x' }),
  ]) {
    await assert.rejects(operation, (error) => error.code === 'MAIL_UNSUPPORTED');
  }
  await assert.rejects(() => pop3.listMessages(account, { folder: 'sentitems' }), (error) => error.code === 'FOLDER_NOT_FOUND');
  await assert.rejects(() => pop3.listMessages(account, { filter: 'unread' }), (error) => error.code === 'MAIL_UNSUPPORTED');
  await assert.rejects(() => pop3.listMessages(account, { filter: 'starred' }), (error) => error.code === 'MAIL_UNSUPPORTED');
});

test('POP3 rejects duplicate UIDL and missing UIDL instead of guessing message identity', async () => {
  pop3.setPop3ClientFactory(() => ({
    async UIDL() { return [[1, 'same'], [2, 'same']]; },
    async QUIT() {},
  }));
  const account = { id: 'a2', email: 'pop@example.com', password: 'x', pop3Host: 'pop.example.com', pop3Port: 995, pop3Secure: true };
  await assert.rejects(() => pop3.status(account), (error) => error.code === 'POP3_ERROR' && /重复 UIDL/.test(error.message));
  pop3.setPop3ClientFactory(() => ({
    async UIDL() { throw new Error('UIDL not supported'); },
    async QUIT() {},
  }));
  await assert.rejects(() => pop3.status(account), (error) => error.code === 'MAIL_UNSUPPORTED' && /UIDL/.test(error.message));
});

test('account config accepts POP3 password accounts and rejects a missing password', async () => {
  const savedPop3 = await config.saveAccount({
    provider: '163', email: 'pop163@example.com', password: 'auth-code', receiveProtocol: 'pop3',
  }, { activate: false });
  const pop = savedPop3.accounts.find((entry) => entry.email === 'pop163@example.com');
  assert.equal(pop.configured, true);
  assert.equal(pop.receiveProtocol, 'pop3');
  assert.equal(pop.pop3Host, 'pop.163.com');
  assert.equal(pop.pop3Port, 995);
  const pubPop = config.publicAccount(pop);
  assert.equal(pubPop.receiveProtocol, 'pop3');
  assert.equal(pubPop.hasPassword, true);
  await assert.rejects(
    () => config.saveAccount({ provider: 'gmail', email: 'bad@example.com' }, { activate: false }),
    (error) => error.code === 'INVALID_CONFIG' && /密码/.test(error.message),
  );
});
