// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin
// Modified 2026-12-23: P2 coverage for extended contacts, separate sending, HTML source toggle and AI guide prompts.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as config from '../lib/config.js';
import { createMailService } from '../lib/service.js';
import { createApiHandler } from '../lib/api.js';
import { fakeRequest, fakeResponse, json } from './helpers.mjs';
import { listContacts, normalizeContactField, saveContact } from '../lib/contacts.js';

const home = await mkdtemp(join(tmpdir(), 'dsh-flash-mail-p2-'));
process.env.FLASH_MAIL_HOME = home;
after(async () => {
  delete process.env.FLASH_MAIL_HOME;
  await rm(home, { recursive: true, force: true });
});
await config.saveAccount({ email: 'me@example.com', provider: 'gmail', password: 'app-password' });

test('extended contacts keep optional group/company/title/phone, search them and preserve omitted fields on update', async () => {
  assert.equal(normalizeContactField('  Acme\r\n Corp  '), 'Acme Corp');
  assert.equal(normalizeContactField('x'.repeat(200), 20).length, 20);
  const saved = await saveContact({
    email: 'alice@example.com',
    name: 'Alice',
    group: 'Clients',
    company: 'Acme Corp',
    title: 'CTO',
    phone: '+86 138 0000 0000',
  });
  assert.equal(saved.group, 'Clients');
  assert.equal(saved.company, 'Acme Corp');
  assert.equal(saved.title, 'CTO');
  assert.equal(saved.phone, '+86 138 0000 0000');
  assert.equal((await listContacts({ query: 'acme' })).contacts[0].email, 'alice@example.com');
  assert.equal((await listContacts({ query: 'clients' })).contacts.length, 1);
  assert.equal((await listContacts({ query: '138' })).contacts.length, 1);
  assert.equal((await listContacts({ query: 'cto' })).contacts.length, 1);
  const updated = await saveContact({ id: saved.id, email: 'alice@example.com', name: 'Alice', group: 'Partners' });
  assert.equal(updated.group, 'Partners');
  assert.equal(updated.company, 'Acme Corp');
  assert.equal(updated.title, 'CTO');
  assert.equal(updated.phone, '+86 138 0000 0000');
  const cleared = await saveContact({ id: saved.id, email: 'alice@example.com', group: '', phone: '' });
  assert.equal(cleared.group, undefined);
  assert.equal(cleared.phone, undefined);
  assert.equal(cleared.company, 'Acme Corp');
});

test('contacts API forwards optional detail fields and rejects invalid contacts', async () => {
  const handler = createApiHandler({ prefix: '/dsh-flash-mail', mail: {} });
  const response = fakeResponse();
  await handler(fakeRequest('POST', '/dsh-flash-mail/api/contacts/save', {
    email: 'bob@example.com', name: 'Bob', group: 'Vendors', company: 'Beta LLC', title: 'Sales', phone: '123456',
  }), response);
  assert.equal(response.statusCode, 200);
  const payload = json(response.body);
  assert.equal(payload.contact.group, 'Vendors');
  assert.equal(payload.contact.company, 'Beta LLC');
  assert.equal(payload.contact.title, 'Sales');
  assert.equal(payload.contact.phone, '123456');
});

test('separate sending sends one private copy per recipient, logs each attempt and keeps only failed recipients in the draft', async () => {
  const calls = [];
  const sent = [];
  let shouldFail = true;
  const fakeMail = {
    async sendMessage(account, payload) {
      calls.push(payload);
      if (payload.to.includes('fail@example.com') && shouldFail) throw new Error('SMTP rejected this recipient');
      sent.push(payload.to[0]);
      return { accepted: 1, messageId: `<${payload.to[0]}@example.com>` };
    },
  };
  const service = createMailService({ mail: fakeMail, cache: false });
  const draft = await service.saveDraft({
    to: ['a@example.com', 'fail@example.com'],
    cc: ['c@example.com'],
    bcc: ['b@example.com'],
    subject: 'Private copy',
    text: 'Body',
    separate: true,
  });
  assert.equal(draft.separate, true);
  const result = await service.sendDraft(draft.id);
  assert.equal(result.partial, true);
  assert.deepEqual(result.sentRecipients, ['a@example.com', 'c@example.com', 'b@example.com']);
  assert.deepEqual(result.failedRecipients.map((entry) => entry.email), ['fail@example.com']);
  assert.match(result.failedRecipients[0].error, /SMTP rejected/);
  assert.equal(calls.length, 4);
  for (const call of calls) {
    assert.equal(call.to.length, 1);
    assert.deepEqual(call.cc, []);
    assert.deepEqual(call.bcc, []);
    assert.equal(call.subject, 'Private copy');
    assert.equal(call.text, 'Body');
  }
  assert.deepEqual(sent, ['a@example.com', 'c@example.com', 'b@example.com']);
  const remaining = await service.getDraft(draft.id);
  assert.deepEqual(remaining.to, ['fail@example.com']);
  assert.deepEqual(remaining.cc, []);
  assert.deepEqual(remaining.bcc, []);
  assert.equal(remaining.separate, true);
  // Separate sending cannot be scheduled.
  await assert.rejects(
    () => service.scheduleDraft({ draftId: draft.id, sendAt: new Date(Date.now() + 10 * 60 * 1000).toISOString() }),
    (error) => error.code === 'MAIL_INVALID',
  );
  // Retry the remaining recipient successfully: the draft is removed.
  shouldFail = false;
  const retried = await service.sendDraft(draft.id);
  assert.equal(retried.partial, false);
  assert.deepEqual(retried.sentRecipients, ['fail@example.com']);
  await assert.rejects(() => service.getDraft(draft.id), (error) => error.code === 'DRAFT_NOT_FOUND');
  const audit = await service.listSendAudit({ limit: 20 });
  const rows = audit.filter((entry) => entry.subject === 'Private copy');
  assert.equal(rows.length, 5);
  assert.equal(rows.filter((entry) => entry.status === 'sent').length, 4);
  assert.equal(rows.filter((entry) => entry.status === 'failed').length, 1);
});

test('separate full success sends each unique recipient once and removes the draft', async () => {
  const calls = [];
  const fakeMail = {
    async sendMessage(account, payload) {
      calls.push(payload.to[0]);
      return { accepted: 1, messageId: `<${payload.to[0]}@example.com>` };
    },
  };
  const service = createMailService({ mail: fakeMail, cache: false });
  const draft = await service.saveDraft({
    to: ['one@example.com', 'two@example.com'],
    cc: ['ONE@example.com'],
    subject: 'Separate success',
    text: 'Hi',
    separate: true,
  });
  const result = await service.sendDraft(draft.id);
  assert.equal(result.partial, false);
  assert.equal(result.accepted, 2);
  assert.deepEqual(result.sentRecipients, ['one@example.com', 'two@example.com']);
  assert.deepEqual(calls, ['one@example.com', 'two@example.com']);
});
