// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as config from '../lib/config.js';
import { MailError } from '../lib/errors.js';
import { insertScheduledEntry, listScheduledEntries, removeScheduledEntry } from '../lib/scheduled.js';
import { createMailService } from '../lib/service.js';

const home = await mkdtemp(join(tmpdir(), 'dsh-flash-mail-scheduled-'));
process.env.FLASH_MAIL_HOME = home;

after(async () => {
  delete process.env.FLASH_MAIL_HOME;
  await rm(home, { recursive: true, force: true });
});

await config.saveAccount({ email: 'me@example.com', provider: 'gmail', password: 'app-password' });
await config.saveAccount({ email: 'other@example.com', provider: 'qq', password: 'qq-auth-code' });
await config.selectAccount('me@example.com');
const accountInfo = await config.loadConfig();
const meId = accountInfo.accounts.find((account) => account.email === 'me@example.com').id;
const otherId = accountInfo.accounts.find((account) => account.email === 'other@example.com').id;

const sends = [];
const failRecipients = new Set();
let sendGate = null;
let listCalls = 0;
const fakeMail = {
  async sendMessage(account, payload) {
    sends.push({ account: { id: account.id, email: account.email }, payload });
    if (sendGate) await sendGate;
    if (payload.to.some((address) => failRecipients.has(address)) || payload.bcc.some((address) => failRecipients.has(address))) {
      throw new MailError('SMTP_ERROR', 'smtp down', { status: 502 });
    }
    const count = (value) => (Array.isArray(value) ? value.length : 0);
    return { accepted: count(payload.to) + count(payload.cc) + count(payload.bcc), messageId: '<scheduled@example.com>' };
  },
  async listMessages() {
    listCalls += 1;
    return { items: [], total: 0, offset: 0, limit: 30, folder: 'inbox' };
  },
  clearMessageCache() {},
  async closeConnections() {},
};

async function resetScheduled() {
  for (const entry of await listScheduledEntries()) await removeScheduledEntry(entry.id);
}

async function waitFor(predicate, label = 'condition') {
  for (let index = 0; index < 300; index += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  throw new Error(`timed out waiting for ${label}`);
}

function scheduledFile(entryId, attachmentId) {
  return join(home, 'data', 'scheduled-attachments', entryId, attachmentId);
}

function draftFile(draftId, attachmentId) {
  return join(home, 'data', 'draft-attachments', draftId, attachmentId);
}

async function seed({ id, status, sendAt, ...rest }) {
  const stamp = new Date(Date.parse(sendAt) - 3600_000).toISOString();
  return insertScheduledEntry({
    id,
    accountId: meId,
    to: [`${id}@example.com`],
    cc: [],
    bcc: [],
    subject: id,
    text: '',
    html: '',
    attachments: [],
    inReplyTo: '',
    references: [],
    sendAt,
    status,
    error: '',
    createdAt: stamp,
    updatedAt: stamp,
    ...rest,
  });
}

test('scheduleDraft snapshots fields + attachments, removes the draft and lists entries by send time', async () => {
  await resetScheduled();
  const service = createMailService({ mail: fakeMail });
  const base = Date.parse('2026-12-22T00:00:00Z');
  const draft = await service.saveDraft({
    to: 'one@example.com',
    cc: 'two@example.com',
    bcc: 'three@example.com',
    subject: 'Later',
    text: 'Plain body',
    html: '<p>HTML body</p>',
    inReplyTo: '<origin@example.com>',
    references: ['<root@example.com>'],
  });
  const added = await service.addDraftAttachment({
    id: draft.id,
    name: 'file.txt',
    contentType: 'text/plain',
    content: Buffer.from('snapshot-bytes'),
  });
  const entry = await service.scheduleDraft({ draftId: draft.id, sendAt: '2026-12-22T08:05:00+08:00', now: base });
  assert.ok(entry.id && entry.id !== draft.id);
  assert.deepEqual(entry, {
    id: entry.id,
    accountId: meId,
    to: ['one@example.com'],
    cc: ['two@example.com'],
    bcc: ['three@example.com'],
    subject: 'Later',
    text: 'Plain body',
    html: '<p>HTML body</p>',
    attachments: [{ id: added.attachment.id, name: 'file.txt', contentType: 'text/plain', size: 14 }],
    inReplyTo: '<origin@example.com>',
    references: ['<root@example.com>'],
    sendAt: '2026-12-22T00:05:00.000Z',
    status: 'scheduled',
    error: '',
    createdAt: '2026-12-22T00:00:00.000Z',
    updatedAt: '2026-12-22T00:00:00.000Z',
  });

  await assert.rejects(() => service.getDraft(draft.id), (error) => error.code === 'DRAFT_NOT_FOUND');
  await assert.rejects(() => readdir(join(home, 'data', 'draft-attachments', draft.id)), (error) => error.code === 'ENOENT');
  const snapshot = scheduledFile(entry.id, added.attachment.id);
  assert.equal(await readFile(snapshot, 'utf8'), 'snapshot-bytes');
  if (process.platform !== 'win32') {
    assert.equal((await stat(snapshot)).mode & 0o777, 0o600);
    assert.equal((await stat(join(home, 'data', 'scheduled-attachments', entry.id))).mode & 0o777, 0o700);
  }

  const secondDraft = await service.saveDraft({ to: 'later@example.com', subject: 'Second', text: 'x' });
  const second = await service.scheduleDraft({ draftId: secondDraft.id, sendAt: '2026-12-22T00:10:00Z', now: base });
  assert.deepEqual((await service.listScheduled()).map((item) => item.id), [entry.id, second.id]);
  assert.deepEqual(await service.listScheduled(), [entry, second]);
  for (const item of await service.listScheduled()) await service.cancelScheduled({ id: item.id }).then((saved) => service.deleteDraft(saved.id));
  assert.deepEqual(await service.listScheduled(), []);
});

test('scheduleDraft validates sendAt (timezone, 30s lead, 1y horizon, real dates), recipients and the draft id', async () => {
  await resetScheduled();
  const service = createMailService({ mail: fakeMail });
  const base = Date.parse('2026-12-22T00:00:00Z');
  const draft = await service.saveDraft({ to: 'valid@example.com', subject: 'Check', text: 'x' });

  const invalid = [
    '2026-12-22T08:05:00',
    '2026-12-22',
    '2026-12-22T08:05:00+0800',
    '2026-12-22T08:05:00 +08:00',
    '2026-02-30T00:05:00Z',
    new Date(base + 29_000).toISOString(),
    new Date(base + 365 * 24 * 3600 * 1000 + 1000).toISOString(),
  ];
  for (const sendAt of invalid) {
    await assert.rejects(
      () => service.scheduleDraft({ draftId: draft.id, sendAt, now: base }),
      (error) => error.code === 'MAIL_INVALID' && error.status === 400,
      sendAt,
    );
  }
  assert.equal((await service.getDraft(draft.id)).id, draft.id, 'a rejected schedule keeps the draft');

  const empty = await service.saveDraft({ subject: 'No recipients' });
  await assert.rejects(
    () => service.scheduleDraft({ draftId: empty.id, sendAt: '2026-12-22T00:05:00Z', now: base }),
    (error) => error.code === 'MAIL_INVALID' && error.status === 400,
  );
  await assert.rejects(
    () => service.scheduleDraft({ draftId: 'missing', sendAt: '2026-12-22T00:05:00Z', now: base }),
    (error) => error.code === 'DRAFT_NOT_FOUND' && error.status === 404,
  );
  await assert.rejects(
    () => service.scheduleDraft({ sendAt: '2026-12-22T00:05:00Z', now: base }),
    (error) => error.code === 'MAIL_INVALID' && error.status === 400,
  );

  const atLeadEdge = await service.scheduleDraft({ draftId: draft.id, sendAt: new Date(base + 30_000).toISOString(), now: base });
  assert.equal(atLeadEdge.sendAt, new Date(base + 30_000).toISOString());
  const yearDraft = await service.saveDraft({ to: 'year@example.com', subject: 'Year', text: 'x' });
  const atYearEdge = await service.scheduleDraft({
    draftId: yearDraft.id,
    sendAt: new Date(base + 365 * 24 * 3600 * 1000).toISOString(),
    now: base,
  });
  assert.equal(atYearEdge.sendAt, new Date(base + 365 * 24 * 3600 * 1000).toISOString());
  await service.deleteDraft(empty.id);
  for (const entry of await service.listScheduled()) await service.cancelScheduled({ id: entry.id }).then((saved) => service.deleteDraft(saved.id));
});

test('cancelScheduled copies the snapshot into a new draft with attachments and removes the entry', async () => {
  await resetScheduled();
  const service = createMailService({ mail: fakeMail });
  const base = Date.parse('2026-12-22T00:00:00Z');
  const draft = await service.saveDraft({
    accountId: otherId,
    to: ['a@example.com'],
    cc: 'b@example.com',
    bcc: 'c@example.com',
    subject: 'Back',
    text: 'Text body',
    html: '<p>Html body</p>',
    inReplyTo: '<i@example.com>',
    references: ['<r@example.com>'],
  });
  await service.addDraftAttachment({ id: draft.id, name: 'back.txt', contentType: 'text/plain', content: Buffer.from('back-bytes') });
  const entry = await service.scheduleDraft({ draftId: draft.id, sendAt: '2026-12-22T00:05:00Z', now: base });
  assert.equal(entry.accountId, otherId);

  const restored = await service.cancelScheduled({ id: entry.id });
  assert.notEqual(restored.id, draft.id);
  assert.equal(restored.id, (await service.getDraft(restored.id)).id);
  assert.equal(restored.accountId, otherId);
  assert.deepEqual(restored.to, ['a@example.com']);
  assert.deepEqual(restored.cc, ['b@example.com']);
  assert.deepEqual(restored.bcc, ['c@example.com']);
  assert.equal(restored.subject, 'Back');
  assert.equal(restored.text, 'Text body');
  assert.equal(restored.html, '<p>Html body</p>');
  assert.equal(restored.inReplyTo, '<i@example.com>');
  assert.deepEqual(restored.references, ['<r@example.com>']);
  assert.equal(restored.attachments.length, 1);
  assert.equal(restored.attachments[0].name, 'back.txt');
  assert.equal(restored.attachments[0].contentType, 'text/plain');
  assert.equal(restored.attachments[0].size, 'back-bytes'.length);
  assert.equal(await readFile(draftFile(restored.id, restored.attachments[0].id), 'utf8'), 'back-bytes');

  assert.deepEqual(await service.listScheduled(), []);
  await assert.rejects(() => readdir(join(home, 'data', 'scheduled-attachments', entry.id)), (error) => error.code === 'ENOENT');
  await assert.rejects(
    () => service.cancelScheduled({ id: entry.id }),
    (error) => error.code === 'SCHEDULE_NOT_FOUND' && error.status === 404,
  );
  await assert.rejects(() => service.cancelScheduled({}), (error) => error.code === 'MAIL_INVALID' && error.status === 400);
  await service.deleteDraft(restored.id);
});

test('rescheduleScheduled validates sendAt and only allows scheduled or needs_confirm entries', async () => {
  await resetScheduled();
  const service = createMailService({ mail: fakeMail });
  const base = Date.parse('2026-12-22T00:00:00Z');
  const draft = await service.saveDraft({ to: 'plan@example.com', subject: 'Plan', text: 'x' });
  const entry = await service.scheduleDraft({ draftId: draft.id, sendAt: '2026-12-22T00:05:00Z', now: base });
  const moved = await service.rescheduleScheduled({ id: entry.id, sendAt: '2026-12-22T09:00:00+08:00', now: base });
  assert.equal(moved.sendAt, '2026-12-22T01:00:00.000Z');
  assert.equal(moved.status, 'scheduled');
  assert.equal(moved.error, '');
  assert.equal(moved.updatedAt, new Date(base).toISOString());

  const afterSendAt = Date.parse('2026-12-22T01:05:00Z');
  assert.equal(await service.recoverScheduled({ now: afterSendAt }), 1);
  assert.equal((await service.listScheduled())[0].status, 'needs_confirm');
  const confirmed = await service.rescheduleScheduled({
    id: entry.id,
    sendAt: '2026-12-22T02:00:00Z',
    now: afterSendAt,
  });
  assert.equal(confirmed.status, 'scheduled');
  assert.equal(confirmed.error, '');
  assert.equal(confirmed.sendAt, '2026-12-22T02:00:00.000Z');

  await assert.rejects(
    () => service.rescheduleScheduled({ id: entry.id, sendAt: '2026-12-22T01:05:20Z', now: afterSendAt }),
    (error) => error.code === 'MAIL_INVALID' && error.status === 400,
  );
  await assert.rejects(
    () => service.rescheduleScheduled({ id: 'missing', sendAt: '2026-12-22T03:00:00Z', now: afterSendAt }),
    (error) => error.code === 'SCHEDULE_NOT_FOUND' && error.status === 404,
  );
  await assert.rejects(
    () => service.rescheduleScheduled({ id: entry.id, sendAt: '2026-12-22T02:00:00', now: afterSendAt }),
    (error) => error.code === 'MAIL_INVALID' && error.status === 400,
  );

  const failDraft = await service.saveDraft({ to: 'fail@example.com', subject: 'Fail', text: 'x' });
  const failEntry = await service.scheduleDraft({ draftId: failDraft.id, sendAt: '2026-12-22T02:01:00Z', now: afterSendAt });
  failRecipients.add('fail@example.com');
  assert.equal(await service.processScheduledDue({ now: Date.parse('2026-12-22T02:01:00Z') }), 2);
  failRecipients.delete('fail@example.com');
  const failed = (await service.listScheduled()).find((item) => item.id === failEntry.id);
  assert.equal(failed.status, 'failed');
  await assert.rejects(
    () => service.rescheduleScheduled({ id: failEntry.id, sendAt: '2026-12-22T03:00:00Z', now: afterSendAt }),
    (error) => error.status === 409 && error.code === 'MAIL_INVALID',
  );
  const restoredFail = await service.cancelScheduled({ id: failEntry.id });
  await service.deleteDraft(restoredFail.id);
  assert.equal((await service.listScheduled()).length, 0, 'the rescheduled entry was sent and removed');
  assert.deepEqual(await service.listScheduled(), []);
});

test('recoverScheduled parks overdue scheduled entries and interrupted sending entries without sending', async () => {
  await resetScheduled();
  const service = createMailService({ mail: fakeMail });
  const now = Date.parse('2026-12-22T00:00:00Z');
  await seed({ id: 'overdue', status: 'scheduled', sendAt: '2026-12-22T00:00:00Z' });
  await seed({ id: 'future', status: 'scheduled', sendAt: '2026-12-22T00:10:00Z' });
  await seed({ id: 'interrupted', status: 'sending', sendAt: '2026-12-21T23:59:00Z' });
  await seed({ id: 'already-failed', status: 'failed', sendAt: '2026-12-21T23:59:00Z', error: 'old failure' });
  await seed({ id: 'already-uncertain', status: 'uncertain', sendAt: '2026-12-21T23:59:00Z', error: 'old uncertain' });
  const sendsBefore = sends.length;

  assert.equal(await service.recoverScheduled({ now }), 2);
  const byId = new Map((await service.listScheduled()).map((entry) => [entry.id, entry]));
  assert.equal(byId.get('overdue').status, 'needs_confirm');
  assert.ok(byId.get('overdue').error.length > 0);
  assert.equal(byId.get('overdue').updatedAt, new Date(now).toISOString());
  assert.equal(byId.get('interrupted').status, 'uncertain');
  assert.ok(byId.get('interrupted').error.length > 0);
  assert.equal(byId.get('interrupted').updatedAt, new Date(now).toISOString());
  assert.equal(byId.get('future').status, 'scheduled');
  assert.equal(byId.get('future').error, '');
  assert.equal(byId.get('already-failed').status, 'failed');
  assert.equal(byId.get('already-failed').error, 'old failure');
  assert.equal(byId.get('already-uncertain').status, 'uncertain');
  assert.equal(sends.length, sendsBefore, 'recovery must never send');
  assert.equal(await service.recoverScheduled({ now }), 0, 'a second pass changes nothing');

  const restored = await service.cancelScheduled({ id: 'overdue' });
  assert.equal(restored.subject, 'overdue');
  await service.deleteDraft(restored.id);
});

test('processScheduledDue sends due entries with every field, removes them, collects contacts and invalidates the list cache', async () => {
  await resetScheduled();
  const service = createMailService({ mail: fakeMail });
  const now = Date.parse('2026-12-22T00:00:00Z');
  listCalls = 0;
  await service.listMessages();
  await service.listMessages();
  assert.equal(listCalls, 1, 'the list is cached before sending');

  const draft = await service.saveDraft({
    to: ['due@example.com'],
    cc: 'cc@example.com',
    bcc: 'bcc@example.com',
    subject: 'Due',
    text: 'Plain body',
    html: '<p>Html body</p>',
    inReplyTo: '<origin@example.com>',
    references: ['<root@example.com>'],
  });
  await service.addDraftAttachment({ id: draft.id, name: 'snap.txt', contentType: 'text/plain', content: Buffer.from('snapshot') });
  const entry = await service.scheduleDraft({ draftId: draft.id, sendAt: '2026-12-22T00:01:00Z', now });

  assert.equal(await service.processScheduledDue({ now }), 0, 'entries before their send time are untouched');
  assert.equal((await service.listScheduled()).length, 1);

  assert.equal(await service.processScheduledDue({ now: now + 60_000 }), 1);
  const last = sends[sends.length - 1];
  assert.equal(last.account.email, 'me@example.com');
  assert.deepEqual(last.payload, {
    to: ['due@example.com'],
    cc: ['cc@example.com'],
    bcc: ['bcc@example.com'],
    subject: 'Due',
    text: 'Plain body',
    html: '<p>Html body</p>',
    attachments: [{ filename: 'snap.txt', content: Buffer.from('snapshot'), contentType: 'text/plain' }],
    inReplyTo: '<origin@example.com>',
    references: ['<root@example.com>'],
  });
  assert.deepEqual(await service.listScheduled(), []);
  await assert.rejects(() => readdir(join(home, 'data', 'scheduled-attachments', entry.id)), (error) => error.code === 'ENOENT');

  const contacts = await service.listContacts({ query: 'example.com' });
  const emails = new Set(contacts.contacts.map((contact) => contact.email));
  for (const email of ['due@example.com', 'cc@example.com', 'bcc@example.com']) assert.equal(emails.has(email), true, email);
  assert.equal(emails.has('me@example.com'), false, 'own account addresses are never auto-collected');
  assert.equal(emails.has('other@example.com'), false);

  await service.listMessages();
  assert.equal(listCalls, 2, 'a successful scheduled send invalidates the account list cache');
});

test('a failed scheduled send keeps the entry as failed, never auto-retries and does not block later entries', async () => {
  await resetScheduled();
  const service = createMailService({ mail: fakeMail });
  const now = Date.parse('2026-12-22T01:00:00Z');
  failRecipients.add('fail@example.com');
  const before = sends.length;

  const failDraft = await service.saveDraft({ to: 'fail@example.com', subject: 'Fail', text: 'x' });
  await service.addDraftAttachment({ id: failDraft.id, name: 'keep.txt', contentType: 'text/plain', content: Buffer.from('keep') });
  const failEntry = await service.scheduleDraft({ draftId: failDraft.id, sendAt: '2026-12-22T01:01:00Z', now });
  const okDraft = await service.saveDraft({ to: 'ok@example.com', subject: 'Ok', text: 'y' });
  await service.scheduleDraft({ draftId: okDraft.id, sendAt: '2026-12-22T01:02:00Z', now });

  assert.equal(await service.processScheduledDue({ now: Date.parse('2026-12-22T01:02:00Z') }), 2);
  assert.equal(sends.length - before, 2, 'the second entry is attempted even though the first failed');
  const entries = await service.listScheduled();
  assert.equal(entries.length, 1);
  const failed = entries[0];
  assert.equal(failed.id, failEntry.id);
  assert.equal(failed.status, 'failed');
  assert.match(failed.error, /smtp down/);
  assert.equal(failed.attachments.length, 1);
  assert.equal(await readFile(scheduledFile(failed.id, failed.attachments[0].id), 'utf8'), 'keep');

  failRecipients.delete('fail@example.com');
  const attempts = sends.length;
  assert.equal(await service.processScheduledDue({ now: Date.parse('2026-12-22T02:00:00Z') }), 0, 'failed entries are never auto-retried');
  assert.equal(sends.length, attempts);
  assert.equal((await service.listScheduled())[0].status, 'failed');

  const otherDraft = await service.saveDraft({ accountId: otherId, to: 'gone@example.com', subject: 'Gone', text: 'z' });
  const otherEntry = await service.scheduleDraft({ draftId: otherDraft.id, sendAt: '2026-12-22T01:03:00Z', now });
  await service.deleteAccount(otherId);
  assert.equal(await service.processScheduledDue({ now: Date.parse('2026-12-22T01:03:00Z') }), 1);
  const gone = (await service.listScheduled()).find((entry) => entry.id === otherEntry.id);
  assert.equal(gone.status, 'failed');
  assert.match(gone.error, /找不到指定的邮箱账号/);

  const recoveredFail = await service.cancelScheduled({ id: failEntry.id });
  assert.deepEqual(recoveredFail.to, ['fail@example.com']);
  assert.equal(recoveredFail.attachments.length, 1);
  assert.equal(await readFile(draftFile(recoveredFail.id, recoveredFail.attachments[0].id), 'utf8'), 'keep');
  const goneDraft = await service.cancelScheduled({ id: otherEntry.id });
  assert.equal(goneDraft.accountId, otherId);
  assert.deepEqual(await service.listScheduled(), []);
});

test('a sending entry rejects cancel/reschedule with 409 and concurrent process calls send only once', async () => {
  await resetScheduled();
  const service = createMailService({ mail: fakeMail });
  const now = Date.parse('2026-12-22T02:00:00Z');
  const draft = await service.saveDraft({ to: 'slow@example.com', subject: 'Slow', text: 'x' });
  const entry = await service.scheduleDraft({ draftId: draft.id, sendAt: '2026-12-22T02:01:00Z', now });

  let release;
  sendGate = new Promise((resolve) => {
    release = resolve;
  });
  const before = sends.length;
  const first = service.processScheduledDue({ now: now + 60_000 });
  const second = service.processScheduledDue({ now: now + 60_000 });
  await waitFor(() => sends.length === before + 1, 'send to start');
  const listed = await service.listScheduled();
  assert.equal(listed.length, 1);
  assert.equal(listed[0].status, 'sending');
  await assert.rejects(
    () => service.cancelScheduled({ id: entry.id }),
    (error) => error.status === 409 && error.code === 'MAIL_INVALID',
  );
  await assert.rejects(
    () => service.rescheduleScheduled({ id: entry.id, sendAt: '2026-12-22T03:00:00Z', now }),
    (error) => error.status === 409 && error.code === 'MAIL_INVALID',
  );
  release();
  sendGate = null;
  assert.deepEqual(await Promise.all([first, second]), [1, 1]);
  assert.equal(sends.length, before + 1, 'single-flight: one SMTP attempt only');
  assert.deepEqual(await service.listScheduled(), []);
});
