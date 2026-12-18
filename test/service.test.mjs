// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { ExchangeClient } from '../lib/ews.js';
import { decodeEwsId, encodeEwsId, getMessage, isEws, listMessages, markRead, sendMessage } from '../lib/mail.js';

const original = {
  listMessages: ExchangeClient.prototype.listMessages,
  getMessage: ExchangeClient.prototype.getMessage,
  markRead: ExchangeClient.prototype.markRead,
  sendMessage: ExchangeClient.prototype.sendMessage,
};

after(() => {
  Object.assign(ExchangeClient.prototype, original);
});

const account = {
  id: 'acct-1',
  provider: 'exchange',
  endpoint: 'https://mail.example.com/EWS/Exchange.asmx',
  username: 'alice',
  password: 'secret',
  domain: 'EXAMPLE',
};

test('EWS ids are bound to their account and unwrapped before reaching the client', async () => {
  let seen = '';
  ExchangeClient.prototype.listMessages = async function fakeList() {
    return { items: [{ id: 'raw-1', subject: 'Hello' }], total: 1, offset: 0, limit: 30 };
  };
  ExchangeClient.prototype.getMessage = async function fakeGet(rawId) {
    seen = rawId;
    return { id: rawId, subject: 'Hello', bodyType: 'TEXT', body: 'Body', attachments: [] };
  };
  ExchangeClient.prototype.markRead = async function fakeMark(rawId) {
    seen = rawId;
    return true;
  };

  const list = await listMessages(account, { folder: 'inbox' });
  const id = list.items[0].id;
  assert.match(id, /^ews:/);
  assert.equal(decodeEwsId(account, id), 'raw-1');

  const message = await getMessage(account, id);
  assert.equal(seen, 'raw-1');
  assert.equal(message.id, id);
  await markRead(account, id, true);
  assert.equal(seen, 'raw-1');
  await assert.rejects(
    () => getMessage({ ...account, id: 'acct-2' }, id),
    (error) => error.code === 'MESSAGE_NOT_FOUND',
  );
  await assert.rejects(() => getMessage(account, 'not-a-wrapped-id'), (error) => error.code === 'MAIL_INVALID');
});

test('EWS send reports accepted recipients and dispatch picks the protocol by account kind', async () => {
  ExchangeClient.prototype.sendMessage = async function fakeSend(payload) {
    assert.deepEqual(payload.to, ['a@example.com']);
    return true;
  };
  const result = await sendMessage(account, { to: ['a@example.com'], subject: 'Hi', text: 'Hello' });
  assert.equal(result.accepted, 1);
  assert.equal(isEws(account), true);
  assert.equal(isEws({ provider: 'gmail' }), false);
  assert.equal(typeof encodeEwsId('a', 'b'), 'string');
});
