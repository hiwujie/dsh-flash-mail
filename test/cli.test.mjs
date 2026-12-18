// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const cli = join(root, 'scripts/mail.mjs');
const home = await mkdtemp(join(tmpdir(), 'dsh-exchange-mail-cli-'));

after(async () => {
  await rm(home, { recursive: true, force: true });
});

function run(args, input) {
  return spawnSync(process.execPath, [cli, ...args], {
    cwd: root,
    encoding: 'utf8',
    input,
    env: {
      ...process.env,
      EXCHANGE_MAIL_HOME: home,
      EXCHANGE_MAIL_PASSWORD: '',
      DSH_LANGUAGE: 'en',
      LANG: 'en_US.UTF-8',
    },
  });
}

test('setup saves an account without printing or accepting a password in argv', async () => {
  const saved = run(
    ['setup', '--email', 'alice@gmail.com', '--provider', 'gmail', '--no-test', '--password-stdin', '--json'],
    'gmail-app-password',
  );
  assert.equal(saved.status, 0, saved.stderr);
  const payload = JSON.parse(saved.stdout);
  assert.equal(payload.ok, true);
  assert.equal(payload.account.email, 'alice@gmail.com');
  assert.equal(payload.account.providerLabel, 'Gmail');
  assert.equal('password' in payload.account, false);
  assert.equal(saved.stdout.includes('gmail-app-password'), false);
  if (process.platform !== 'win32') {
    assert.equal((await stat(join(home, 'config.json'))).mode & 0o777, 0o600);
  }

  const forbidden = run(['setup', '--email', 'alice@gmail.com', '--provider', 'gmail', '--no-test', '--password', 'secret', '--json'], '');
  assert.equal(forbidden.status, 1);
  assert.equal(JSON.parse(forbidden.stderr).error.code, 'INVALID_CONFIG');
});

test('multiple accounts, accounts and use keep the active account explicit', () => {
  const second = run(
    ['setup', '--email', 'bob@qq.com', '--provider', 'qq', '--no-test', '--password-stdin', '--json'],
    'qq-auth-code',
  );
  assert.equal(second.status, 0, second.stderr);
  const secondPayload = JSON.parse(second.stdout);
  assert.equal(secondPayload.account.email, 'bob@qq.com');

  const accounts = run(['accounts', '--json']);
  assert.equal(accounts.status, 0, accounts.stderr);
  const list = JSON.parse(accounts.stdout);
  assert.equal(list.accounts.length, 2);
  assert.equal(list.account.email, 'bob@qq.com');
  assert.equal(list.accounts.some((account) => account.email === 'alice@gmail.com'), true);

  const switched = run(['use', 'alice@gmail.com', '--json']);
  assert.equal(switched.status, 0, switched.stderr);
  assert.equal(JSON.parse(switched.stdout).account.email, 'alice@gmail.com');

  const configured = run(['config', '--json']);
  const config = JSON.parse(configured.stdout);
  assert.equal(config.account.email, 'alice@gmail.com');
  assert.equal(config.accounts.length, 2);
  assert.equal(configured.stdout.includes('gmail-app-password'), false);
  assert.equal(configured.stdout.includes('qq-auth-code'), false);
  assert.equal(config.accounts.find((account) => account.email === 'alice@gmail.com').imapHost, 'imap.gmail.com');
});

test('setup --reset removes only the active mailbox', () => {
  const reset = run(['setup', '--reset', '--json']);
  assert.equal(reset.status, 0, reset.stderr);
  assert.equal(JSON.parse(reset.stdout).cleared, true);

  const accounts = JSON.parse(run(['accounts', '--json']).stdout);
  assert.equal(accounts.accounts.length, 1);
  assert.equal(accounts.account.email, 'bob@qq.com');
});


test('the CLI sets up an Exchange account with EWS fields', () => {
  const saved = run(
    [
      'setup',
      '--email', 'carol@example.com',
      '--provider', 'exchange',
      '--endpoint', 'https://mail.example.com/EWS/Exchange.asmx',
      '--username', 'carol',
      '--domain', 'EXAMPLE',
      '--no-test',
      '--password-stdin',
      '--json',
    ],
    'exchange-password',
  );
  assert.equal(saved.status, 0, saved.stderr);
  const payload = JSON.parse(saved.stdout);
  assert.equal(payload.account.provider, 'exchange');
  assert.equal(payload.account.kind, 'ews');
  assert.equal(payload.account.endpoint, 'https://mail.example.com/EWS/Exchange.asmx');
  assert.equal(payload.account.hasPassword, true);
  assert.equal(saved.stdout.includes('exchange-password'), false);
  const accounts = JSON.parse(run(['accounts', '--json']).stdout);
  assert.equal(accounts.accounts.length, 2);
});
