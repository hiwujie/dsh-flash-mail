// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApiHandler } from '../lib/api.js';
import { fakeRequest, fakeResponse } from './helpers.mjs';

const home = await mkdtemp(join(tmpdir(), 'dsh-flash-mail-api-static-'));
process.env.FLASH_MAIL_HOME = home;
const stylesheet = fileURLToPath(new URL('../public/mail-react.css', import.meta.url));
const handler = createApiHandler({ prefix: '/dsh-flash-mail' });

after(async () => {
  delete process.env.FLASH_MAIL_HOME;
  await rm(home, { recursive: true, force: true });
});

async function call(method, url) {
  const response = fakeResponse();
  await handler(fakeRequest(method, url), response);
  return response;
}

test('the React panel stylesheet is served as CSS when present', async (t) => {
  if (!existsSync(stylesheet)) {
    t.skip('public/mail-react.css is not present in this working tree yet');
    return;
  }
  const response = await call('GET', '/dsh-flash-mail/panel/mail-react.css');
  assert.equal(response.statusCode, 200);
  assert.equal(response.headers['content-type'], 'text/css; charset=utf-8');
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.equal(response.headers['x-content-type-options'], 'nosniff');
  assert.equal(response.headers['content-security-policy'], undefined);
});
