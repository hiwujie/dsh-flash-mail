// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApiHandler } from '../lib/api.js';
import { MailError } from '../lib/errors.js';
import { fakeRequest, fakeResponse, json, rawRequest } from './helpers.mjs';

const home = await mkdtemp(join(tmpdir(), 'dsh-flash-mail-api-drafts-'));
process.env.FLASH_MAIL_HOME = home;

const sends = [];
let failSend = false;
const fakeMail = {
  async sendMessage(account, payload) {
    sends.push({ account, payload });
    if (failSend) throw new MailError('SMTP_ERROR', 'smtp down', { status: 502 });
    const count = (value) => (Array.isArray(value) ? value.length : 0);
    return { accepted: count(payload.to) + count(payload.cc) + count(payload.bcc), messageId: '<api@example.com>' };
  },
  async listMessages() {
    return { items: [], total: 0, offset: 0, limit: 30, folder: 'inbox' };
  },
  clearMessageCache() {},
  async closeConnections() {},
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

async function upload(url, payload, headers) {
  const response = fakeResponse();
  await handler(rawRequest('POST', url, payload, headers), response);
  return response;
}

let accountId = '';
await call('POST', '/dsh-flash-mail/api/setup/save', {
  email: 'me@example.com',
  provider: 'gmail',
  password: 'app-password',
});
accountId = json((await call('GET', '/dsh-flash-mail/api/setup')).body).account.id;

function attachmentFile(draftId, attachmentId) {
  return join(home, 'data', 'draft-attachments', draftId, attachmentId);
}

test('draft CRUD routes round-trip full drafts and summaries', async () => {
  const initial = await call('GET', '/dsh-flash-mail/api/drafts');
  assert.equal(initial.statusCode, 200);
  assert.deepEqual(json(initial.body), { ok: true, drafts: [] });

  const createdResponse = await call('POST', '/dsh-flash-mail/api/drafts/save', {
    to: 'a@example.com, B@Example.com',
    cc: 'c@example.com',
    bcc: 'd@example.com',
    subject: 'First',
    text: 'Hello',
    html: '<p>Hello</p>',
    inReplyTo: '<m1@example.com>',
    references: ['<m0@example.com>'],
  });
  assert.equal(createdResponse.statusCode, 200);
  const created = json(createdResponse.body);
  assert.equal(created.ok, true);
  assert.equal(created.draft.accountId, accountId);
  assert.deepEqual(created.draft.to, ['a@example.com', 'B@Example.com']);
  assert.deepEqual(created.draft.cc, ['c@example.com']);
  assert.deepEqual(created.draft.bcc, ['d@example.com']);
  assert.equal(created.draft.inReplyTo, '<m1@example.com>');
  assert.deepEqual(created.draft.references, ['<m0@example.com>']);
  assert.deepEqual(created.draft.attachments, []);

  const fetched = json((await call('GET', `/dsh-flash-mail/api/draft?id=${created.draft.id}`)).body);
  assert.deepEqual(fetched, { ok: true, draft: created.draft });

  const updated = json(
    (
      await call('POST', '/dsh-flash-mail/api/drafts/save', {
        id: created.draft.id,
        subject: 'Updated',
        accountId: 'ignored@example.com',
      })
    ).body,
  );
  assert.equal(updated.ok, true);
  assert.equal(updated.draft.accountId, accountId);
  assert.equal(updated.draft.subject, 'Updated');
  assert.equal(updated.draft.text, 'Hello');
  assert.equal(updated.draft.inReplyTo, '<m1@example.com>');

  await new Promise((resolve) => setTimeout(resolve, 5));
  const second = json(
    (await call('POST', '/dsh-flash-mail/api/drafts/save', { accountId: 'me@example.com', subject: 'Second', html: '<p>Second <b>draft</b></p>' })).body,
  );
  assert.equal(second.draft.accountId, accountId);

  const list = json((await call('GET', '/dsh-flash-mail/api/drafts')).body);
  assert.equal(list.ok, true);
  assert.deepEqual(list.drafts.map((draft) => draft.id), [second.draft.id, created.draft.id]);
  assert.equal(list.drafts[0].preview, 'Second draft');
  assert.equal('text' in list.drafts[0], false);
  assert.equal('html' in list.drafts[0], false);

  const missingId = await call('GET', '/dsh-flash-mail/api/draft');
  assert.equal(missingId.statusCode, 400);
  assert.equal(json(missingId.body).error.code, 'MAIL_INVALID');
  const unknown = await call('GET', '/dsh-flash-mail/api/draft?id=nope');
  assert.equal(unknown.statusCode, 404);
  assert.equal(json(unknown.body).error.code, 'DRAFT_NOT_FOUND');
  const unknownSave = await call('POST', '/dsh-flash-mail/api/drafts/save', { id: 'nope', subject: 'x' });
  assert.equal(unknownSave.statusCode, 404);
  assert.equal(json(unknownSave.body).error.code, 'DRAFT_NOT_FOUND');

  const deleted = json((await call('POST', '/dsh-flash-mail/api/drafts/delete', { id: second.draft.id })).body);
  assert.deepEqual(deleted, { ok: true, removed: true });
  const deletedAgain = json((await call('POST', '/dsh-flash-mail/api/drafts/delete', { id: second.draft.id })).body);
  assert.deepEqual(deletedAgain, { ok: true, removed: false });
  assert.equal((await call('GET', `/dsh-flash-mail/api/draft?id=${second.draft.id}`)).statusCode, 404);

  const wrongMethod = await call('POST', '/dsh-flash-mail/api/drafts');
  assert.equal(wrongMethod.statusCode, 405);
  assert.equal(json(wrongMethod.body).error.code, 'METHOD_NOT_ALLOWED');
  const wrongMethod2 = await call('GET', '/dsh-flash-mail/api/drafts/save');
  assert.equal(wrongMethod2.statusCode, 405);
});

test('upload stores raw binary attachments, creates a draft when no id is given, and remove deletes the file', async () => {
  const createdResponse = await upload(
    `/dsh-flash-mail/api/drafts/upload?name=${encodeURIComponent('note.txt')}`,
    Buffer.from('hello'),
    { 'content-type': 'text/plain; charset=utf-8' },
  );
  assert.equal(createdResponse.statusCode, 200);
  const created = json(createdResponse.body);
  assert.equal(created.ok, true);
  assert.equal(created.draft.accountId, accountId);
  assert.equal(created.draft.attachments.length, 1);
  assert.equal(created.attachment.name, 'note.txt');
  assert.equal(created.attachment.contentType, 'text/plain');
  assert.equal(created.attachment.size, 5);
  assert.deepEqual(created.draft.attachments[0], created.attachment);
  assert.equal(await readFile(attachmentFile(created.draft.id, created.attachment.id), 'utf8'), 'hello');

  const draftId = created.draft.id;
  const secondResponse = await upload(
    `/dsh-flash-mail/api/drafts/upload?id=${draftId}&name=second.bin`,
    Buffer.from([1, 2, 3]),
    { 'content-type': 'application/octet-stream' },
  );
  assert.equal(secondResponse.statusCode, 200);
  const second = json(secondResponse.body);
  assert.equal(second.draft.attachments.length, 2);
  assert.equal(second.attachment.size, 3);
  assert.deepEqual(second.attachment.contentType, 'application/octet-stream');

  const fetched = json((await call('GET', `/dsh-flash-mail/api/draft?id=${draftId}`)).body);
  assert.equal(fetched.draft.attachments.length, 2);

  const sanitized = await upload(
    `/dsh-flash-mail/api/drafts/upload?id=${draftId}&name=${encodeURIComponent('../evil\r\nname.txt')}`,
    Buffer.from('x'),
    { 'content-type': 'text/plain; charset=utf-8' },
  );
  assert.equal(sanitized.statusCode, 200);
  const cleaned = json(sanitized.body).attachment.name;
  assert.equal(/[\\/\r\n]/.test(cleaned), false);
  assert.ok(cleaned.length <= 180);

  const removed = json(
    (await call('POST', '/dsh-flash-mail/api/drafts/attachment/remove', { id: draftId, attachmentId: created.attachment.id })).body,
  );
  assert.equal(removed.ok, true);
  assert.equal(removed.draft.attachments.length, 2);
  await assert.rejects(() => stat(attachmentFile(draftId, created.attachment.id)), (error) => error.code === 'ENOENT');

  const missingDraft = await upload(
    '/dsh-flash-mail/api/drafts/upload?id=nope&name=x.txt',
    Buffer.from('x'),
    { 'content-type': 'text/plain' },
  );
  assert.equal(missingDraft.statusCode, 404);
  assert.equal(json(missingDraft.body).error.code, 'DRAFT_NOT_FOUND');
  const missingRemove = await call('POST', '/dsh-flash-mail/api/drafts/attachment/remove', { id: 'nope', attachmentId: 'x' });
  assert.equal(missingRemove.statusCode, 404);
  assert.equal(json(missingRemove.body).error.code, 'DRAFT_NOT_FOUND');

  const oversized = await upload(
    `/dsh-flash-mail/api/drafts/upload?id=${draftId}&name=big.bin`,
    Buffer.alloc(25 * 1024 * 1024 + 1),
    { 'content-type': 'application/octet-stream' },
  );
  assert.equal(oversized.statusCode, 413);
  assert.equal(json(oversized.body).error.code, 'PAYLOAD_TOO_LARGE');
  const afterOversized = json((await call('GET', `/dsh-flash-mail/api/draft?id=${draftId}`)).body);
  assert.equal(afterOversized.draft.attachments.length, 2);

  assert.equal(json((await call('POST', '/dsh-flash-mail/api/drafts/delete', { id: draftId })).body).removed, true);
});

test('sending a draft passes to/cc/bcc, attachments and threading headers, then deletes it and collects contacts', async () => {
  const created = json(
    (
      await call('POST', '/dsh-flash-mail/api/drafts/save', {
        to: 'one@example.com',
        cc: 'two@example.com',
        bcc: 'three@example.com',
        subject: 'Report',
        text: 'Plain body',
        html: '<p>HTML body</p>',
        inReplyTo: '<origin@example.com>',
        references: ['<root@example.com>', '<origin@example.com>'],
      })
    ).body,
  ).draft;
  const uploaded = json(
    (
      await upload(`/dsh-flash-mail/api/drafts/upload?id=${created.id}&name=file.txt`, Buffer.from('file-data'), {
        'content-type': 'text/plain',
      })
    ).body,
  ).attachment;

  const sentResponse = await call('POST', '/dsh-flash-mail/api/drafts/send', { id: created.id });
  assert.equal(sentResponse.statusCode, 200);
  const sent = json(sentResponse.body);
  assert.equal(sent.ok, true);
  assert.equal(sent.draftId, created.id);
  assert.equal(sent.accepted, 3);
  assert.equal(sent.messageId, '<api@example.com>');

  const send = sends.findLast((entry) => entry.account.email === 'me@example.com');
  assert.deepEqual(send.payload, {
    to: ['one@example.com'],
    cc: ['two@example.com'],
    bcc: ['three@example.com'],
    subject: 'Report',
    text: 'Plain body',
    html: '<p>HTML body</p>',
    attachments: [{ filename: 'file.txt', content: Buffer.from('file-data'), contentType: 'text/plain' }],
    inReplyTo: '<origin@example.com>',
    references: ['<root@example.com>', '<origin@example.com>'],
  });

  assert.equal((await call('GET', `/dsh-flash-mail/api/draft?id=${created.id}`)).statusCode, 404);
  await assert.rejects(() => stat(attachmentFile(created.id, uploaded.id)), (error) => error.code === 'ENOENT');

  const contacts = json((await call('GET', '/dsh-flash-mail/api/contacts?q=example.com')).body);
  const emails = new Set(contacts.contacts.map((contact) => contact.email));
  for (const email of ['one@example.com', 'two@example.com', 'three@example.com']) {
    assert.equal(emails.has(email), true, email);
  }
  assert.equal(emails.has('me@example.com'), false, 'own account address is excluded from auto contacts');

  const noRecipients = json((await call('POST', '/dsh-flash-mail/api/drafts/save', { subject: 'Empty' })).body).draft;
  const rejected = await call('POST', '/dsh-flash-mail/api/drafts/send', { id: noRecipients.id });
  assert.equal(rejected.statusCode, 400);
  assert.equal(json(rejected.body).error.code, 'MAIL_INVALID');
  assert.equal((await call('GET', `/dsh-flash-mail/api/draft?id=${noRecipients.id}`)).statusCode, 200);

  const retry = json((await call('POST', '/dsh-flash-mail/api/drafts/save', { to: 'retry@example.com', subject: 'Retry', text: 'Again' })).body).draft;
  failSend = true;
  const failed = await call('POST', '/dsh-flash-mail/api/drafts/send', { id: retry.id });
  assert.equal(failed.statusCode, 502);
  assert.equal(json(failed.body).error.code, 'SMTP_ERROR');
  assert.equal((await call('GET', `/dsh-flash-mail/api/draft?id=${retry.id}`)).statusCode, 200);
  failSend = false;
  const retried = await call('POST', '/dsh-flash-mail/api/drafts/send', { id: retry.id });
  assert.equal(retried.statusCode, 200);
  assert.equal((await call('GET', `/dsh-flash-mail/api/draft?id=${retry.id}`)).statusCode, 404);

  const unknown = await call('POST', '/dsh-flash-mail/api/drafts/send', { id: 'nope' });
  assert.equal(unknown.statusCode, 404);
  assert.equal(json(unknown.body).error.code, 'DRAFT_NOT_FOUND');

  const plain = await call('POST', '/dsh-flash-mail/api/send', {
    to: 'someone@example.com',
    cc: 'copy@example.com',
    bcc: 'hidden@example.com',
    subject: 'Test',
    text: 'Hello',
  });
  assert.equal(plain.statusCode, 200);
  const plainSend = sends.findLast((entry) => entry.account.email === 'me@example.com');
  assert.deepEqual(plainSend.payload.to, ['someone@example.com']);
  assert.deepEqual(plainSend.payload.cc, ['copy@example.com']);
  assert.deepEqual(plainSend.payload.bcc, ['hidden@example.com']);
  assert.deepEqual(plainSend.payload.attachments, []);

  const bccOnly = await call('POST', '/dsh-flash-mail/api/send', { bcc: 'hidden@example.com', subject: 'x', text: 'x' });
  assert.equal(bccOnly.statusCode, 400);
  assert.equal(json(bccOnly.body).error.code, 'MAIL_INVALID');

  await call('POST', '/dsh-flash-mail/api/drafts/delete', { id: noRecipients.id });
});
