// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApiHandler } from '../lib/api.js';
import { insertScheduledEntry, listScheduledEntries, removeScheduledEntry } from '../lib/scheduled.js';
import { fakeRequest, fakeResponse, json, rawRequest } from './helpers.mjs';

const home = await mkdtemp(join(tmpdir(), 'dsh-flash-mail-api-scheduled-'));
process.env.FLASH_MAIL_HOME = home;

const fakeMail = {
  async sendMessage() {
    return { accepted: 1, messageId: '<api-scheduled@example.com>' };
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

function future(ms) {
  return new Date(Date.now() + ms).toISOString();
}

async function resetScheduled() {
  for (const entry of await listScheduledEntries()) await removeScheduledEntry(entry.id);
}

await call('POST', '/dsh-flash-mail/api/setup/save', {
  email: 'me@example.com',
  provider: 'gmail',
  password: 'app-password',
});
const accountId = json((await call('GET', '/dsh-flash-mail/api/setup')).body).account.id;

test('scheduled routes schedule a draft, list entries, reschedule and cancel back to a new draft', async () => {
  await resetScheduled();
  const created = json(
    (
      await call('POST', '/dsh-flash-mail/api/drafts/save', {
        to: 'one@example.com',
        cc: 'two@example.com',
        bcc: 'three@example.com',
        subject: 'Later',
        text: 'Plain body',
        html: '<p>HTML body</p>',
        inReplyTo: '<origin@example.com>',
        references: ['<root@example.com>'],
      })
    ).body,
  ).draft;
  const uploaded = json(
    (
      await upload(`/dsh-flash-mail/api/drafts/upload?id=${created.id}&name=file.txt`, Buffer.from('scheduled-bytes'), {
        'content-type': 'text/plain',
      })
    ).body,
  ).attachment;

  const sendAt = future(5 * 60 * 1000);
  const scheduledResponse = await call('POST', '/dsh-flash-mail/api/scheduled/schedule', { draftId: created.id, sendAt });
  assert.equal(scheduledResponse.statusCode, 200);
  const scheduled = json(scheduledResponse.body);
  assert.equal(scheduled.ok, true);
  const entry = scheduled.entry;
  assert.ok(entry.id);
  assert.equal(entry.accountId, accountId);
  assert.deepEqual(entry.to, ['one@example.com']);
  assert.deepEqual(entry.cc, ['two@example.com']);
  assert.deepEqual(entry.bcc, ['three@example.com']);
  assert.equal(entry.subject, 'Later');
  assert.equal(entry.text, 'Plain body');
  assert.equal(entry.html, '<p>HTML body</p>');
  assert.equal(entry.inReplyTo, '<origin@example.com>');
  assert.deepEqual(entry.references, ['<root@example.com>']);
  assert.deepEqual(entry.attachments, [
    { id: uploaded.id, name: 'file.txt', contentType: 'text/plain', size: 'scheduled-bytes'.length },
  ]);
  assert.equal(entry.sendAt, sendAt);
  assert.equal(entry.status, 'scheduled');
  assert.equal(entry.error, '');
  assert.ok(entry.createdAt && entry.updatedAt);

  assert.equal((await call('GET', `/dsh-flash-mail/api/draft?id=${created.id}`)).statusCode, 404);
  const listed = json((await call('GET', '/dsh-flash-mail/api/scheduled')).body);
  assert.equal(listed.ok, true);
  assert.deepEqual(listed.entries.map((item) => item.id), [entry.id]);

  const nextSendAt = future(10 * 60 * 1000);
  const rescheduled = json(
    (await call('POST', '/dsh-flash-mail/api/scheduled/reschedule', { id: entry.id, sendAt: nextSendAt })).body,
  );
  assert.equal(rescheduled.ok, true);
  assert.equal(rescheduled.entry.sendAt, nextSendAt);
  assert.equal(rescheduled.entry.status, 'scheduled');
  assert.equal(rescheduled.entry.error, '');

  const cancelled = json((await call('POST', '/dsh-flash-mail/api/scheduled/cancel', { id: entry.id })).body);
  assert.equal(cancelled.ok, true);
  const restored = cancelled.draft;
  assert.notEqual(restored.id, created.id);
  assert.equal(restored.accountId, accountId);
  assert.deepEqual(restored.to, ['one@example.com']);
  assert.deepEqual(restored.cc, ['two@example.com']);
  assert.deepEqual(restored.bcc, ['three@example.com']);
  assert.equal(restored.subject, 'Later');
  assert.equal(restored.text, 'Plain body');
  assert.equal(restored.html, '<p>HTML body</p>');
  assert.equal(restored.inReplyTo, '<origin@example.com>');
  assert.deepEqual(restored.references, ['<root@example.com>']);
  assert.equal(restored.attachments.length, 1);
  assert.equal(restored.attachments[0].name, 'file.txt');
  assert.equal(
    await readFile(join(home, 'data', 'draft-attachments', restored.id, restored.attachments[0].id), 'utf8'),
    'scheduled-bytes',
  );
  assert.deepEqual(json((await call('GET', '/dsh-flash-mail/api/scheduled')).body).entries, []);
  assert.equal((await call('GET', `/dsh-flash-mail/api/draft?id=${restored.id}`)).statusCode, 200);
  await call('POST', '/dsh-flash-mail/api/drafts/delete', { id: restored.id });
});

test('scheduled routes validate times, recipients, ids, status conflicts and HTTP methods', async () => {
  await resetScheduled();
  const created = json((await call('POST', '/dsh-flash-mail/api/drafts/save', { to: 'valid@example.com', subject: 'Check', text: 'x' })).body).draft;

  for (const sendAt of ['2030-01-01T10:00:00', '2030-01-01', future(1000), future(366 * 24 * 3600 * 1000)]) {
    const response = await call('POST', '/dsh-flash-mail/api/scheduled/schedule', { draftId: created.id, sendAt });
    assert.equal(response.statusCode, 400, sendAt);
    assert.equal(json(response.body).error.code, 'MAIL_INVALID');
  }
  assert.equal((await call('GET', `/dsh-flash-mail/api/draft?id=${created.id}`)).statusCode, 200);

  const missingDraft = await call('POST', '/dsh-flash-mail/api/scheduled/schedule', {
    draftId: 'nope',
    sendAt: future(5 * 60 * 1000),
  });
  assert.equal(missingDraft.statusCode, 404);
  assert.equal(json(missingDraft.body).error.code, 'DRAFT_NOT_FOUND');

  const empty = json((await call('POST', '/dsh-flash-mail/api/drafts/save', { subject: 'Empty' })).body).draft;
  const noRecipients = await call('POST', '/dsh-flash-mail/api/scheduled/schedule', {
    draftId: empty.id,
    sendAt: future(5 * 60 * 1000),
  });
  assert.equal(noRecipients.statusCode, 400);
  assert.equal(json(noRecipients.body).error.code, 'MAIL_INVALID');
  await call('POST', '/dsh-flash-mail/api/drafts/delete', { id: empty.id });

  const unknownCancel = await call('POST', '/dsh-flash-mail/api/scheduled/cancel', { id: 'nope' });
  assert.equal(unknownCancel.statusCode, 404);
  assert.equal(json(unknownCancel.body).error.code, 'SCHEDULE_NOT_FOUND');
  const missingCancelId = await call('POST', '/dsh-flash-mail/api/scheduled/cancel', {});
  assert.equal(missingCancelId.statusCode, 400);
  assert.equal(json(missingCancelId.body).error.code, 'MAIL_INVALID');
  const unknownReschedule = await call('POST', '/dsh-flash-mail/api/scheduled/reschedule', {
    id: 'nope',
    sendAt: future(5 * 60 * 1000),
  });
  assert.equal(unknownReschedule.statusCode, 404);
  assert.equal(json(unknownReschedule.body).error.code, 'SCHEDULE_NOT_FOUND');

  const firstSendAt = future(5 * 60 * 1000);
  const secondSendAt = future(10 * 60 * 1000);
  const firstEntry = json(
    (await call('POST', '/dsh-flash-mail/api/scheduled/schedule', { draftId: created.id, sendAt: firstSendAt })).body,
  ).entry;
  const badReschedule = await call('POST', '/dsh-flash-mail/api/scheduled/reschedule', {
    id: firstEntry.id,
    sendAt: '2030-01-01T10:00:00',
  });
  assert.equal(badReschedule.statusCode, 400);
  assert.equal(json(badReschedule.body).error.code, 'MAIL_INVALID');
  assert.equal(json((await call('GET', '/dsh-flash-mail/api/scheduled')).body).entries[0].sendAt, firstSendAt);

  const secondDraft = json(
    (await call('POST', '/dsh-flash-mail/api/drafts/save', { to: 'second@example.com', subject: 'Second', text: 'y' })).body,
  ).draft;
  const secondEntry = json(
    (await call('POST', '/dsh-flash-mail/api/scheduled/schedule', { draftId: secondDraft.id, sendAt: secondSendAt })).body,
  ).entry;

  const sendingSendAt = future(60 * 60 * 1000);
  const stamp = new Date().toISOString();
  await insertScheduledEntry({
    id: 'sending-entry',
    accountId,
    to: ['sending@example.com'],
    cc: [],
    bcc: [],
    subject: 'Sending',
    text: '',
    html: '',
    attachments: [],
    inReplyTo: '',
    references: [],
    sendAt: sendingSendAt,
    status: 'sending',
    error: '',
    createdAt: stamp,
    updatedAt: stamp,
  });
  const cancelSending = await call('POST', '/dsh-flash-mail/api/scheduled/cancel', { id: 'sending-entry' });
  assert.equal(cancelSending.statusCode, 409);
  assert.equal(json(cancelSending.body).error.code, 'MAIL_INVALID');
  const rescheduleSending = await call('POST', '/dsh-flash-mail/api/scheduled/reschedule', {
    id: 'sending-entry',
    sendAt: future(2 * 60 * 60 * 1000),
  });
  assert.equal(rescheduleSending.statusCode, 409);

  const entries = json((await call('GET', '/dsh-flash-mail/api/scheduled')).body).entries;
  assert.deepEqual(entries.map((item) => item.id), [firstEntry.id, secondEntry.id, 'sending-entry']);
  const times = entries.map((item) => Date.parse(item.sendAt));
  assert.deepEqual(times, [...times].sort((left, right) => left - right));

  const wrongMethod = await call('POST', '/dsh-flash-mail/api/scheduled');
  assert.equal(wrongMethod.statusCode, 405);
  assert.equal(json(wrongMethod.body).error.code, 'METHOD_NOT_ALLOWED');
  const wrongMethod2 = await call('GET', '/dsh-flash-mail/api/scheduled/schedule');
  assert.equal(wrongMethod2.statusCode, 405);
});
