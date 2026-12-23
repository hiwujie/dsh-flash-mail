// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin
// Modified 2026-12-23: per-mailbox DSH workspace directory and API coverage.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as config from '../lib/config.js';
import { createMailService } from '../lib/service.js';
import { createApiHandler } from '../lib/api.js';
import { mailboxWorkspaceFolder } from '../lib/workspace.js';
import { fakeRequest, fakeResponse, json } from './helpers.mjs';

const home = await mkdtemp(join(tmpdir(), 'dsh-flash-mail-workspace-'));
process.env.FLASH_MAIL_HOME = home;
test.after(async () => {
  delete process.env.FLASH_MAIL_HOME;
  await rm(home, { recursive: true, force: true });
});

test('mailbox workspace is a safe directory titled by the mailbox address and exposed by the API', async () => {
  assert.equal(mailboxWorkspaceFolder({ email: 'littlebed@163.com' }), 'littlebed@163.com');
  const unsafe = mailboxWorkspaceFolder({ email: '../../evil@example.com' });
  assert.equal(/[\\/]/.test(unsafe), false);
  assert.equal(unsafe.includes('..'), true); // dots are harmless inside a single leaf; no separator survives

  const saved = await config.saveAccount({ provider: '163', email: 'workspace@163.com', password: 'auth-code' }, { activate: false });
  const account = saved.accounts.find((entry) => entry.email === 'workspace@163.com');
  const service = createMailService({ cache: false, mail: {} });
  const result = await service.mailboxWorkspace({ account: account.id });
  assert.equal(result.workspace.accountId, account.id);
  assert.equal(result.workspace.title, 'workspace@163.com');
  assert.equal(result.workspace.folder, 'workspace@163.com');
  assert.equal(result.workspace.path, join(home, 'workspaces', 'workspace@163.com'));
  assert.equal((await stat(result.workspace.path)).isDirectory(), true);
  assert.equal((await stat(join(home, 'workspaces'))).isDirectory(), true);

  const handler = createApiHandler({ prefix: '/dsh-flash-mail', service });
  const response = fakeResponse();
  await handler(fakeRequest('GET', `/dsh-flash-mail/api/workspace?account=${encodeURIComponent(account.id)}`), response);
  assert.equal(response.statusCode, 200);
  const body = json(response.body);
  assert.equal(body.ok, true);
  assert.equal(body.workspace.title, 'workspace@163.com');
  assert.equal(body.workspace.path, result.workspace.path);

  const wrongMethod = fakeResponse();
  await handler(fakeRequest('POST', '/dsh-flash-mail/api/workspace', {}), wrongMethod);
  assert.equal(wrongMethod.statusCode, 405);
});
