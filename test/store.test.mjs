// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createJsonStore, dataDirectory } from '../lib/store.js';

const home = await mkdtemp(join(tmpdir(), 'dsh-flash-mail-store-'));
process.env.FLASH_MAIL_HOME = home;

after(async () => {
  delete process.env.FLASH_MAIL_HOME;
  await rm(home, { recursive: true, force: true });
});

test('missing documents read as a fresh copy of the default', async () => {
  const store = createJsonStore({ name: 'missing', defaultValue: () => ({ items: [] }) });
  const first = await store.read();
  assert.deepEqual(first, { items: [] });
  first.items.push('mutated');
  assert.deepEqual(await store.read(), { items: [] });
  assert.equal(store.filePath, join(home, 'data', 'missing.json'));
  assert.equal(dataDirectory(), join(home, 'data'));

  const plain = createJsonStore({ name: 'plain-default', defaultValue: { theme: 'light' } });
  const read = await plain.read();
  read.theme = 'dark';
  assert.deepEqual(await plain.read(), { theme: 'light' });

  const empty = createJsonStore({ name: 'empty-default' });
  assert.equal(await empty.read(), null);
});

test('writes are atomic, pretty-printed JSON with private permissions', async () => {
  const store = createJsonStore({ name: 'settings', defaultValue: () => ({}) });
  const written = { theme: 'dark', nested: { list: [1, 2] } };
  assert.deepEqual(await store.write(written), written);
  assert.deepEqual(await store.read(), written);

  const raw = await readFile(store.filePath, 'utf8');
  assert.match(raw, /\n  "theme": "dark"/);
  assert.equal(raw.endsWith('\n'), true);
  assert.deepEqual(await readdir(join(home, 'data')), ['settings.json']);

  if (process.platform !== 'win32') {
    assert.equal((await stat(join(home, 'data'))).mode & 0o777, 0o700);
    assert.equal((await stat(store.filePath)).mode & 0o777, 0o600);
  }
});

test('corrupt or rejected documents fall back to the default', async () => {
  await mkdir(join(home, 'data'), { recursive: true });
  const target = join(home, 'data', 'corrupt.json');
  const plain = createJsonStore({ name: 'corrupt', defaultValue: () => ({ ok: false }) });
  const strict = createJsonStore({
    name: 'corrupt',
    defaultValue: () => ({ ok: false }),
    validate: (value) => value?.ok === true,
  });

  await writeFile(target, '{not json');
  assert.deepEqual(await plain.read(), { ok: false });
  assert.deepEqual(await strict.read(), { ok: false });

  await writeFile(target, '');
  assert.deepEqual(await plain.read(), { ok: false });

  await writeFile(target, JSON.stringify({ unexpected: true }));
  assert.deepEqual(await plain.read(), { unexpected: true });
  assert.deepEqual(await strict.read(), { ok: false });

  await assert.rejects(() => strict.write({ ok: false }), TypeError);
  assert.deepEqual(await plain.read(), { unexpected: true }, 'a rejected write must leave the file untouched');
});

test('a value that cannot be serialized leaves the stored document untouched', async () => {
  const store = createJsonStore({ name: 'circular', defaultValue: () => ({ keep: true }) });
  await store.write({ keep: true });
  const circular = {};
  circular.self = circular;
  await assert.rejects(() => store.write(circular), TypeError);
  await assert.rejects(() => store.update(() => circular), TypeError);
  assert.deepEqual(await store.read(), { keep: true });

  assert.deepEqual(await store.update(() => ({ keep: false })), { keep: false });
  assert.deepEqual(await store.read(), { keep: false }, 'the queue must keep working after a failed write');
});

test('concurrent updates are serialized within and across store instances', async () => {
  const first = createJsonStore({ name: 'counter', defaultValue: () => ({ count: 0 }) });
  const second = createJsonStore({ name: 'counter', defaultValue: () => ({ count: 0 }) });
  await first.write({ count: 0 });
  const bump = (store) =>
    store.update(async (current) => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      return { count: current.count + 1 };
    });

  await Promise.all([bump(first), bump(second), bump(first), bump(second), bump(first), bump(second)]);
  assert.deepEqual(await first.read(), { count: 6 });
  assert.deepEqual(await second.read(), { count: 6 });

  const entries = await readdir(join(home, 'data'));
  assert.equal(entries.some((entry) => entry.includes('.tmp')), false, 'atomic writes must not leave temporary files');
});

test('update keeps the document when the callback returns undefined and recovers after a thrown error', async () => {
  const store = createJsonStore({ name: 'update', defaultValue: () => ({ count: 0 }) });
  assert.deepEqual(await store.update((current) => ({ count: current.count + 1 })), { count: 1 });
  assert.deepEqual(await store.update(() => undefined), { count: 1 });
  assert.deepEqual(await store.read(), { count: 1 });

  await assert.rejects(() => store.update(() => { throw new Error('boom'); }), /boom/);
  assert.deepEqual(await store.update((current) => ({ count: current.count + 1 })), { count: 2 });
});

test('remove deletes the document and invalid names are rejected', async () => {
  const store = createJsonStore({ name: 'removable', defaultValue: () => 0 });
  await store.write({ any: 1 });
  assert.equal(await store.remove(), true);
  assert.equal(await store.remove(), false);
  assert.equal(await store.read(), 0);

  for (const name of ['', '../escape', 'a/b', 'a\\b', '.hidden', undefined]) {
    assert.throws(() => createJsonStore({ name }), TypeError);
  }
});
