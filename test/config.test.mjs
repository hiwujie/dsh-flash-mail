// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deleteAccount, loadAccount, loadConfig, normalizeAccount, publicAccount, publicConfig, saveAccount, selectAccount, validateAccount } from '../lib/config.js';
import { MailError } from '../lib/errors.js';

const home = await mkdtemp(join(tmpdir(), 'dsh-exchange-mail-config-'));
process.env.EXCHANGE_MAIL_HOME = home;

after(async () => {
  delete process.env.EXCHANGE_MAIL_HOME;
  await rm(home, { recursive: true, force: true });
});

const gmail = {
  email: 'alice@gmail.com',
  provider: 'gmail',
  password: 'gmail-app-password',
};

const qq = {
  email: 'bob@qq.com',
  provider: 'qq',
  password: 'qq-auth-code',
};

test('an empty store reports no active account', async () => {
  const config = await loadConfig();
  assert.equal(config.accounts.length, 0);
  assert.equal(config.active, null);
  assert.equal(config.source, 'none');
});

test('provider presets fill hosts and ports while custom requires them', () => {
  const normalized = normalizeAccount(gmail);
  assert.equal(normalized.imapHost, 'imap.gmail.com');
  assert.equal(normalized.imapPort, 993);
  assert.equal(normalized.smtpHost, 'smtp.gmail.com');
  assert.equal(normalized.smtpPort, 465);
  assert.deepEqual(validateAccount(normalized), []);

  const custom = normalizeAccount({ email: 'alice@example.com', provider: 'custom', password: 'x' });
  assert.deepEqual(validateAccount(custom).sort(), ['IMAP 服务器地址无效', 'SMTP 服务器地址无效'].sort());
  assert.throws(() => normalizeAccount({ ...gmail, provider: 'unknown-provider' }), MailError);
});

test('saving an account stores it with 0600 and never exposes the password', async () => {
  const config = await saveAccount(gmail);
  assert.equal(config.accounts.length, 1);
  assert.equal(config.active.email, 'alice@gmail.com');
  assert.equal(config.active.password, 'gmail-app-password');
  const info = publicAccount(config.active, config.activeId);
  assert.equal(info.hasPassword, true);
  assert.equal('password' in info, false);
  assert.equal(JSON.stringify(publicConfig(config)).includes('gmail-app-password'), false);
  if (process.platform !== 'win32') {
    const file = await stat(join(home, 'config.json'));
    assert.equal(file.mode & 0o777, 0o600);
  }
});

test('a second account can be saved and selected by email', async () => {
  const saved = await saveAccount(qq);
  assert.equal(saved.accounts.length, 2);
  assert.equal(saved.active.email, 'bob@qq.com');
  const selected = await selectAccount('alice@gmail.com');
  assert.equal(selected.active.email, 'alice@gmail.com');
  assert.equal((await loadAccount()).email, 'alice@gmail.com');
});

test('editing without a password keeps the saved one', async () => {
  const current = await loadAccount('alice@gmail.com');
  const updated = await saveAccount({
    id: current.id,
    email: current.email,
    provider: current.provider,
    imapHost: 'imap.gmail.com',
    imapPort: 993,
    smtpHost: 'smtp.gmail.com',
    smtpPort: 465,
    inactive: false,
  });
  const account = updated.accounts.find((item) => item.email === 'alice@gmail.com');
  assert.equal(account.password, 'gmail-app-password');
  assert.equal(updated.accounts.length, 2);
});

test('saving the same email and provider updates instead of duplicating', async () => {
  const saved = await saveAccount({ email: 'bob@qq.com', provider: 'qq', password: 'new-qq-auth-code' });
  assert.equal(saved.accounts.length, 2);
  assert.equal(saved.accounts.find((item) => item.email === 'bob@qq.com').password, 'new-qq-auth-code');
});

test('deleting the active account falls back to the first remaining account', async () => {
  await selectAccount('bob@qq.com');
  const config = await deleteAccount();
  assert.equal(config.accounts.length, 1);
  assert.equal(config.active.email, 'alice@gmail.com');
  await assert.rejects(() => loadAccount('bob@qq.com'), /找不到/);
});


test('legacy single-Exchange config migrates to an account list', async () => {
  const legacyHome = await mkdtemp(join(tmpdir(), 'dsh-exchange-mail-legacy-'));
  const previous = process.env.EXCHANGE_MAIL_HOME;
  process.env.EXCHANGE_MAIL_HOME = legacyHome;
  try {
    const { writeFile } = await import('node:fs/promises');
    await writeFile(
      join(legacyHome, 'config.json'),
      JSON.stringify({
        configVersion: 1,
        endpoint: 'https://mail.example.com/EWS/Exchange.asmx',
        username: 'alice',
        password: 'legacy-password',
        domain: 'EXAMPLE',
        email: 'alice@example.com',
        displayName: 'Alice',
      }),
    );
    const migrated = await loadConfig();
    assert.equal(migrated.accounts.length, 1);
    assert.equal(migrated.active.provider, 'exchange');
    assert.equal(migrated.active.kind, 'ews');
    assert.equal(migrated.active.email, 'alice@example.com');
    assert.equal(migrated.active.endpoint, 'https://mail.example.com/EWS/Exchange.asmx');
    assert.equal(migrated.active.configured, true);
    const raw = JSON.parse(await (await import('node:fs/promises')).readFile(join(legacyHome, 'config.json'), 'utf8'));
    assert.equal(raw.configVersion, 2);
    assert.equal(raw.accounts.length, 1);
    assert.equal(raw.accounts[0].provider, 'exchange');
  } finally {
    process.env.EXCHANGE_MAIL_HOME = previous;
    await rm(legacyHome, { recursive: true, force: true });
  }
});

test('Exchange and IMAP accounts can coexist and switch independently', async () => {
  const mixedHome = await mkdtemp(join(tmpdir(), 'dsh-exchange-mail-mixed-'));
  const previous = process.env.EXCHANGE_MAIL_HOME;
  process.env.EXCHANGE_MAIL_HOME = mixedHome;
  try {
    const exchange = await saveAccount({
      email: 'carol@example.com',
      provider: 'exchange',
      password: 'exchange-password',
      endpoint: 'https://mail.example.com/EWS/Exchange.asmx',
      username: 'carol',
      domain: 'EXAMPLE',
    });
    assert.equal(exchange.active.provider, 'exchange');
    const imap = await saveAccount({ email: 'dave@gmail.com', provider: 'gmail', password: 'app-password' });
    assert.equal(imap.accounts.length, 2);
    assert.equal(imap.active.provider, 'gmail');
    const switched = await selectAccount('carol@example.com');
    assert.equal(switched.active.provider, 'exchange');
    assert.equal(switched.active.endpoint, 'https://mail.example.com/EWS/Exchange.asmx');
  } finally {
    process.env.EXCHANGE_MAIL_HOME = previous;
    await rm(mixedHome, { recursive: true, force: true });
  }
});

test('EXCHANGE_MAIL_* environment variables override the active Exchange account', async () => {
  const envHome = await mkdtemp(join(tmpdir(), 'dsh-exchange-mail-env-'));
  const previous = process.env.EXCHANGE_MAIL_HOME;
  const previousPassword = process.env.EXCHANGE_MAIL_PASSWORD;
  process.env.EXCHANGE_MAIL_HOME = envHome;
  try {
    await saveAccount({
      email: 'alice@example.com',
      provider: 'exchange',
      password: 'file-password',
      endpoint: 'https://file.example.com/EWS/Exchange.asmx',
      username: 'alice',
      domain: 'EXAMPLE',
    });
    process.env.EXCHANGE_MAIL_PASSWORD = 'env-password';
    const account = await loadAccount();
    assert.equal(account.provider, 'exchange');
    assert.equal(account.password, 'env-password');
    assert.equal(account.source, 'environment');
  } finally {
    if (previous === undefined) delete process.env.EXCHANGE_MAIL_HOME;
    else process.env.EXCHANGE_MAIL_HOME = previous;
    if (previousPassword === undefined) delete process.env.EXCHANGE_MAIL_PASSWORD;
    else process.env.EXCHANGE_MAIL_PASSWORD = previousPassword;
    await rm(envHome, { recursive: true, force: true });
  }
});
