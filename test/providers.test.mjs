// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PROVIDERS, inferProvider, listProviders } from '../lib/providers.js';

test('built-in providers include the requested mainstream mailboxes', () => {
  const providers = Object.fromEntries(listProviders().map((item) => [item.id, item]));
  assert.deepEqual(providers.gmail.imap, { host: 'imap.gmail.com', port: 993, secure: true });
  assert.deepEqual(providers.gmail.smtp, { host: 'smtp.gmail.com', port: 465, secure: true });
  assert.deepEqual(providers.qq.imap, { host: 'imap.qq.com', port: 993, secure: true });
  assert.deepEqual(providers.qq.smtp, { host: 'smtp.qq.com', port: 465, secure: true });
  assert.deepEqual(providers['163'].imap, { host: 'imap.163.com', port: 993, secure: true });
  assert.deepEqual(providers['163'].smtp, { host: 'smtp.163.com', port: 465, secure: true });
  assert.equal(providers.outlook.smtp.port, 587);
  assert.equal(providers.outlook.smtp.secure, false);
  assert.equal(providers.custom.imap, null);
  assert.equal(providers.exchange.kind, 'ews');
  assert.equal(providers.gmail.kind, 'imap');
});

test('email domains select a preset and unknown domains fall back to custom', () => {
  assert.equal(inferProvider('alice@gmail.com'), 'gmail');
  assert.equal(inferProvider('alice@googlemail.com'), 'gmail');
  assert.equal(inferProvider('alice@qq.com'), 'qq');
  assert.equal(inferProvider('alice@foxmail.com'), 'qq');
  assert.equal(inferProvider('alice@163.com'), '163');
  assert.equal(inferProvider('alice@outlook.com'), 'outlook');
  assert.equal(inferProvider('alice@example.com'), 'custom');
  assert.equal(inferProvider(''), 'custom');
  assert.ok(PROVIDERS.custom);
});
