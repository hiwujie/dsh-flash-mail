// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApiHandler } from '../lib/api.js';
import { MailError } from '../lib/errors.js';
import { apply } from '../lib/index.js';
import { fakeRequest, fakeResponse, json, rawRequest } from './helpers.mjs';

const home = await mkdtemp(join(tmpdir(), 'dsh-flash-mail-api-send-audit-'));
process.env.FLASH_MAIL_HOME = home;
const auditFile = join(home, 'data', 'send-audit.json');

after(async () => {
  delete process.env.FLASH_MAIL_HOME;
  await rm(home, { recursive: true, force: true });
});

let failSend = false;
const sendCalls = [];
const auditSnapshots = [];
const fakeMail = {
  async sendMessage(account, payload) {
    sendCalls.push({ account: { id: account.id, email: account.email }, payload });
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
      messageId: '<api-audit@example.com>',
    };
  },
  clearMessageCache() {},
  async closeConnections() {},
};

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

await call('POST', '/dsh-flash-mail/api/setup/save', {
  email: 'me@example.com',
  provider: 'gmail',
  password: 'gmail-app-password',
});
const accountId = json((await call('GET', '/dsh-flash-mail/api/setup')).body).account.id;

test('GET /api/send-audit lists newest-first audit rows with limit handling and no secrets', async () => {
  const initial = await call('GET', '/dsh-flash-mail/api/send-audit');
  assert.equal(initial.statusCode, 200);
  assert.deepEqual(json(initial.body), { ok: true, entries: [] });

  const direct = await call('POST', '/dsh-flash-mail/api/send', {
    to: 'a@example.com',
    cc: 'b@example.com',
    bcc: 'c@example.com',
    subject: 'API audit',
    text: 'API_BODY_SECRET',
    html: '<p>API_HTML_SECRET</p>',
  });
  assert.equal(direct.statusCode, 200);
  assert.equal(auditSnapshots.length, 1);
  assert.equal(auditSnapshots[0].status, 'sending', 'audit row persisted as sending before transport');
  let listed = json((await call('GET', '/dsh-flash-mail/api/send-audit')).body);
  assert.equal(listed.ok, true);
  assert.equal(listed.entries.length, 1);
  const first = listed.entries[0];
  assert.equal(first.source, 'direct');
  assert.equal(first.status, 'sent');
  assert.equal(first.accountId, accountId);
  assert.equal(first.accountEmail, 'me@example.com');
  assert.deepEqual(first.to, ['a@example.com']);
  assert.deepEqual(first.cc, ['b@example.com']);
  assert.deepEqual(first.bcc, ['c@example.com']);
  assert.equal(first.subject, 'API audit');
  assert.equal(first.messageId, '<api-audit@example.com>');
  assert.equal(first.accepted, 3);
  assert.equal(first.error, '');
  assert.ok(first.startedAt && first.finishedAt);

  const secondSend = await call('POST', '/dsh-flash-mail/api/send', {
    to: 'second@example.com',
    subject: 'Second',
    text: 'SECOND_BODY_SECRET',
  });
  assert.equal(secondSend.statusCode, 200);
  listed = json((await call('GET', '/dsh-flash-mail/api/send-audit')).body);
  assert.deepEqual(listed.entries.map((entry) => entry.subject), ['Second', 'API audit']);
  const limited = json((await call('GET', '/dsh-flash-mail/api/send-audit?limit=1')).body);
  assert.deepEqual(limited.entries.map((entry) => entry.subject), ['Second']);
  const zeroLimit = json((await call('GET', '/dsh-flash-mail/api/send-audit?limit=0')).body);
  assert.equal(zeroLimit.entries.length, 1, 'limit is clamped to at least 1');
  const badLimit = json((await call('GET', '/dsh-flash-mail/api/send-audit?limit=abc')).body);
  assert.equal(badLimit.entries.length, 2, 'an invalid limit falls back to the default');
  const hugeLimit = json((await call('GET', '/dsh-flash-mail/api/send-audit?limit=99999')).body);
  assert.equal(hugeLimit.entries.length, 2);

  failSend = true;
  const failedSend = await call('POST', '/dsh-flash-mail/api/send', {
    to: 'fail@example.com',
    subject: 'Fail',
    text: 'FAIL_BODY_SECRET',
  });
  assert.equal(failedSend.statusCode, 502);
  assert.equal(json(failedSend.body).error.code, 'SMTP_ERROR');
  failSend = false;
  listed = json((await call('GET', '/dsh-flash-mail/api/send-audit')).body);
  assert.equal(listed.entries.length, 3);
  assert.equal(listed.entries[0].status, 'failed');
  assert.match(listed.entries[0].error, /smtp down/);
  assert.equal(listed.entries[0].messageId, '');

  const draft = json(
    (
      await call('POST', '/dsh-flash-mail/api/drafts/save', {
        to: 'draft@example.com',
        subject: 'Draft API',
        text: 'DRAFT_API_SECRET',
        inReplyTo: '<api-draft@example.com>',
      })
    ).body,
  ).draft;
  const attached = await upload(
    `/dsh-flash-mail/api/drafts/upload?id=${draft.id}&name=api.txt`,
    Buffer.from('DRAFT_ATTACH_SECRET'),
    { 'content-type': 'text/plain' },
  );
  assert.equal(attached.statusCode, 200);
  const draftSend = await call('POST', '/dsh-flash-mail/api/drafts/send', { id: draft.id });
  assert.equal(draftSend.statusCode, 200);
  listed = json((await call('GET', '/dsh-flash-mail/api/send-audit')).body);
  assert.equal(listed.entries.length, 4);
  const newest = listed.entries[0];
  assert.equal(newest.source, 'draft');
  assert.equal(newest.status, 'sent');
  assert.equal(newest.subject, 'Draft API');
  assert.equal(newest.inReplyTo, '<api-draft@example.com>');
  assert.deepEqual(newest.attachments, [
    { name: 'api.txt', contentType: 'text/plain', size: 'DRAFT_ATTACH_SECRET'.length },
  ]);

  const raw = await readFile(auditFile, 'utf8');
  for (const secret of [
    'API_BODY_SECRET',
    'API_HTML_SECRET',
    'SECOND_BODY_SECRET',
    'FAIL_BODY_SECRET',
    'DRAFT_API_SECRET',
    'DRAFT_ATTACH_SECRET',
    'gmail-app-password',
  ]) {
    assert.equal(raw.includes(secret), false, `audit file must not contain ${secret}`);
  }

  const wrongMethod = await call('POST', '/dsh-flash-mail/api/send-audit');
  assert.equal(wrongMethod.statusCode, 405);
  assert.equal(json(wrongMethod.body).error.code, 'METHOD_NOT_ALLOWED');
  assert.equal(sendCalls.length, 4, 'four transport attempts, four audit rows');
});

test('the send-audit route stays behind the /api auth policy', () => {
  const routes = [];
  const ctx = {
    effect(callback) {
      return callback();
    },
    inject(names, callback) {
      if (names.includes('systemPrompt')) {
        callback({
          effect: (fn) => fn(),
          systemPrompt: {
            context() {
              return () => {};
            },
          },
        });
      }
      if (names.includes('shellEnv')) {
        callback({
          effect: (fn) => fn(),
          shellEnv: {
            register() {
              return () => {};
            },
          },
        });
      }
    },
    webServer: {
      register(options) {
        routes.push(options);
        return () => {};
      },
    },
  };
  apply(ctx);
  assert.equal(routes.length, 1);
  const route = routes[0];
  assert.equal(route.auth({ url: new URL('http://localhost/dsh-flash-mail/api/send-audit') }), 'required');
  assert.equal(route.auth({ url: new URL('http://localhost/dsh-flash-mail/panel/') }), 'anonymous');
});
