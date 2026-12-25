// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as config from '../lib/config.js';
import { createApiHandler } from '../lib/api.js';
import { createMailService } from '../lib/service.js';
import { fakeRequest, fakeResponse, json } from './helpers.mjs';

const home = await mkdtemp(join(tmpdir(), 'dsh-flash-mail-oauth-removal-'));
process.env.FLASH_MAIL_HOME = home;
const configFile = join(home, 'config.json');
const tokenFile = join(home, 'data', 'oauth-tokens.json');

after(async () => {
  delete process.env.FLASH_MAIL_HOME;
  await rm(home, { recursive: true, force: true });
});

test('removed OAuth module and routes are unavailable', async () => {
  await assert.rejects(() => import('../lib/oauth.js'));
  const handler = createApiHandler({
    prefix: '/dsh-flash-mail',
    service: {
      async startOAuth() { throw new Error('removed OAuth route must not reach the service'); },
      async getOAuthStatus() { throw new Error('removed OAuth route must not reach the service'); },
      async cancelOAuth() { throw new Error('removed OAuth route must not reach the service'); },
    },
  });
  for (const [method, path] of [
    ['POST', '/dsh-flash-mail/api/oauth/start'],
    ['GET', '/dsh-flash-mail/api/oauth/status'],
    ['POST', '/dsh-flash-mail/api/oauth/cancel'],
  ]) {
    const response = fakeResponse();
    await handler(fakeRequest(method, path, { account: 'a1' }), response);
    assert.equal(response.statusCode, 404);
    assert.equal(json(response.body).error.code, 'NOT_FOUND');
  }
  const service = createMailService({ cache: false, mail: {} });
  assert.equal(Object.hasOwn(service, 'startOAuth'), false);
  assert.equal(Object.hasOwn(service, 'getOAuthStatus'), false);
  assert.equal(Object.hasOwn(service, 'cancelOAuth'), false);
});

test('legacy OAuth accounts migrate to an explicit re-setup state and secrets are removed', async () => {
  await mkdir(join(home, 'data'), { recursive: true });
  await writeFile(tokenFile, JSON.stringify({
    version: 1,
    accounts: { 'oauth-account': { refreshToken: 'legacy-refresh-token', accessToken: 'legacy-access-token' } },
  }));
  await writeFile(configFile, JSON.stringify({
    configVersion: 2,
    activeId: 'oauth-account',
    accounts: [
      {
        id: 'oauth-account',
        provider: 'gmail',
        email: 'oauth@example.com',
        password: 'unused-password-from-before',
        authKind: 'oauth2',
        oauthClientId: 'legacy-client-id',
        oauthClientSecret: 'legacy-client-secret',
        imapHost: 'imap.gmail.com',
        imapPort: 993,
        imapSecure: true,
        smtpHost: 'smtp.gmail.com',
        smtpPort: 465,
        smtpSecure: true,
        receiveProtocol: 'imap',
      },
      {
        id: 'password-account',
        provider: '163',
        email: 'password@example.com',
        password: 'mail-auth-code',
        receiveProtocol: 'imap',
        imapHost: 'imap.163.com',
        imapPort: 993,
        smtpHost: 'smtp.163.com',
        smtpPort: 465,
      },
    ],
  }));

  const loaded = await config.loadConfig();
  assert.equal(loaded.active.id, 'oauth-account');
  assert.equal(loaded.active.email, 'oauth@example.com');
  assert.equal(loaded.active.configured, false);
  assert.equal(loaded.active.removedAuth, 'oauth2');
  assert.equal(loaded.active.password, '');
  assert.match(loaded.active.problems.join(' '), /OAuth2 登录已移除/);
  const info = config.publicAccount(loaded.active, loaded.activeId);
  assert.equal(info.removedAuth, 'oauth2');
  assert.equal(info.configured, false);
  assert.equal(Object.hasOwn(info, 'oauthClientId'), false);
  assert.equal(Object.hasOwn(info, 'oauthClientSecret'), false);
  assert.equal(JSON.stringify(info).includes('legacy-client-secret'), false);

  const rawAfter = await readFile(configFile, 'utf8');
  const raw = JSON.parse(rawAfter);
  const storedOAuth = raw.accounts.find((account) => account.id === 'oauth-account');
  assert.equal(raw.configVersion, 3);
  assert.equal(storedOAuth.removedAuth, 'oauth2');
  assert.equal(storedOAuth.password, '');
  for (const key of ['authKind', 'oauthClientId', 'oauthClientSecret', 'oauth']) {
    assert.equal(Object.hasOwn(storedOAuth, key), false, key);
  }
  assert.equal(rawAfter.includes('legacy-client-id'), false);
  assert.equal(rawAfter.includes('legacy-client-secret'), false);
  assert.equal(rawAfter.includes('unused-password-from-before'), false);
  const storedPassword = raw.accounts.find((account) => account.id === 'password-account');
  assert.equal(storedPassword.password, 'mail-auth-code');
  assert.equal(loaded.accounts.find((account) => account.id === 'password-account').configured, true);
  await assert.rejects(() => stat(tokenFile), { code: 'ENOENT' });

  // A second load is stable and keeps the account visible for re-setup.
  const again = await config.loadConfig();
  assert.equal(again.accounts.find((account) => account.id === 'oauth-account').configured, false);
  assert.equal(again.accounts.find((account) => account.id === 'oauth-account').removedAuth, 'oauth2');

  const saved = await config.saveAccount({
    id: 'oauth-account',
    provider: 'gmail',
    email: 'oauth@example.com',
    password: 'new-app-password',
    receiveProtocol: 'imap',
  });
  const updated = saved.accounts.find((account) => account.id === 'oauth-account');
  assert.equal(updated.configured, true);
  assert.equal(updated.removedAuth, undefined);
  assert.equal(updated.password, 'new-app-password');
  const stored = JSON.parse(await readFile(configFile, 'utf8')).accounts.find((account) => account.id === 'oauth-account');
  assert.equal(stored.password, 'new-app-password');
  assert.equal(Object.hasOwn(stored, 'removedAuth'), false);
  assert.equal(Object.hasOwn(stored, 'authKind'), false);
});
