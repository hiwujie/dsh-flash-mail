// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApiHandler } from '../lib/api.js';
import { MailError } from '../lib/errors.js';
import { apply } from '../lib/index.js';
import { fakeRequest, fakeResponse, json } from './helpers.mjs';

const home = await mkdtemp(join(tmpdir(), 'dsh-flash-mail-api-folders-'));
process.env.FLASH_MAIL_HOME = home;

after(async () => {
  delete process.env.FLASH_MAIL_HOME;
  await rm(home, { recursive: true, force: true });
});

const folderCalls = [];
const listCalls = [];
const fakeMail = {
  async listFolders(account) {
    folderCalls.push(['list', account.email]);
    return {
      folders: [
        { path: 'INBOX', name: 'INBOX', delimiter: '/', specialUse: '', protected: true },
        { path: 'Sent', name: 'Sent', delimiter: '/', specialUse: '\\Sent', protected: true },
        { path: 'Archive', name: 'Archive', delimiter: '/', specialUse: '', protected: false },
        { path: 'Archive/2026', name: '2026', delimiter: '/', specialUse: '', protected: false, parent: 'Archive' },
      ],
      delimiter: '/',
    };
  },
  async createFolder(account, options) {
    folderCalls.push(['create', account.email, options]);
    const path = options.parent ? `${options.parent}/${options.name}` : options.name;
    return {
      path,
      name: options.name,
      delimiter: '/',
      specialUse: '',
      protected: false,
      ...(options.parent ? { parent: options.parent } : {}),
    };
  },
  async renameFolder(account, options) {
    folderCalls.push(['rename', account.email, options]);
    if (options.path === 'INBOX') throw new MailError('MAIL_INVALID', '受保护的文件夹不能重命名', { status: 400 });
    if (options.path === 'Missing') throw new MailError('FOLDER_NOT_FOUND', '邮箱中找不到对应的文件夹', { status: 404 });
    const slash = options.path.lastIndexOf('/');
    const parent = slash > 0 ? options.path.slice(0, slash) : '';
    return {
      path: parent ? `${parent}/${options.newName}` : options.newName,
      name: options.newName,
      delimiter: '/',
      specialUse: '',
      protected: false,
      ...(parent ? { parent } : {}),
    };
  },
  async deleteFolder(account, options) {
    folderCalls.push(['delete', account.email, options]);
    if (options.path === 'INBOX') throw new MailError('MAIL_INVALID', '受保护的文件夹不能删除', { status: 400 });
    if (options.path === 'Missing') throw new MailError('FOLDER_NOT_FOUND', '邮箱中找不到对应的文件夹', { status: 404 });
    return { removed: true };
  },
  async emptyFolder(account, options) {
    folderCalls.push(['empty', account.email, options]);
    if (options.path === 'INBOX') throw new MailError('MAIL_INVALID', '受保护的文件夹不能清空', { status: 400 });
    if (options.path === 'Missing') throw new MailError('FOLDER_NOT_FOUND', '邮箱中找不到对应的文件夹', { status: 404 });
    return { emptied: 3 };
  },
  async listMessages(account, options) {
    listCalls.push({ account: account.email, options });
    if (options.folder === 'Missing') throw new MailError('FOLDER_NOT_FOUND', '邮箱中找不到对应的文件夹', { status: 404 });
    return { items: [], total: 0, offset: options.offset ?? 0, limit: options.limit ?? 30, folder: options.folder };
  },
  clearMessageCache() {},
  async closeConnections() {},
};

const handler = createApiHandler({ prefix: '/dsh-flash-mail', mail: fakeMail });

async function call(method, url, body) {
  const response = fakeResponse();
  await handler(fakeRequest(method, url, body), response);
  return response;
}

await call('POST', '/dsh-flash-mail/api/setup/save', {
  email: 'me@example.com',
  provider: 'gmail',
  password: 'gmail-app-password',
});

test('folder routes list/create/rename/delete/empty with the documented shapes', async () => {
  folderCalls.length = 0;
  const listed = await call('GET', '/dsh-flash-mail/api/folders');
  assert.equal(listed.statusCode, 200);
  const listPayload = json(listed.body);
  assert.equal(listPayload.ok, true);
  assert.equal(listPayload.delimiter, '/');
  assert.equal(listPayload.folders.length, 4);
  assert.equal(listPayload.folders[0].path, 'INBOX');
  assert.equal(listPayload.folders[0].protected, true);
  assert.deepEqual(folderCalls[0], ['list', 'me@example.com']);

  const created = await call('POST', '/dsh-flash-mail/api/folders/create', { name: 'New', parent: 'Archive' });
  assert.equal(created.statusCode, 200);
  assert.deepEqual(json(created.body), {
    ok: true,
    folder: { path: 'Archive/New', name: 'New', delimiter: '/', specialUse: '', protected: false, parent: 'Archive' },
  });
  assert.deepEqual(folderCalls.findLast((entry) => entry[0] === 'create'), [
    'create',
    'me@example.com',
    { name: 'New', parent: 'Archive' },
  ]);

  const renamed = await call('POST', '/dsh-flash-mail/api/folders/rename', { path: 'Archive/Old', newName: 'New' });
  assert.equal(renamed.statusCode, 200);
  assert.equal(json(renamed.body).ok, true);
  assert.deepEqual(json(renamed.body).folder, {
    path: 'Archive/New',
    name: 'New',
    delimiter: '/',
    specialUse: '',
    protected: false,
    parent: 'Archive',
  });
  assert.deepEqual(folderCalls.findLast((entry) => entry[0] === 'rename'), [
    'rename',
    'me@example.com',
    { path: 'Archive/Old', newName: 'New' },
  ]);

  const deleted = await call('POST', '/dsh-flash-mail/api/folders/delete', { path: 'Archive/Old' });
  assert.equal(deleted.statusCode, 200);
  assert.deepEqual(json(deleted.body), { ok: true, removed: true });
  assert.deepEqual(folderCalls.findLast((entry) => entry[0] === 'delete'), [
    'delete',
    'me@example.com',
    { path: 'Archive/Old' },
  ]);

  const emptied = await call('POST', '/dsh-flash-mail/api/folders/empty', { path: 'Archive/Old' });
  assert.equal(emptied.statusCode, 200);
  assert.deepEqual(json(emptied.body), { ok: true, emptied: 3 });
  assert.deepEqual(folderCalls.findLast((entry) => entry[0] === 'empty'), [
    'empty',
    'me@example.com',
    { path: 'Archive/Old' },
  ]);

  const scoped = await call('GET', '/dsh-flash-mail/api/folders?account=me%40example.com');
  assert.equal(scoped.statusCode, 200);
  assert.deepEqual(folderCalls.findLast((entry) => entry[0] === 'list'), ['list', 'me@example.com']);
});

test('folder routes validate params and map protected/missing-folder errors', async () => {
  folderCalls.length = 0;
  const invalidCreates = [{}, { name: '' }, { name: '   ' }, { name: 'a/b' }, { name: 'x'.repeat(101) }, { name: 'line\nbreak' }];
  for (const body of invalidCreates) {
    const response = await call('POST', '/dsh-flash-mail/api/folders/create', body);
    assert.equal(response.statusCode, 400, JSON.stringify(body).slice(0, 30));
    assert.equal(json(response.body).error.code, 'MAIL_INVALID');
  }
  const invalidParents = [{ name: 'ok', parent: 'bad\nparent' }, { name: 'ok', parent: 'x'.repeat(501) }];
  for (const body of invalidParents) {
    const response = await call('POST', '/dsh-flash-mail/api/folders/create', body);
    assert.equal(response.statusCode, 400);
    assert.equal(json(response.body).error.code, 'MAIL_INVALID');
  }
  assert.equal(folderCalls.length, 0, 'invalid parameters never reach the transport');

  const invalidRenames = [
    {},
    { path: 'Archive/Old' },
    { path: 'Archive/Old', newName: '' },
    { path: 'Archive/Old', newName: 'bad/name' },
    { path: 'bad\npath', newName: 'New' },
    { path: 'x'.repeat(501), newName: 'New' },
  ];
  for (const body of invalidRenames) {
    const response = await call('POST', '/dsh-flash-mail/api/folders/rename', body);
    assert.equal(response.statusCode, 400, JSON.stringify(body).slice(0, 30));
    assert.equal(json(response.body).error.code, 'MAIL_INVALID');
  }
  assert.equal(folderCalls.length, 0);

  for (const route of ['delete', 'empty']) {
    for (const body of [{}, { path: '' }, { path: '   ' }, { path: 'bad\npath' }, { path: 'x'.repeat(501) }]) {
      const response = await call('POST', `/dsh-flash-mail/api/folders/${route}`, body);
      assert.equal(response.statusCode, 400, `${route} ${JSON.stringify(body).slice(0, 30)}`);
      assert.equal(json(response.body).error.code, 'MAIL_INVALID');
    }
  }
  assert.equal(folderCalls.length, 0);

  const protectedRename = await call('POST', '/dsh-flash-mail/api/folders/rename', { path: 'INBOX', newName: 'X' });
  assert.equal(protectedRename.statusCode, 400);
  assert.equal(json(protectedRename.body).error.code, 'MAIL_INVALID');
  const protectedDelete = await call('POST', '/dsh-flash-mail/api/folders/delete', { path: 'INBOX' });
  assert.equal(protectedDelete.statusCode, 400);
  assert.equal(json(protectedDelete.body).error.code, 'MAIL_INVALID');
  const protectedEmpty = await call('POST', '/dsh-flash-mail/api/folders/empty', { path: 'INBOX' });
  assert.equal(protectedEmpty.statusCode, 400);
  assert.equal(json(protectedEmpty.body).error.code, 'MAIL_INVALID');

  for (const [route, body] of [
    ['rename', { path: 'Missing', newName: 'X' }],
    ['delete', { path: 'Missing' }],
    ['empty', { path: 'Missing' }],
  ]) {
    const response = await call('POST', `/dsh-flash-mail/api/folders/${route}`, body);
    assert.equal(response.statusCode, 404, route);
    assert.equal(json(response.body).error.code, 'FOLDER_NOT_FOUND');
  }

  assert.equal((await call('POST', '/dsh-flash-mail/api/folders')).statusCode, 405);
  assert.equal((await call('GET', '/dsh-flash-mail/api/folders/create')).statusCode, 405);
  assert.equal((await call('GET', '/dsh-flash-mail/api/folders/rename')).statusCode, 405);
  assert.equal((await call('GET', '/dsh-flash-mail/api/folders/delete')).statusCode, 405);
  assert.equal((await call('GET', '/dsh-flash-mail/api/folders/empty')).statusCode, 405);
});

test('GET /api/messages accepts custom folder paths, rejects control chars and truncates long paths', async () => {
  listCalls.length = 0;
  const custom = await call(
    'GET',
    '/dsh-flash-mail/api/messages?folder=Archive%2F2026&filter=unread&limit=5&from=alice%40example.com',
  );
  assert.equal(custom.statusCode, 200);
  assert.equal(json(custom.body).folder, 'Archive/2026');
  const options = listCalls[0].options;
  assert.equal(options.folder, 'Archive/2026');
  assert.equal(options.filter, 'unread');
  assert.equal(options.limit, 5);
  assert.equal(options.from, 'alice@example.com');

  await call('GET', '/dsh-flash-mail/api/messages');
  assert.equal(listCalls.findLast((entry) => entry.options).options.folder, 'inbox', 'missing folder falls back to inbox');

  const before = listCalls.length;
  const control = await call('GET', '/dsh-flash-mail/api/messages?folder=bad%0Afolder');
  assert.equal(control.statusCode, 400);
  assert.equal(json(control.body).error.code, 'MAIL_INVALID');
  assert.equal(listCalls.length, before, 'a control-character folder never reaches the transport');

  const truncated = await call('GET', `/dsh-flash-mail/api/messages?folder=${'a'.repeat(600)}`);
  assert.equal(truncated.statusCode, 200);
  assert.equal(listCalls[listCalls.length - 1].options.folder.length, 500);

  const missing = await call('GET', '/dsh-flash-mail/api/messages?folder=Missing');
  assert.equal(missing.statusCode, 404);
  assert.equal(json(missing.body).error.code, 'FOLDER_NOT_FOUND');
});

test('GET /api/messages cache separates custom folder paths', async () => {
  listCalls.length = 0;
  const cacheHandler = createApiHandler({ prefix: '/dsh-flash-mail', mail: fakeMail });
  async function cachedCall(url) {
    const response = fakeResponse();
    await cacheHandler(fakeRequest('GET', url), response);
    return response;
  }
  await cachedCall('/dsh-flash-mail/api/messages?folder=Projects%2F2026');
  await cachedCall('/dsh-flash-mail/api/messages?folder=Projects%2F2026');
  assert.equal(listCalls.length, 1, 'an identical custom folder filter set is cached');
  await cachedCall('/dsh-flash-mail/api/messages?folder=Projects%2F2027');
  assert.equal(listCalls.length, 2, 'different custom folders do not share a cache entry');
});

test('folder routes stay behind the /api auth policy', () => {
  const routes = [];
  const ctx = {
    effect(callback) {
      return callback();
    },
    inject(names, callback) {
      if (names.includes('systemPrompt')) {
        callback({
          effect: (fn) => fn(),
          systemPrompt: {
            context() {
              return () => {};
            },
          },
        });
      }
      if (names.includes('shellEnv')) {
        callback({
          effect: (fn) => fn(),
          shellEnv: {
            register() {
              return () => {};
            },
          },
        });
      }
    },
    webServer: {
      register(options) {
        routes.push(options);
        return () => {};
      },
    },
  };
  apply(ctx);
  assert.equal(routes.length, 1);
  const route = routes[0];
  for (const path of ['/dsh-flash-mail/api/folders', '/dsh-flash-mail/api/folders/create', '/dsh-flash-mail/api/messages']) {
    assert.equal(route.auth({ url: new URL(`http://localhost${path}`) }), 'required', path);
  }
  assert.equal(route.auth({ url: new URL('http://localhost/dsh-flash-mail/panel/') }), 'anonymous');
});
