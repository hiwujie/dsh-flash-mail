// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  getSettings,
  listContacts,
  normalizeContactEmail,
  normalizeUnreadPollMinutes,
  observeContacts,
  removeContact,
  saveContact,
  unreadCacheTtlMs,
  updateSettings,
} from '../lib/contacts.js';
import { UNREAD_TTL, unreadCacheTtlMs as serviceUnreadCacheTtlMs } from '../lib/service.js';

const home = await mkdtemp(join(tmpdir(), 'dsh-flash-mail-contacts-'));
process.env.FLASH_MAIL_HOME = home;

after(async () => {
  delete process.env.FLASH_MAIL_HOME;
  await rm(home, { recursive: true, force: true });
});

test('addresses are normalized and invalid or own addresses are skipped', async () => {
  assert.equal(normalizeContactEmail(' Alice@Example.COM '), 'alice@example.com');
  assert.equal(normalizeContactEmail('not-an-address'), '');
  assert.equal(normalizeContactEmail('a@example.com\r\nBcc: x@example.com'), '');

  const result = await observeContacts(
    [
      { name: 'Alice', email: 'Alice@Example.com' },
      { name: 'Alice again', email: 'alice@example.com' },
      { name: 'Me', email: 'me@example.com' },
      { name: 'Broken', email: 'nope' },
    ],
    { self: ['me@example.com'], now: '2026-12-21T10:00:00.000Z' },
  );
  assert.deepEqual(result, { added: 1, updated: 0 });
  const { contacts } = await listContacts();
  assert.equal(contacts.length, 1);
  assert.equal(contacts[0].email, 'alice@example.com');
  assert.equal(contacts[0].name, 'Alice');
  assert.equal(contacts[0].source, 'auto');
  assert.equal(contacts[0].uses, 1);
  assert.equal(contacts[0].firstSeenAt, '2026-12-21T10:00:00.000Z');
});

test('manual names win over automatic collection and settings toggle stops new rows', async () => {
  const saved = await saveContact({ email: 'ALICE@example.com', name: 'Alice Chen' });
  assert.equal(saved.source, 'manual');
  assert.equal(saved.name, 'Alice Chen');

  await observeContacts([{ name: 'Auto Name', email: 'alice@example.com' }], { now: '2026-12-21T11:00:00.000Z' });
  let alice = (await listContacts({ query: 'alice' })).contacts[0];
  assert.equal(alice.name, 'Alice Chen');
  assert.equal(alice.uses, 2);

  let settings = await getSettings();
  assert.equal(settings.autoCollectContacts, true);
  settings = await updateSettings({ autoCollectContacts: false });
  assert.equal(settings.autoCollectContacts, false);

  const skipped = await observeContacts([{ name: 'Bob', email: 'bob@example.com' }]);
  assert.equal(skipped.skipped, true);
  assert.equal((await listContacts({ query: 'bob' })).contacts.length, 0);

  await updateSettings({ autoCollectContacts: true });
  const auto = await saveContact({ email: 'carol@example.com', name: 'Caroline' });
  assert.equal(auto.source, 'manual');
  await observeContacts([{ name: '', email: 'carol@example.com' }], { now: '2026-12-21T12:00:00.000Z' });
  const carol = (await listContacts({ query: 'carol' })).contacts[0];
  assert.equal(carol.name, 'Caroline');
  assert.equal(carol.source, 'manual');

  const removed = await removeContact(alice.id);
  assert.equal(removed, true);
  assert.equal(await removeContact(alice.id), false);
  const all = await listContacts();
  assert.equal(all.contacts.some((contact) => contact.email === 'alice@example.com'), false);
});

test('settings validation rejects wrong types', async () => {
  await assert.rejects(() => updateSettings({ autoCollectContacts: 'yes' }), (error) => error.code === 'MAIL_INVALID');
  await assert.rejects(() => saveContact({ email: 'bad' }), (error) => error.code === 'MAIL_INVALID');
  await assert.rejects(() => saveContact({ id: 'missing', email: 'x@example.com' }), (error) => error.code === 'CONTACT_NOT_FOUND');
});

test('settings default unreadPollMinutes, accept valid updates and reject invalid values', async () => {
  const defaults = await getSettings();
  assert.equal(defaults.autoCollectContacts, true);
  assert.equal(defaults.unreadPollMinutes, 5);

  const poll = await updateSettings({ unreadPollMinutes: 10 });
  assert.deepEqual(poll, { autoCollectContacts: true, unreadPollMinutes: 10 });
  const both = await updateSettings({ autoCollectContacts: false, unreadPollMinutes: 0 });
  assert.deepEqual(both, { autoCollectContacts: false, unreadPollMinutes: 0 });
  const preserved = await updateSettings({ unreadPollMinutes: 1440 });
  assert.deepEqual(preserved, { autoCollectContacts: false, unreadPollMinutes: 1440 });
  const preservedAgain = await updateSettings({ autoCollectContacts: true });
  assert.deepEqual(preservedAgain, { autoCollectContacts: true, unreadPollMinutes: 1440 });
  assert.deepEqual(await getSettings(), preservedAgain);

  for (const bad of ['10', 1.5, -1, 1441, null, true, undefined, [5], { value: 5 }]) {
    await assert.rejects(
      () => updateSettings({ unreadPollMinutes: bad }),
      (error) => error.code === 'MAIL_INVALID' && error.status === 400,
      JSON.stringify(bad),
    );
  }
  await assert.rejects(
    () => updateSettings({ autoCollectContacts: false, unreadPollMinutes: 1441 }),
    (error) => error.code === 'MAIL_INVALID' && error.status === 400,
  );
  assert.deepEqual(await getSettings(), { autoCollectContacts: true, unreadPollMinutes: 1440 }, 'rejected patches change nothing');

  await updateSettings({ autoCollectContacts: true, unreadPollMinutes: 5 });
});

test('old settings files keep autoCollectContacts and normalize missing or invalid poll values', async () => {
  const file = join(home, 'data', 'settings.json');
  await mkdir(join(home, 'data'), { recursive: true });
  await writeFile(file, JSON.stringify({ version: 1, autoCollectContacts: false }));
  assert.deepEqual(await getSettings(), { autoCollectContacts: false, unreadPollMinutes: 5 });

  const migrated = await updateSettings({ unreadPollMinutes: 30 });
  assert.deepEqual(migrated, { autoCollectContacts: false, unreadPollMinutes: 30 });
  const stored = JSON.parse(await readFile(file, 'utf8'));
  assert.equal(stored.autoCollectContacts, false);
  assert.equal(stored.unreadPollMinutes, 30);

  await writeFile(file, JSON.stringify({ version: 1, autoCollectContacts: false, unreadPollMinutes: 9999 }));
  assert.deepEqual(await getSettings(), { autoCollectContacts: false, unreadPollMinutes: 5 });
  await writeFile(file, JSON.stringify({ version: 1, autoCollectContacts: true, unreadPollMinutes: '10' }));
  assert.deepEqual(await getSettings(), { autoCollectContacts: true, unreadPollMinutes: 5 });
  assert.equal(normalizeUnreadPollMinutes(undefined), 5);
  assert.equal(normalizeUnreadPollMinutes(0), 0);
  assert.equal(normalizeUnreadPollMinutes(1440), 1440);
  assert.equal(normalizeUnreadPollMinutes(1441), 5);

  await updateSettings({ autoCollectContacts: true, unreadPollMinutes: 5 });
});

test('unreadCacheTtlMs derives the unread cache TTL from the configured poll interval', () => {
  assert.equal(UNREAD_TTL, 45000);
  assert.equal(serviceUnreadCacheTtlMs, unreadCacheTtlMs, 'service re-exports the same helper');
  assert.equal(unreadCacheTtlMs(0), 45000);
  assert.equal(unreadCacheTtlMs(1), 55000);
  assert.equal(unreadCacheTtlMs(5), 295000);
  assert.equal(unreadCacheTtlMs(10), 595000);
  assert.equal(unreadCacheTtlMs(1440), 86_395_000);
  assert.equal(unreadCacheTtlMs(1440) <= 24 * 60 * 60 * 1000, true);
  assert.equal(unreadCacheTtlMs(99999), 24 * 60 * 60 * 1000, 'oversized intervals are capped at 24h');
  assert.equal(unreadCacheTtlMs(-5), 45000);
  assert.equal(unreadCacheTtlMs(1.5), 45000);
  assert.equal(unreadCacheTtlMs('not-a-number'), 45000);
  assert.equal(unreadCacheTtlMs(null), 45000);
});

test('pinyin search, offset pagination and manual edits preserve correspondence statistics', async () => {
  await saveContact({ email: 'zhang.xiaoming@example.com', name: '张小明', group: '财务' });
  await saveContact({ email: 'li.si@example.com', name: '李四', company: 'Acme' });
  await saveContact({ email: 'wang.wu@example.com', name: '王五' });

  const byFullPinyin = await listContacts({ query: 'zhangxiaoming' });
  assert.equal(byFullPinyin.contacts[0].email, 'zhang.xiaoming@example.com');
  const byInitials = await listContacts({ query: 'zxm' });
  assert.ok(byInitials.contacts.some((contact) => contact.email === 'zhang.xiaoming@example.com'));
  const byOtherPinyin = await listContacts({ query: 'lisi' });
  assert.ok(byOtherPinyin.contacts.some((contact) => contact.email === 'li.si@example.com'));
  const byChinese = await listContacts({ query: '王五' });
  assert.ok(byChinese.contacts.some((contact) => contact.email === 'wang.wu@example.com'));
  const byInitials2 = await listContacts({ query: 'ww' });
  assert.ok(byInitials2.contacts.some((contact) => contact.email === 'wang.wu@example.com'));

  const firstPage = await listContacts({ limit: 2, offset: 0 });
  assert.equal(firstPage.contacts.length, 2);
  assert.equal(firstPage.offset, 0);
  assert.equal(firstPage.hasMore, true);
  const secondPage = await listContacts({ limit: 2, offset: 2 });
  assert.equal(secondPage.contacts.length, 2);
  assert.equal(secondPage.offset, 2);
  assert.notDeepEqual(
    firstPage.contacts.map((contact) => contact.email),
    secondPage.contacts.map((contact) => contact.email),
  );
  const all = await listContacts({ limit: 5000, offset: 0 });
  assert.equal(all.hasMore, false);
  assert.equal(all.contacts.length, all.total);
  const beyond = await listContacts({ limit: 5, offset: 9999 });
  assert.deepEqual(beyond.contacts, []);
  assert.equal(beyond.hasMore, false);
  assert.equal(beyond.total, all.total);

  await observeContacts([{ name: '张小明', email: 'zhang.xiaoming@example.com' }], { now: '2026-12-27T10:00:00.000Z' });
  await observeContacts([{ name: '', email: 'zhang.xiaoming@example.com' }], { now: '2026-12-27T11:00:00.000Z' });
  const before = (await listContacts({ query: 'zhang.xiaoming' })).contacts[0];
  assert.equal(before.uses, 2);
  assert.equal(before.lastSeenAt, '2026-12-27T11:00:00.000Z');
  const edited = await saveContact({
    email: 'zhang.xiaoming@example.com',
    name: '张小明（财务）',
    group: 'Finance',
    title: 'Manager',
  });
  assert.equal(edited.source, 'manual');
  assert.equal(edited.name, '张小明（财务）');
  assert.equal(edited.group, 'Finance');
  assert.equal(edited.title, 'Manager');
  assert.equal(edited.uses, before.uses, 'a manual edit keeps correspondence count');
  assert.equal(edited.firstSeenAt, before.firstSeenAt);
  assert.equal(edited.lastSeenAt, before.lastSeenAt);
});
