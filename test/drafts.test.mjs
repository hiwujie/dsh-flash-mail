// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as config from '../lib/config.js';
import { MailError } from '../lib/errors.js';
import { createMailService } from '../lib/service.js';

const home = await mkdtemp(join(tmpdir(), 'dsh-flash-mail-drafts-'));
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

const calls = [];
let listCalls = 0;
let failSend = false;
const fakeMail = {
  async listMessages(account, options) {
    listCalls += 1;
    calls.push(['list', account.email, options]);
    return { items: [], total: 0, offset: 0, limit: 30, folder: 'inbox' };
  },
  async sendMessage(account, payload) {
    calls.push(['send', account.email, payload]);
    if (failSend) throw new MailError('SMTP_ERROR', 'smtp down', { status: 502 });
    const count = (value) => (Array.isArray(value) ? value.length : 0);
    return { accepted: count(payload.to) + count(payload.cc) + count(payload.bcc), messageId: '<sent@example.com>' };
  },
  clearMessageCache() {},
  async closeConnections() {},
};

function attachmentFile(draftId, attachmentId) {
  return join(home, 'data', 'draft-attachments', draftId, attachmentId);
}

test('saveDraft creates local drafts with parsed addresses and updates preserve account and omitted fields', async () => {
  const service = createMailService({ mail: fakeMail });
  const created = await service.saveDraft({
    to: 'a@example.com, B@Example.com; bad-address',
    cc: ['c@example.com', 'A@example.com'],
    bcc: 'd@example.com',
    subject: 'Hi',
    text: 'Hello',
    html: '<p>Hello</p>',
    inReplyTo: '<m1@example.com>',
    references: ['<m0@example.com>', '<m1@example.com>'],
    attachments: [{ id: 'evil', path: '/etc/passwd' }],
  });
  assert.deepEqual(Object.keys(created), [
    'id',
    'accountId',
    'to',
    'cc',
    'bcc',
    'subject',
    'text',
    'html',
    'attachments',
    'inReplyTo',
    'references',
    'createdAt',
    'updatedAt',
  ]);
  assert.equal(created.accountId, meId);
  assert.deepEqual(created.to, ['a@example.com', 'B@Example.com']);
  assert.deepEqual(created.cc, ['c@example.com', 'A@example.com']);
  assert.deepEqual(created.bcc, ['d@example.com']);
  assert.deepEqual(created.attachments, [], 'attachments are managed only through the upload path');
  assert.equal(created.inReplyTo, '<m1@example.com>');
  assert.deepEqual(created.references, ['<m0@example.com>', '<m1@example.com>']);
  assert.ok(created.createdAt && created.updatedAt);

  const updated = await service.saveDraft({
    id: created.id,
    accountId: otherId,
    subject: 'Updated',
    bcc: 'e@example.com',
  });
  assert.equal(updated.accountId, meId, 'updates keep the stored account');
  assert.equal(updated.subject, 'Updated');
  assert.deepEqual(updated.bcc, ['e@example.com']);
  assert.deepEqual(updated.to, created.to, 'omitted fields are preserved');
  assert.equal(updated.text, 'Hello');
  assert.equal(updated.html, '<p>Hello</p>');
  assert.equal(updated.inReplyTo, '<m1@example.com>');
  assert.deepEqual(await service.getDraft(created.id), updated);

  await new Promise((resolve) => setTimeout(resolve, 5));
  const second = await service.saveDraft({ accountId: 'other@example.com', subject: 'Second', html: '<p>Second <b>draft</b></p>' });
  assert.equal(second.accountId, otherId);

  const summaries = await service.listDrafts();
  assert.deepEqual(summaries.map((item) => item.id), [second.id, created.id]);
  assert.deepEqual(Object.keys(summaries[0]), [
    'id',
    'accountId',
    'to',
    'cc',
    'bcc',
    'subject',
    'preview',
    'attachments',
    'createdAt',
    'updatedAt',
  ]);
  assert.equal(summaries[0].preview, 'Second draft');
  assert.equal('text' in summaries[0], false);
  assert.equal('html' in summaries[0], false);
  assert.equal(summaries[1].preview, 'Hello');
  assert.deepEqual(await service.listDrafts({ account: 'other@example.com' }), [summaries[0]]);
  assert.deepEqual(await service.listDrafts({ account: otherId }), [summaries[0]]);

  await assert.rejects(() => service.listDrafts({ account: 'nobody@example.com' }), (error) => error.code === 'ACCOUNT_NOT_FOUND');
  await assert.rejects(() => service.getDraft('missing'), (error) => error.code === 'DRAFT_NOT_FOUND' && error.status === 404);
  await assert.rejects(() => service.getDraft('   '), (error) => error.code === 'MAIL_INVALID' && error.status === 400);
  await assert.rejects(() => service.saveDraft({ id: 'missing', subject: 'x' }), (error) => error.code === 'DRAFT_NOT_FOUND' && error.status === 404);
  await assert.rejects(() => service.saveDraft({ accountId: 'nobody@example.com' }), (error) => error.code === 'ACCOUNT_NOT_FOUND');
});

test('attachments are stored under data/draft-attachments, moved with the draft and deleted with it', async () => {
  const service = createMailService({ mail: fakeMail });

  const { draft, attachment } = await service.addDraftAttachment({
    name: '..\\..\\evil\r\nname.txt',
    contentType: 'text/plain; charset=utf-8',
    content: Buffer.from('hello attachment'),
  });
  assert.equal(draft.accountId, meId, 'an upload without a draft id creates a draft for the active account');
  assert.equal(draft.attachments.length, 1);
  assert.match(draft.attachments[0].name, /name\.txt$/);
  assert.equal(/[\\/\r\n]/.test(draft.attachments[0].name), false);
  assert.ok(draft.attachments[0].name.length <= 180);
  assert.equal(attachment.contentType, 'text/plain');
  assert.equal(attachment.size, 'hello attachment'.length);
  assert.deepEqual(draft.attachments[0], attachment);

  const file = attachmentFile(draft.id, attachment.id);
  assert.equal(await readFile(file, 'utf8'), 'hello attachment');
  assert.deepEqual(await readdir(join(home, 'data', 'draft-attachments', draft.id)), [attachment.id]);
  if (process.platform !== 'win32') {
    assert.equal((await stat(file)).mode & 0o777, 0o600);
    assert.equal((await stat(join(home, 'data', 'draft-attachments', draft.id))).mode & 0o777, 0o700);
  }

  const second = await service.addDraftAttachment({
    id: draft.id,
    name: 'a'.repeat(300) + '.txt',
    contentType: 'application/octet-stream',
    content: Buffer.from('second'),
  });
  assert.equal(second.draft.attachments.length, 2);
  assert.ok(second.attachment.name.length <= 180);

  const saved = await service.saveDraft({ id: draft.id, subject: 'With attachments' });
  assert.equal(saved.attachments.length, 2, 'saving fields keeps uploaded attachments');
  assert.equal(saved.subject, 'With attachments');

  const afterRemove = await service.removeDraftAttachment({ id: draft.id, attachmentId: attachment.id });
  assert.equal(afterRemove.attachments.length, 1);
  await assert.rejects(() => stat(file), (error) => error.code === 'ENOENT');
  const again = await service.removeDraftAttachment({ id: draft.id, attachmentId: attachment.id });
  assert.equal(again.attachments.length, 1, 'removing a missing attachment id is a no-op');
  await assert.rejects(
    () => service.removeDraftAttachment({ id: 'missing', attachmentId: attachment.id }),
    (error) => error.code === 'DRAFT_NOT_FOUND',
  );

  await assert.rejects(
    () => service.addDraftAttachment({ id: 'missing', name: 'x.txt', contentType: 'text/plain', content: Buffer.from('x') }),
    (error) => error.code === 'DRAFT_NOT_FOUND',
  );
  await assert.rejects(
    () => service.addDraftAttachment({ id: draft.id, name: 'x.txt', contentType: 'text/plain', content: 'not-a-buffer' }),
    (error) => error.code === 'MAIL_INVALID',
  );

  assert.equal(await service.deleteDraft(draft.id), true);
  assert.equal(await service.deleteDraft(draft.id), false);
  await assert.rejects(() => service.getDraft(draft.id), (error) => error.code === 'DRAFT_NOT_FOUND');
  await assert.rejects(() => readdir(join(home, 'data', 'draft-attachments', draft.id)), (error) => error.code === 'ENOENT');
  await assert.rejects(() => stat(attachmentFile(draft.id, second.attachment.id)), (error) => error.code === 'ENOENT');
});

test('draft limits reject oversized bodies, too many attachments and oversized totals', async () => {
  const service = createMailService({ mail: fakeMail });
  const tooBig = 'x'.repeat(2 * 1024 * 1024 + 1);
  await assert.rejects(() => service.saveDraft({ text: tooBig }), (error) => error.code === 'MAIL_INVALID' && error.status === 400);
  await assert.rejects(() => service.saveDraft({ html: tooBig }), (error) => error.code === 'MAIL_INVALID' && error.status === 400);

  const { draft } = await service.addDraftAttachment({
    name: 'first.bin',
    contentType: 'application/octet-stream',
    content: Buffer.from('x'),
  });
  for (let index = 1; index < 20; index += 1) {
    await service.addDraftAttachment({
      id: draft.id,
      name: `f${index}.bin`,
      contentType: 'application/octet-stream',
      content: Buffer.from('x'),
    });
  }
  await assert.rejects(
    () =>
      service.addDraftAttachment({
        id: draft.id,
        name: 'overflow.bin',
        contentType: 'application/octet-stream',
        content: Buffer.from('x'),
      }),
    (error) => error.code === 'MAIL_INVALID' && error.status === 400,
  );
  assert.equal((await service.getDraft(draft.id)).attachments.length, 20);

  const sized = await service.saveDraft({ subject: 'Sizes' });
  await assert.rejects(
    () =>
      service.addDraftAttachment({
        id: sized.id,
        name: 'huge.bin',
        contentType: 'application/octet-stream',
        content: Buffer.alloc(25 * 1024 * 1024 + 1),
      }),
    (error) => error.code === 'PAYLOAD_TOO_LARGE' && error.status === 413,
  );
  assert.equal((await service.getDraft(sized.id)).attachments.length, 0);
  await service.addDraftAttachment({
    id: sized.id,
    name: 'max.bin',
    contentType: 'application/octet-stream',
    content: Buffer.alloc(25 * 1024 * 1024),
  });
  await assert.rejects(
    () =>
      service.addDraftAttachment({
        id: sized.id,
        name: 'one-more.bin',
        contentType: 'application/octet-stream',
        content: Buffer.from('x'),
      }),
    (error) => error.code === 'PAYLOAD_TOO_LARGE' && error.status === 413,
  );
  assert.equal((await service.getDraft(sized.id)).attachments.length, 1);

  for (const item of [draft, sized]) await service.deleteDraft(item.id);
});

test('sendDraft sends all recipients, attachments and threading headers, then removes the draft and files', async () => {
  const service = createMailService({ mail: fakeMail });
  calls.length = 0;
  listCalls = 0;
  await service.listMessages();
  await service.listMessages();
  assert.equal(listCalls, 1, 'the list is cached before sending');

  const created = await service.saveDraft({
    to: ['one@example.com'],
    cc: 'two@example.com',
    bcc: ['three@example.com', 'me@example.com'],
    subject: 'Report',
    text: 'Plain body',
    html: '<p>HTML body</p>',
    inReplyTo: '<origin@example.com>',
    references: ['<root@example.com>', '<origin@example.com>'],
  });
  const { draft } = await service.addDraftAttachment({
    id: created.id,
    name: 'report.txt',
    contentType: 'text/plain',
    content: Buffer.from('attachment-bytes'),
  });
  assert.equal(draft.attachments.length, 1);

  const result = await service.sendDraft(created.id);
  assert.deepEqual(result, { accepted: 4, messageId: '<sent@example.com>', draftId: created.id });
  const sendCall = calls.findLast((entry) => entry[0] === 'send');
  assert.equal(sendCall[1], 'me@example.com');
  assert.deepEqual(sendCall[2], {
    to: ['one@example.com'],
    cc: ['two@example.com'],
    bcc: ['three@example.com', 'me@example.com'],
    subject: 'Report',
    text: 'Plain body',
    html: '<p>HTML body</p>',
    attachments: [{ filename: 'report.txt', content: Buffer.from('attachment-bytes'), contentType: 'text/plain' }],
    inReplyTo: '<origin@example.com>',
    references: ['<root@example.com>', '<origin@example.com>'],
  });

  await assert.rejects(() => service.getDraft(created.id), (error) => error.code === 'DRAFT_NOT_FOUND');
  await assert.rejects(() => readdir(join(home, 'data', 'draft-attachments', created.id)), (error) => error.code === 'ENOENT');

  const contacts = await service.listContacts({ query: 'example.com' });
  const emails = new Set(contacts.contacts.map((contact) => contact.email));
  for (const email of ['one@example.com', 'two@example.com', 'three@example.com']) {
    assert.equal(emails.has(email), true, email);
  }
  assert.equal(emails.has('me@example.com'), false, 'own account addresses are never auto-collected');
  assert.equal(emails.has('other@example.com'), false);

  await service.listMessages();
  assert.equal(listCalls, 2, 'sending a draft invalidates the account list cache');
});

test('a failed send keeps the draft and files; at least one recipient across to/cc/bcc is required', async () => {
  const service = createMailService({ mail: fakeMail });

  const empty = await service.saveDraft({ subject: 'No recipients' });
  await assert.rejects(() => service.sendDraft(empty.id), (error) => error.code === 'MAIL_INVALID' && error.status === 400);
  assert.equal((await service.getDraft(empty.id)).subject, 'No recipients');

  const bccOnly = await service.saveDraft({ bcc: 'blind@example.com', subject: 'Blind', text: 'Bcc only' });
  const sent = await service.sendDraft(bccOnly.id);
  assert.equal(sent.draftId, bccOnly.id);
  const bccCall = calls.findLast((entry) => entry[0] === 'send');
  assert.deepEqual(bccCall[2].to, []);
  assert.deepEqual(bccCall[2].bcc, ['blind@example.com']);

  const retry = await service.saveDraft({ to: 'retry@example.com', subject: 'Retry', text: 'Again' });
  const { attachment } = await service.addDraftAttachment({
    id: retry.id,
    name: 'keep.txt',
    contentType: 'text/plain',
    content: Buffer.from('keep'),
  });
  failSend = true;
  await assert.rejects(() => service.sendDraft(retry.id), (error) => error.code === 'SMTP_ERROR' && error.status === 502);
  const kept = await service.getDraft(retry.id);
  assert.equal(kept.attachments.length, 1);
  assert.equal(await readFile(attachmentFile(retry.id, attachment.id), 'utf8'), 'keep');

  failSend = false;
  const retried = await service.sendDraft(retry.id);
  assert.equal(retried.draftId, retry.id);
  await assert.rejects(() => service.getDraft(retry.id), (error) => error.code === 'DRAFT_NOT_FOUND');
  await service.deleteDraft(empty.id);
});
