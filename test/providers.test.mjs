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

test('expanded presets cover common enterprise and international mailboxes with valid endpoints', () => {
  const providers = Object.fromEntries(listProviders().map((item) => [item.id, item]));
  const expected = {
    exmail: ['imap.exmail.qq.com', 993, 'smtp.exmail.qq.com', 465],
    aliyun: ['imap.aliyun.com', 993, 'smtp.aliyun.com', 465],
    sina: ['imap.sina.com', 993, 'smtp.sina.com', 465],
    sohu: ['imap.sohu.com', 993, 'smtp.sohu.com', 465],
    '139': ['imap.139.com', 993, 'smtp.139.com', 465],
    '189': ['imap.189.cn', 993, 'smtp.189.cn', 465],
    '188': ['imap.188.com', 993, 'smtp.188.com', 465],
    fastmail: ['imap.fastmail.com', 993, 'smtp.fastmail.com', 465],
    zoho: ['imap.zoho.com', 993, 'smtp.zoho.com', 465],
    yandex: ['imap.yandex.com', 993, 'smtp.yandex.com', 465],
    aol: ['imap.aol.com', 993, 'smtp.aol.com', 465],
    gmx: ['imap.gmx.com', 993, 'smtp.gmx.com', 587],
    webde: ['imap.web.de', 993, 'smtp.web.de', 587],
    mailcom: ['imap.mail.com', 993, 'smtp.mail.com', 587],
    mailru: ['imap.mail.ru', 993, 'smtp.mail.ru', 465],
    naver: ['imap.naver.com', 993, 'smtp.naver.com', 465],
    daum: ['imap.daum.net', 993, 'smtp.daum.net', 465],
    titan: ['imap.titan.email', 993, 'smtp.titan.email', 587],
    orange: ['imap.orange.fr', 993, 'smtp.orange.fr', 587],
    tonline: ['secureimap.t-online.de', 993, 'securesmtp.t-online.de', 587],
    seznam: ['imap.seznam.cz', 993, 'smtp.seznam.cz', 587],
    wp: ['imap.wp.pl', 993, 'smtp.wp.pl', 465],
    proton: ['127.0.0.1', 1143, '127.0.0.1', 1025],
  };
  for (const [id, [imapHost, imapPort, smtpHost, smtpPort]] of Object.entries(expected)) {
    assert.ok(providers[id], `preset ${id} exists`);
    assert.equal(providers[id].imap.host, imapHost, id);
    assert.equal(providers[id].imap.port, imapPort, id);
    assert.equal(providers[id].smtp.host, smtpHost, id);
    assert.equal(providers[id].smtp.port, smtpPort, id);
  }
  assert.equal(providers.gmx.smtp.secure, false, '587 presets rely on STARTTLS');
  assert.equal(providers.exmail.smtp.secure, true);
  assert.equal(providers.proton.imap.secure, false);
  assert.equal(Object.keys(providers).length, 33);

  for (const [id, provider] of Object.entries(providers)) {
    if (id === 'exchange' || id === 'custom') continue;
    assert.equal(provider.kind, 'imap', id);
    for (const endpoint of [provider.imap, provider.smtp]) {
      assert.ok(endpoint && endpoint.host && endpoint.host.length > 0, `${id} has a host`);
      assert.ok(Number.isInteger(endpoint.port) && endpoint.port > 0 && endpoint.port <= 65535, `${id} has a valid port`);
      assert.equal(typeof endpoint.secure, 'boolean', `${id} declares implicit TLS or STARTTLS`);
    }
  }

  assert.equal(inferProvider('alice@aliyun.com'), 'aliyun');
  assert.equal(inferProvider('alice@mail.aliyun.com'), 'aliyun', 'subdomains infer the preset');
  assert.equal(inferProvider('alice@139.com'), '139');
  assert.equal(inferProvider('alice@zoho.com'), 'zoho');
  assert.equal(inferProvider('alice@zoho.eu'), 'custom');
  assert.equal(inferProvider('alice@proton.me'), 'proton');
  assert.equal(inferProvider('alice@t-online.de'), 'tonline');
  assert.equal(inferProvider('alice@wp.pl'), 'wp');
});
