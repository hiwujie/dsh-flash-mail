// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as config from '../lib/config.js';
import { MailError } from '../lib/errors.js';
import {
  MAX_SEND_AUDIT_ENTRIES,
  beginSend,
  finishSend,
  getSendAudit,
  listSendAudit,
} from '../lib/send-audit.js';
import { createMailService } from '../lib/service.js';

const home = await mkdtemp(join(tmpdir(), 'dsh-flash-mail-send-audit-'));
process.env.FLASH_MAIL_HOME = home;
const auditFile = join(home, 'data', 'send-audit.json');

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

let failSend = false;
const sendCalls = [];
const auditSnapshots = [];
const fakeMail = {
  async sendMessage(account, payload) {
    sendCalls.push({ account: { id: account.id, email: account.email }, payload });
    // The audit row must already be persisted as 'sending' when the transport runs.
    try {
      const doc = JSON.parse(await readFile(auditFile, 'utf8'));
      auditSnapshots.push(doc.entries[doc.entries.length - 1] || null);
    } catch {
      auditSnapshots.push(null);
    }
    if (failSend) throw new MailError('SMTP_ERROR', 'smtp down', { status: 502 });
    const count = (value) => (Array.isArray(value) ? value.length : 0);
    return {
      accepted: count(payload.to) + count(payload.cc) + count(payload.bcc),
      messageId: '<audit@example.com>',
    };
  },
  clearMessageCache() {},
  async closeConnections() {},
};

async function readAuditRaw() {
  return readFile(auditFile, 'utf8');
}

async function resetAudit() {
  await rm(auditFile, { force: true });
  sendCalls.length = 0;
  auditSnapshots.length = 0;
  failSend = false;
}

test('beginSend persists sending metadata only; finishSend updates once; list is newest first', async () => {
  await resetAudit();
  const base = Date.parse('2026-12-22T00:00:00Z');
  const secret = 'ATTACHMENT_SECRET_BYTES';
  const entry = await beginSend({
    accountId: meId,
    accountEmail: 'me@example.com',
    to: ['a@example.com'],
    cc: ['b@example.com'],
    bcc: ['c@example.com'],
    subject: 'Hello',
    attachments: [{ filename: 'note.txt', content: Buffer.from(secret), contentType: 'text/plain; charset=utf-8' }],
    inReplyTo: '<m@example.com>',
    source: 'draft',
    now: base,
  });
  assert.equal(entry.status, 'sending');
  assert.equal(entry.finishedAt, '');
  assert.equal(entry.inReplyTo, '<m@example.com>');
  assert.equal(entry.source, 'draft');
  assert.deepEqual(entry.attachments, [{ name: 'note.txt', contentType: 'text/plain', size: secret.length }]);
  assert.deepEqual(Object.keys(entry), [
    'id',
    'startedAt',
    'finishedAt',
    'accountId',
    'accountEmail',
    'to',
    'cc',
    'bcc',
    'subject',
    'attachments',
    'inReplyTo',
    'source',
    'status',
    'messageId',
    'accepted',
    'error',
  ]);

  const raw = await readAuditRaw();
  assert.equal(raw.includes(secret), false, 'attachment bytes must never reach the audit file');
  assert.equal(/"content":/.test(raw), false, 'attachment content keys are not stored');
  const doc = JSON.parse(raw);
  assert.equal(doc.version, 1);
  assert.equal(doc.entries.length, 1);
  assert.equal(doc.entries[0].status, 'sending');
  if (process.platform !== 'win32') {
    assert.equal((await stat(auditFile)).mode & 0o777, 0o600);
    assert.equal((await stat(join(home, 'data'))).mode & 0o777, 0o700);
  }

  const sent = await finishSend(entry.id, {
    status: 'sent',
    messageId: '<sent@example.com>',
    accepted: 2,
    now: base + 1000,
  });
  assert.equal(sent.status, 'sent');
  assert.equal(sent.messageId, '<sent@example.com>');
  assert.equal(sent.accepted, 2);
  assert.equal(sent.error, '');
  assert.equal(sent.finishedAt, new Date(base + 1000).toISOString());

  const late = await finishSend(entry.id, { status: 'failed', error: 'late failure', now: base + 2000 });
  assert.equal(late.status, 'sent', 'the first finish wins');
  assert.equal(late.messageId, '<sent@example.com>');
  assert.equal(await finishSend('missing-entry', { status: 'sent' }), null);

  const second = await beginSend({
    accountId: meId,
    accountEmail: 'me@example.com',
    to: ['x@example.com'],
    subject: 'Second',
    source: 'direct',
    now: base + 3000,
  });
  const failed = await finishSend(second.id, { status: 'failed', error: 'smtp down', now: base + 4000 });
  assert.equal(failed.status, 'failed');
  assert.equal(failed.error, 'smtp down');
  assert.equal(failed.messageId, '');
  assert.equal(failed.accepted, 0);
  assert.equal(failed.finishedAt, new Date(base + 4000).toISOString());

  const all = await listSendAudit();
  assert.deepEqual(all.map((item) => item.id), [second.id, entry.id]);
  assert.deepEqual(await listSendAudit({ limit: 1 }), [all[0]]);
  assert.deepEqual(await listSendAudit({ limit: 0 }), []);
  assert.deepEqual(await getSendAudit(entry.id), all[1]);
  assert.equal(await getSendAudit('missing-entry'), null);
});

test('the audit log keeps only the newest 5000 entries', async () => {
  await resetAudit();
  await mkdir(join(home, 'data'), { recursive: true });
  const base = Date.parse('2026-12-22T00:00:00Z');
  const entries = Array.from({ length: 5000 }, (_, index) => ({
    id: `seed-${index}`,
    startedAt: new Date(base + index).toISOString(),
    finishedAt: new Date(base + index + 500).toISOString(),
    accountId: meId,
    accountEmail: 'me@example.com',
    to: ['seed@example.com'],
    cc: [],
    bcc: [],
    subject: `Seed ${index}`,
    attachments: [],
    inReplyTo: '',
    source: 'direct',
    status: 'sent',
    messageId: `<seed-${index}@example.com>`,
    accepted: 1,
    error: '',
  }));
  await writeFile(auditFile, JSON.stringify({ version: 1, entries }));
  const newest = await beginSend({
    accountId: meId,
    accountEmail: 'me@example.com',
    to: ['new@example.com'],
    subject: 'Newest',
    source: 'direct',
    now: base + 10_000_000,
  });
  assert.equal(newest.status, 'sending');
  const raw = await readAuditRaw();
  const doc = JSON.parse(raw);
  assert.equal(doc.entries.length, MAX_SEND_AUDIT_ENTRIES);
  assert.equal(doc.entries.some((entry) => entry.id === 'seed-0'), false, 'the oldest entry is evicted');
  assert.equal(doc.entries.some((entry) => entry.id === 'seed-1'), true);
  const listed = await listSendAudit();
  assert.equal(listed.length, 5000);
  assert.equal(listed[0].subject, 'Newest');
  assert.equal(listed[listed.length - 1].id, 'seed-1');
});

test('direct send is audited once around the transport and never records bodies, bytes or passwords', async () => {
  await resetAudit();
  const service = createMailService({ mail: fakeMail, cache: false });
  const secretAttachment = 'DIRECT_ATTACH_SECRET_BYTES';
  const result = await service.sendMessage({
    account: 'me@example.com',
    to: ['a@example.com'],
    cc: ['b@example.com'],
    bcc: ['c@example.com'],
    subject: 'Direct',
    text: 'DIRECT_BODY_SECRET',
    html: '<p>DIRECT_HTML_SECRET</p>',
    attachments: [{ filename: 'x.txt', content: Buffer.from(secretAttachment), contentType: 'text/plain' }],
    inReplyTo: '<origin@example.com>',
  });
  assert.equal(result.messageId, '<audit@example.com>');
  assert.equal(auditSnapshots.length, 1);
  assert.equal(auditSnapshots[0].status, 'sending', 'the audit row is persisted before the transport is called');
  assert.equal(auditSnapshots[0].subject, 'Direct');

  let entries = await service.listSendAudit();
  assert.equal(entries.length, 1, 'exactly one audit entry per send');
  const entry = entries[0];
  assert.equal(entry.source, 'direct');
  assert.equal(entry.status, 'sent');
  assert.equal(entry.accountId, meId);
  assert.equal(entry.accountEmail, 'me@example.com');
  assert.deepEqual(entry.to, ['a@example.com']);
  assert.deepEqual(entry.cc, ['b@example.com']);
  assert.deepEqual(entry.bcc, ['c@example.com']);
  assert.equal(entry.subject, 'Direct');
  assert.equal(entry.inReplyTo, '<origin@example.com>');
  assert.deepEqual(entry.attachments, [{ name: 'x.txt', contentType: 'text/plain', size: secretAttachment.length }]);
  assert.equal(entry.messageId, '<audit@example.com>');
  assert.equal(entry.accepted, 3);
  assert.equal(entry.error, '');
  assert.ok(entry.startedAt && entry.finishedAt);
  assert.equal('text' in entry, false);
  assert.equal('html' in entry, false);

  let raw = await readAuditRaw();
  for (const secret of ['DIRECT_BODY_SECRET', 'DIRECT_HTML_SECRET', secretAttachment, 'app-password', 'qq-auth-code']) {
    assert.equal(raw.includes(secret), false, `audit must not contain ${secret}`);
  }

  failSend = true;
  await assert.rejects(
    () =>
      service.sendMessage({
        to: ['fail@example.com'],
        subject: 'Fail',
        text: 'DIRECT_FAIL_BODY_SECRET',
        html: '<p>DIRECT_FAIL_HTML_SECRET</p>',
      }),
    (error) => error.code === 'SMTP_ERROR' && error.status === 502,
  );
  failSend = false;
  entries = await service.listSendAudit();
  assert.equal(entries.length, 2);
  assert.equal(entries[0].status, 'failed');
  assert.equal(entries[0].source, 'direct');
  assert.match(entries[0].error, /smtp down/);
  assert.equal(entries[0].messageId, '');
  assert.equal(entries[0].accepted, 0);
  assert.ok(entries[0].finishedAt);
  raw = await readAuditRaw();
  assert.equal(raw.includes('DIRECT_FAIL_BODY_SECRET'), false);
  assert.equal(raw.includes('DIRECT_FAIL_HTML_SECRET'), false);
  assert.equal(sendCalls.length, 2, 'two attempts, two audit entries, no double logging');
});

test('draft send audits attachment metadata as source draft once and keeps the draft on failure', async () => {
  await resetAudit();
  const service = createMailService({ mail: fakeMail, cache: false });
  const attachmentSecret = 'DRAFT_ATTACH_SECRET';
  const draft = await service.saveDraft({
    to: ['draft@example.com'],
    cc: ['cc@example.com'],
    bcc: ['bcc@example.com'],
    subject: 'Draft audit',
    text: 'DRAFT_BODY_SECRET',
    html: '<p>DRAFT_HTML_SECRET</p>',
    inReplyTo: '<draft-origin@example.com>',
  });
  await service.addDraftAttachment({
    id: draft.id,
    name: 'report.txt',
    contentType: 'text/plain',
    content: Buffer.from(attachmentSecret),
  });
  const result = await service.sendDraft(draft.id);
  assert.equal(result.draftId, draft.id);
  assert.equal(auditSnapshots.length, 1);
  assert.equal(auditSnapshots[0].status, 'sending');
  assert.equal(auditSnapshots[0].source, 'draft');

  let entries = await service.listSendAudit();
  assert.equal(entries.length, 1, 'one audit entry for a draft send');
  assert.equal(entries[0].source, 'draft');
  assert.equal(entries[0].status, 'sent');
  assert.equal(entries[0].subject, 'Draft audit');
  assert.deepEqual(entries[0].to, ['draft@example.com']);
  assert.deepEqual(entries[0].cc, ['cc@example.com']);
  assert.deepEqual(entries[0].bcc, ['bcc@example.com']);
  assert.deepEqual(entries[0].attachments, [{ name: 'report.txt', contentType: 'text/plain', size: attachmentSecret.length }]);
  assert.equal(entries[0].inReplyTo, '<draft-origin@example.com>');
  assert.equal(entries[0].messageId, '<audit@example.com>');
  assert.equal(entries[0].accepted, 3);

  let raw = await readAuditRaw();
  for (const secret of ['DRAFT_BODY_SECRET', 'DRAFT_HTML_SECRET', attachmentSecret, 'app-password']) {
    assert.equal(raw.includes(secret), false, `audit must not contain ${secret}`);
  }

  const second = await service.saveDraft({
    to: ['fail-draft@example.com'],
    subject: 'Draft fail',
    text: 'DRAFT_FAIL_BODY_SECRET',
  });
  await service.addDraftAttachment({
    id: second.id,
    name: 'keep.txt',
    contentType: 'text/plain',
    content: Buffer.from('DRAFT_FAIL_ATTACH_SECRET'),
  });
  failSend = true;
  await assert.rejects(() => service.sendDraft(second.id), (error) => error.code === 'SMTP_ERROR' && error.status === 502);
  failSend = false;
  entries = await service.listSendAudit();
  assert.equal(entries.length, 2);
  assert.equal(entries[0].source, 'draft');
  assert.equal(entries[0].status, 'failed');
  assert.match(entries[0].error, /smtp down/);
  assert.deepEqual(entries[0].attachments, [{ name: 'keep.txt', contentType: 'text/plain', size: 'DRAFT_FAIL_ATTACH_SECRET'.length }]);
  const kept = await service.getDraft(second.id);
  assert.equal(kept.attachments.length, 1, 'a failed draft send keeps the draft and its attachment');
  raw = await readAuditRaw();
  assert.equal(raw.includes('DRAFT_FAIL_BODY_SECRET'), false);
  assert.equal(raw.includes('DRAFT_FAIL_ATTACH_SECRET'), false);
  await service.deleteDraft(second.id);
});

test('scheduled delivery audits source scheduled once and records transport and missing-account failures as failed', async () => {
  await resetAudit();
  const service = createMailService({ mail: fakeMail, cache: false });
  const now = Date.parse('2026-12-22T05:00:00Z');
  const sendAt = new Date(now + 60_000).toISOString();
  const attachSecret = 'SCHEDULE_ATTACH_SECRET';
  const draft = await service.saveDraft({
    to: ['sched@example.com'],
    cc: ['sched-cc@example.com'],
    bcc: ['sched-bcc@example.com'],
    subject: 'Scheduled audit',
    text: 'SCHEDULE_BODY_SECRET',
    html: '<p>SCHEDULE_HTML_SECRET</p>',
    inReplyTo: '<sched-origin@example.com>',
  });
  await service.addDraftAttachment({
    id: draft.id,
    name: 'sched.txt',
    contentType: 'text/plain',
    content: Buffer.from(attachSecret),
  });
  await service.scheduleDraft({ draftId: draft.id, sendAt, now });

  assert.equal(await service.processScheduledDue({ now: now + 60_000 }), 1);
  assert.equal(auditSnapshots.length, 1);
  assert.equal(auditSnapshots[0].status, 'sending', 'scheduled delivery marks the audit row sending before transport');
  assert.equal(auditSnapshots[0].source, 'scheduled');
  let entries = await service.listSendAudit();
  assert.equal(entries.length, 1, 'scheduled delivery writes exactly one audit entry');
  assert.equal(entries[0].source, 'scheduled');
  assert.equal(entries[0].status, 'sent');
  assert.equal(entries[0].accountId, meId);
  assert.equal(entries[0].accountEmail, 'me@example.com');
  assert.deepEqual(entries[0].to, ['sched@example.com']);
  assert.deepEqual(entries[0].cc, ['sched-cc@example.com']);
  assert.deepEqual(entries[0].bcc, ['sched-bcc@example.com']);
  assert.equal(entries[0].subject, 'Scheduled audit');
  assert.deepEqual(entries[0].attachments, [{ name: 'sched.txt', contentType: 'text/plain', size: attachSecret.length }]);
  assert.equal(entries[0].inReplyTo, '<sched-origin@example.com>');
  assert.equal(entries[0].messageId, '<audit@example.com>');
  assert.equal(entries[0].accepted, 3);

  let raw = await readAuditRaw();
  for (const secret of ['SCHEDULE_BODY_SECRET', 'SCHEDULE_HTML_SECRET', attachSecret, 'app-password']) {
    assert.equal(raw.includes(secret), false, `audit must not contain ${secret}`);
  }

  const failDraft = await service.saveDraft({ to: ['fail-sched@example.com'], subject: 'Sched fail', text: 'SCHEDULE_FAIL_BODY' });
  await service.scheduleDraft({ draftId: failDraft.id, sendAt, now });
  failSend = true;
  assert.equal(await service.processScheduledDue({ now: now + 60_000 }), 1);
  failSend = false;
  entries = await service.listSendAudit();
  assert.equal(entries.length, 2);
  assert.equal(entries[0].source, 'scheduled');
  assert.equal(entries[0].status, 'failed');
  assert.match(entries[0].error, /smtp down/);
  assert.equal((await service.listScheduled()).find((item) => item.subject === 'Sched fail').status, 'failed');
  raw = await readAuditRaw();
  assert.equal(raw.includes('SCHEDULE_FAIL_BODY'), false);

  const goneDraft = await service.saveDraft({ accountId: otherId, to: ['gone@example.com'], subject: 'Gone', text: 'GONE_BODY' });
  await service.scheduleDraft({ draftId: goneDraft.id, sendAt, now });
  await service.deleteAccount(otherId);
  const sendsBefore = sendCalls.length;
  assert.equal(await service.processScheduledDue({ now: now + 60_000 }), 1);
  assert.equal(sendCalls.length, sendsBefore, 'a removed account never reaches the transport');
  entries = await service.listSendAudit();
  assert.equal(entries.length, 3);
  assert.equal(entries[0].source, 'scheduled');
  assert.equal(entries[0].status, 'failed');
  assert.match(entries[0].error, /找不到指定的邮箱账号/);
  assert.equal(entries[0].accountId, otherId);
  assert.equal(entries[0].accountEmail, '');
  assert.equal((await service.listScheduled()).find((item) => item.subject === 'Gone').status, 'failed');
  assert.equal(sendCalls.length, 2, 'two scheduled transport attempts, three audit entries, no double logging');
});
