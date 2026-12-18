// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDiskCache } from '../lib/cache.js';

const home = await mkdtemp(join(tmpdir(), 'dsh-exchange-mail-cache-'));
process.env.EXCHANGE_MAIL_HOME = home;

after(async () => {
  delete process.env.EXCHANGE_MAIL_HOME;
  await rm(home, { recursive: true, force: true });
});

async function filesUnder(directory) {
  const files = [];
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch {
    return files;
  }
  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...(await filesUnder(path)));
    else files.push(path);
  }
  return files;
}

test('disk cache encrypts records, exposes metadata, and persists across instances', async () => {
  const cache = createDiskCache();
  const at = Date.now();
  assert.equal(await cache.set('messages', 'acct-1', 'msg-1', { body: 'SUPER_SECRET_BODY' }, { at }), true);

  const cached = await cache.get('messages', 'acct-1', 'msg-1', { ttlMs: 60_000 });
  assert.equal(cached.value.body, 'SUPER_SECRET_BODY');
  assert.equal(cached.at, at);

  const files = await filesUnder(join(home, 'cache'));
  assert.equal(files.length, 1);
  const raw = await readFile(files[0]);
  assert.equal(raw.includes(Buffer.from('SUPER_SECRET_BODY')), false, 'the cache file must not contain plaintext');
  assert.ok(raw.length > 0);
  assert.ok((await stat(join(home, 'cache.key'))).size === 32);

  if (process.platform !== 'win32') {
    assert.equal((await stat(files[0])).mode & 0o777, 0o600);
    assert.equal((await stat(join(home, 'cache.key'))).mode & 0o777, 0o600);
  }

  const reopened = createDiskCache();
  const persisted = await reopened.get('messages', 'acct-1', 'msg-1', { ttlMs: 60_000 });
  assert.equal(persisted.value.body, 'SUPER_SECRET_BODY');
});

test('expired, cleared, and corrupt records miss cleanly', async () => {
  const cache = createDiskCache();
  await cache.set('messages', 'acct-2', 'old', { body: 'old' }, { at: Date.now() - 120_000 });
  assert.equal(await cache.get('messages', 'acct-2', 'old', { ttlMs: 1_000 }), null);

  await cache.set('messages', 'acct-2', 'keep', { body: 'keep' });
  assert.ok(await cache.get('messages', 'acct-2', 'keep'));
  await cache.clearAccount('messages', 'acct-2');
  assert.equal(await cache.get('messages', 'acct-2', 'keep'), null);

  await cache.clearNamespace('messages');
  await cache.set('messages', 'acct-3', 'broken', { body: 'broken' });
  const files = await filesUnder(join(home, 'cache'));
  await writeFile(files[files.length - 1], Buffer.from('not a cache record'));
  assert.equal(await cache.get('messages', 'acct-3', 'broken', { ttlMs: 60_000 }), null);
});
