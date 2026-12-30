// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as config from '../lib/config.js';
import * as mail from '../lib/mail.js';
import { createMailService } from '../lib/service.js';

const home = await mkdtemp(join(tmpdir(), 'dsh-flash-mail-folders-'));
process.env.FLASH_MAIL_HOME = home;

after(async () => {
  delete process.env.FLASH_MAIL_HOME;
  await rm(home, { recursive: true, force: true });
});

await config.saveAccount({ email: 'me@example.com', provider: 'gmail', password: 'app-password' });
const accountInfo = await config.loadConfig();
const meId = accountInfo.accounts.find((account) => account.email === 'me@example.com').id;

const calls = [];
let listCalls = 0;
const fakeMail = {
  async listFolders(account) {
    calls.push(['listFolders', account.email]);
    return {
      folders: [
        { path: 'INBOX', name: 'INBOX', delimiter: '/', specialUse: '', protected: true },
        { path: 'Archive', name: 'Archive', delimiter: '/', specialUse: '', protected: false },
      ],
      delimiter: '/',
    };
  },
  async createFolder(account, options) {
    calls.push(['createFolder', account.email, options]);
    return { path: 'Archive/New', name: 'New', delimiter: '/', specialUse: '', protected: false, parent: 'Archive' };
  },
  async renameFolder(account, options) {
    calls.push(['renameFolder', account.email, options]);
    return {
      path: 'Archive/Renamed',
      name: 'Renamed',
      delimiter: '/',
      specialUse: '',
      protected: false,
      parent: 'Archive',
    };
  },
  async deleteFolder(account, options) {
    calls.push(['deleteFolder', account.email, options]);
    return { removed: true };
  },
  async emptyFolder(account, options) {
    calls.push(['emptyFolder', account.email, options]);
    return { emptied: 4 };
  },
  async listMessages(account, options) {
    listCalls += 1;
    calls.push(['listMessages', account.email, options]);
    return { items: [], total: 0, offset: options.offset ?? 0, limit: options.limit ?? 30, folder: options.folder };
  },
  clearMessageCache() {},
  async closeConnections() {},
};

test('folder service methods resolve the account and forward validated arguments', async () => {
  calls.length = 0;
  const service = createMailService({ mail: fakeMail, cache: false });

  const listed = await service.listFolders();
  assert.equal(listed.delimiter, '/');
  assert.equal(listed.folders[0].path, 'INBOX');
  assert.deepEqual(calls[0], ['listFolders', 'me@example.com']);
  await service.listFolders({ account: 'me@example.com' });
  assert.deepEqual(calls[1], ['listFolders', 'me@example.com']);
  await assert.rejects(() => service.listFolders({ account: 'nobody@example.com' }), (error) => error.code === 'ACCOUNT_NOT_FOUND');

  const created = await service.createFolder({ name: ' New ', parent: ' Archive ' });
  assert.equal(created.path, 'Archive/New');
  assert.deepEqual(calls.findLast((call) => call[0] === 'createFolder'), ['createFolder', 'me@example.com', { name: 'New', parent: 'Archive' }]);
  await assert.rejects(() => service.createFolder({ name: '' }), (error) => error.code === 'MAIL_INVALID' && error.status === 400);
  await assert.rejects(() => service.createFolder({ name: 'a/b' }), (error) => error.code === 'MAIL_INVALID');
  await assert.rejects(() => service.createFolder({ name: 'a\\b' }), (error) => error.code === 'MAIL_INVALID');
  await assert.rejects(() => service.createFolder({ name: 'x'.repeat(101) }), (error) => error.code === 'MAIL_INVALID');
  await assert.rejects(() => service.createFolder({ name: 'line\nbreak' }), (error) => error.code === 'MAIL_INVALID');
  await assert.rejects(() => service.createFolder({ name: 'ok', parent: 'bad\nparent' }), (error) => error.code === 'MAIL_INVALID');
  await assert.rejects(() => service.createFolder({ name: 'ok', parent: 'x'.repeat(501) }), (error) => error.code === 'MAIL_INVALID');

  await service.renameFolder({ path: ' Archive/Old ', newName: ' New ' });
  assert.deepEqual(calls.findLast((call) => call[0] === 'renameFolder'), [
    'renameFolder',
    'me@example.com',
    { path: 'Archive/Old', newName: 'New' },
  ]);
  await assert.rejects(() => service.renameFolder({ path: '', newName: 'New' }), (error) => error.code === 'MAIL_INVALID');
  await assert.rejects(() => service.renameFolder({ path: 'Archive/Old', newName: '' }), (error) => error.code === 'MAIL_INVALID');
  await assert.rejects(() => service.renameFolder({ path: 'Archive/Old', newName: 'a/b' }), (error) => error.code === 'MAIL_INVALID');
  await assert.rejects(() => service.renameFolder({ path: 'a\nb', newName: 'New' }), (error) => error.code === 'MAIL_INVALID');
  await assert.rejects(() => service.renameFolder({ path: 'x'.repeat(501), newName: 'New' }), (error) => error.code === 'MAIL_INVALID');

  const deleted = await service.deleteFolder({ path: 'Archive/Old' });
  assert.deepEqual(deleted, { removed: true });
  assert.deepEqual(calls.findLast((call) => call[0] === 'deleteFolder'), ['deleteFolder', 'me@example.com', { path: 'Archive/Old' }]);
  await assert.rejects(() => service.deleteFolder({}), (error) => error.code === 'MAIL_INVALID' && error.status === 400);
  await assert.rejects(() => service.deleteFolder({ path: 'bad\u0000path' }), (error) => error.code === 'MAIL_INVALID');

  const emptied = await service.emptyFolder({ path: 'Archive' });
  assert.deepEqual(emptied, { emptied: 4 });
  assert.deepEqual(calls.findLast((call) => call[0] === 'emptyFolder'), ['emptyFolder', 'me@example.com', { path: 'Archive' }]);
  await assert.rejects(() => service.emptyFolder({ path: '' }), (error) => error.code === 'MAIL_INVALID');
  await assert.rejects(() => service.emptyFolder({ path: 'x'.repeat(501) }), (error) => error.code === 'MAIL_INVALID');
  assert.equal(meId.length > 0, true);
});

test('listMessages forwards custom folder paths, validates them and keys the cache by folder', async () => {
  calls.length = 0;
  listCalls = 0;
  const uncached = createMailService({ mail: fakeMail, cache: false });
  const custom = await uncached.listMessages({ folder: 'Archive/2026', limit: 5 });
  assert.equal(custom.folder, 'Archive/2026');
  assert.deepEqual(calls.findLast((call) => call[0] === 'listMessages')[2], {
    folder: 'Archive/2026',
    offset: 0,
    limit: 5,
    query: '',
    filter: 'all',
    from: '',
    to: '',
    subject: '',
    body: '',
    text: '',
    attachmentName: '',
    since: '',
    until: '',
    force: false,
  });
  await uncached.listMessages({ folder: '   ' });
  assert.equal(calls.findLast((call) => call[0] === 'listMessages')[2].folder, 'inbox');
  await assert.rejects(
    () => uncached.listMessages({ folder: 'x'.repeat(501) }),
    (error) => error.code === 'MAIL_INVALID' && error.status === 400,
  );
  await assert.rejects(
    () => uncached.listMessages({ folder: 'bad\nfolder' }),
    (error) => error.code === 'MAIL_INVALID' && error.status === 400,
  );

  listCalls = 0;
  const cached = createMailService({ mail: fakeMail });
  await cached.listMessages({ folder: 'Archive/2026' });
  await cached.listMessages({ folder: 'Archive/2026' });
  assert.equal(listCalls, 1, 'a custom folder page is cached by its path');
  await cached.listMessages({ folder: 'Archive/2027' });
  assert.equal(listCalls, 2, 'different custom folder paths never share a cache entry');
  await cached.createFolder({ name: 'New', parent: 'Archive' });
  await cached.listMessages({ folder: 'Archive/2026' });
  assert.equal(listCalls, 3, 'folder mutations invalidate the account list cache');
});

test('EWS folder mutations report MAIL_UNSUPPORTED and unknown folder keys report FOLDER_NOT_FOUND', async () => {
  const ewsAccount = {
    id: 'ews-1',
    provider: 'exchange',
    kind: 'ews',
    email: 'carol@example.com',
    password: 'exchange-password',
    endpoint: 'https://mail.example.com/EWS/Exchange.asmx',
    username: 'carol',
    domain: 'EXAMPLE',
  };
  for (const method of ['createFolder', 'renameFolder', 'deleteFolder', 'emptyFolder']) {
    await assert.rejects(
      () => mail[method](ewsAccount, { name: 'X', path: 'Archive', newName: 'Y' }),
      (error) => error.code === 'MAIL_UNSUPPORTED' && error.status === 400 && /Exchange \(EWS\) 暂不支持文件夹管理/.test(error.message),
      method,
    );
  }
  await assert.rejects(
    () => mail.listMessages(ewsAccount, { folder: 'Archive/2026' }),
    (error) => error.code === 'FOLDER_NOT_FOUND' && error.status === 404,
  );
  await assert.rejects(
    () => mail.listMessages(ewsAccount, { folder: 'Custom' }),
    (error) => error.code === 'FOLDER_NOT_FOUND' && error.status === 404,
  );
});
