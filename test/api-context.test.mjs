// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAgentContext } from '../lib/agent-context.js';
import { createApiHandler } from '../lib/api.js';
import { buildMailTools } from '../lib/tools.js';
import { fakeRequest, fakeResponse, json } from './helpers.mjs';

const home = await mkdtemp(join(tmpdir(), 'dsh-flash-mail-api-context-'));
process.env.FLASH_MAIL_HOME = home;

after(async () => {
  delete process.env.FLASH_MAIL_HOME;
  await rm(home, { recursive: true, force: true });
});

const fakeMail = {
  clearMessageCache() {},
  async closeConnections() {},
};

const agentContext = createAgentContext();
const handler = createApiHandler({ prefix: '/dsh-flash-mail', mail: fakeMail, agentContext });
const mailCurrent = new Map(
  buildMailTools({ service: {}, approval: null, context: agentContext }).map((tool) => [tool.name, tool]),
).get('mail_current');

async function call(method, url, body) {
  const response = fakeResponse();
  await handler(fakeRequest(method, url, body), response);
  return response;
}

test('POST /api/agent-context stores the panel selection for mail_current', async () => {
  const saved = await call('POST', '/dsh-flash-mail/api/agent-context', {
    sessionId: 'session-1',
    accountId: 'acct-1',
    folder: 'inbox',
    messageId: 'msg-1',
    subject: 'Hello',
    fromAddr: 'alice@example.com',
    date: '2026-12-22T00:00:00Z',
  });
  assert.equal(saved.statusCode, 200);
  assert.deepEqual(json(saved.body), { ok: true, active: true });
  assert.deepEqual(agentContext.get('session-1'), {
    accountId: 'acct-1',
    folder: 'inbox',
    messageId: 'msg-1',
    subject: 'Hello',
    fromAddr: 'alice@example.com',
    date: '2026-12-22T00:00:00Z',
  });

  const current = await mailCurrent.execute({}, { session: { id: 'session-1' } });
  assert.equal(current.available, true);
  assert.equal(current.hasSelection, true);
  assert.equal(current.accountId, 'acct-1');
  assert.equal(current.folder, 'inbox');
  assert.equal(current.messageId, 'msg-1');
  assert.equal(current.subject, 'Hello');
  assert.equal(current.fromAddr, 'alice@example.com');
  assert.equal(current.date, '2026-12-22T00:00:00Z');

  const otherSession = await mailCurrent.execute({}, { session: { id: 'session-2' } });
  assert.equal(otherSession.hasSelection, false);
});

test('POST /api/agent-context clears on an empty messageId, caps lengths and requires a sessionId', async () => {
  const truncated = await call('POST', '/dsh-flash-mail/api/agent-context', {
    sessionId: 'session-3',
    messageId: 'm',
    subject: 's'.repeat(800),
    fromAddr: 'a'.repeat(500),
    date: 'd'.repeat(200),
  });
  assert.equal(truncated.statusCode, 200);
  assert.equal(json(truncated.body).active, true);
  const stored = agentContext.get('session-3');
  assert.equal(stored.subject.length, 500);
  assert.equal(stored.fromAddr.length, 320);
  assert.equal(stored.date.length, 100);

  const cleared = await call('POST', '/dsh-flash-mail/api/agent-context', { sessionId: 'session-3', messageId: '' });
  assert.equal(cleared.statusCode, 200);
  assert.deepEqual(json(cleared.body), { ok: true, active: false });
  assert.equal(agentContext.get('session-3'), null);
  const afterClear = await mailCurrent.execute({}, { session: { id: 'session-3' } });
  assert.equal(afterClear.hasSelection, false);

  const missingSession = await call('POST', '/dsh-flash-mail/api/agent-context', { messageId: 'msg-1' });
  assert.equal(missingSession.statusCode, 400);
  assert.equal(json(missingSession.body).error.code, 'MAIL_INVALID');
  const blankSession = await call('POST', '/dsh-flash-mail/api/agent-context', { sessionId: '   ', messageId: 'msg-1' });
  assert.equal(blankSession.statusCode, 400);
  assert.equal(json(blankSession.body).error.code, 'MAIL_INVALID');

  const wrongMethod = await call('GET', '/dsh-flash-mail/api/agent-context');
  assert.equal(wrongMethod.statusCode, 405);
  assert.equal(json(wrongMethod.body).error.code, 'METHOD_NOT_ALLOWED');
});

test('the agent context store is bounded to the most recent sessions', () => {
  const store = createAgentContext({ max: 2 });
  store.update({ sessionId: 'a', messageId: 'm1' });
  store.update({ sessionId: 'b', messageId: 'm2' });
  store.update({ sessionId: 'c', messageId: 'm3' });
  assert.equal(store.size(), 2);
  assert.equal(store.get('a'), null);
  assert.equal(store.get('b').messageId, 'm2');
  assert.equal(store.get('c').messageId, 'm3');
  store.clear('b');
  assert.equal(store.get('b'), null);
  assert.equal(store.size(), 1);
  assert.throws(() => store.update({ messageId: 'm1' }), (error) => error.code === 'MAIL_INVALID');
});
