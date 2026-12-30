// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  archiveAttachmentsFromParsed,
  buildFolderList,
  buildSmtpMessage,
  createImapClient,
  createFolderWithClient,
  decodeMessageId,
  deleteFolderWithClient,
  emptyFolderWithClient,
  encodeMessageId,
  folderLock,
  hasAttachments,
  isSelectableStarredMailbox,
  listFoldersWithClient,
  listStarredWithClient,
  mapMailError,
  renameFolderWithClient,
  resolveFolderPath,
  resolveFolders,
  searchQuery,
  searchUidsWithClient,
  setStarredWithClient,
  summaryOf,
  validateFolderName,
  validateFolderPath,
} from '../lib/imap.js';
import { MailError } from '../lib/errors.js';

test('archive attachment selection matches visible files and excludes inline body images', () => {
  const parsed = {
    attachments: [
      { filename: 'logo.png', contentType: 'image/png', content: Buffer.from('inline'), contentId: '<logo>', contentDisposition: 'inline' },
      { filename: '报价.txt', contentType: 'text/plain', content: 'quoted text', size: 11, contentDisposition: 'attachment' },
      { filename: 'data.bin', contentType: 'application/octet-stream', content: Buffer.from([0, 1, 2]) },
      { contentType: 'text/plain', content: Buffer.from('unnamed') },
    ],
  };
  const files = archiveAttachmentsFromParsed(parsed);
  assert.deepEqual(files.map((file) => file.name), ['报价.txt', 'data.bin', 'attachment-4']);
  assert.equal(Buffer.isBuffer(files[0].content), true);
  assert.equal(files[0].content.toString(), 'quoted text');
  assert.deepEqual(files[1].content, Buffer.from([0, 1, 2]));
  assert.equal(files[2].content.toString(), 'unnamed');
});

test('message ids round-trip for special keys and safe custom folder paths and reject unsafe shapes', () => {
  const id = encodeMessageId({ accountId: 'a1', folder: 'inbox', uid: 42, uidValidity: '170' });
  assert.deepEqual(decodeMessageId(id), { accountId: 'a1', folder: 'inbox', uid: 42, uidValidity: '170' });
  assert.throws(() => decodeMessageId('not-a-message'), (error) => error instanceof MailError && error.code === 'MAIL_INVALID');
  const custom = encodeMessageId({ accountId: 'a1', folder: 'Archive/2026', uid: 7, uidValidity: '170' });
  assert.deepEqual(decodeMessageId(custom), { accountId: 'a1', folder: 'Archive/2026', uid: 7, uidValidity: '170' });
  const raw = (fields) => Buffer.from(JSON.stringify({ a: 'a1', u: 1, v: '1', ...fields })).toString('base64url');
  for (const folder of ['', 'line\nbreak', 'nul\u0000byte', 'x'.repeat(501), 42, null]) {
    assert.throws(
      () => decodeMessageId(raw({ f: folder })),
      (error) => error.code === 'MAIL_INVALID',
      `folder ${String(folder).slice(0, 20)} should be rejected`,
    );
  }
  assert.throws(() => decodeMessageId(raw({ f: 'inbox', u: 0 })), (error) => error.code === 'MAIL_INVALID');
  assert.throws(() => decodeMessageId(raw({ f: 'inbox', a: '' })), (error) => error.code === 'MAIL_INVALID');
});

test('attachment detection walks nested MIME trees', () => {
  assert.equal(hasAttachments(null), false);
  assert.equal(hasAttachments({ type: 'text/plain' }), false);
  assert.equal(hasAttachments({ type: 'multipart/alternative', childNodes: [{ type: 'text/plain' }, { type: 'text/html' }] }), false);
  assert.equal(
    hasAttachments({
      type: 'multipart/mixed',
      childNodes: [
        { type: 'multipart/alternative', childNodes: [{ type: 'text/plain' }] },
        { type: 'application/pdf', disposition: 'attachment', dispositionParameters: { filename: 'a.pdf' } },
      ],
    }),
    true,
  );
  assert.equal(
    hasAttachments({
      type: 'multipart/related',
      childNodes: [{ type: 'image/png', disposition: 'inline', dispositionParameters: { filename: 'logo.png' } }],
    }),
    false,
  );
  assert.equal(hasAttachments({ type: 'application/zip', dispositionParameters: { filename: 'a.zip' } }), true);
});

test('special-use flags and provider folder names both resolve', () => {
  const gmail = resolveFolders([
    { path: '[Gmail]/Sent Mail', name: 'Sent Mail', specialUse: '\\Sent' },
    { path: '[Gmail]/Drafts', name: 'Drafts', specialUse: '\\Drafts' },
    { path: '[Gmail]/Trash', name: 'Trash', specialUse: '\\Trash' },
  ]);
  assert.deepEqual(gmail, {
    inbox: 'INBOX',
    sentitems: '[Gmail]/Sent Mail',
    drafts: '[Gmail]/Drafts',
    deleteditems: '[Gmail]/Trash',
  });

  const netease = resolveFolders([
    { path: '已发送', name: '已发送' },
    { path: '草稿箱', name: '草稿箱' },
    { path: '已删除', name: '已删除' },
  ]);
  assert.equal(netease.sentitems, '已发送');
  assert.equal(netease.drafts, '草稿箱');
  assert.equal(netease.deleteditems, '已删除');
});

test('mail errors keep their protocol code and classify common network failures', () => {
  const auth = mapMailError({ authenticationFailed: true, message: 'bad login' });
  assert.equal(auth.code, 'AUTH_FAILED');
  assert.equal(auth.status, 401);
  assert.equal(mapMailError({ code: 'ENOTFOUND', message: 'dns' }).code, 'MAIL_UNREACHABLE');
  assert.equal(mapMailError({ code: 'ETIMEDOUT', message: 'slow' }).code, 'MAIL_TIMEOUT');
  assert.equal(mapMailError({ code: 'DEPTH_ZERO_SELF_SIGNED_CERT', message: 'cert' }).code, 'MAIL_TLS');
  assert.equal(mapMailError({ message: 'imap said no' }, 'IMAP').code, 'IMAP_ERROR');
  assert.equal(mapMailError({ message: 'smtp said no' }, 'SMTP').code, 'SMTP_ERROR');
  const known = new MailError('FOLDER_NOT_FOUND', 'missing');
  assert.equal(mapMailError(known), known);
});


test('an asynchronous socket timeout on an IMAP client is handled', () => {
  const client = createImapClient({
    imapHost: 'imap.example.com',
    imapPort: 993,
    imapSecure: true,
    email: 'alice@example.com',
    password: 'secret',
    insecureTls: false,
  });
  assert.doesNotThrow(() => {
    client.emit('error', Object.assign(new Error('Socket timeout'), { code: 'ETIMEOUT' }));
  });
  client.close();
});

test('SMTP envelopes carry Bcc separately from visible recipients and map attachments and threading', () => {
  const account = { displayName: 'Me', email: 'me@example.com' };
  const message = buildSmtpMessage(account, {
    to: ['a@example.com'],
    cc: ['b@example.com'],
    bcc: ['secret@example.com'],
    subject: 'Hi\r\nBcc: injected@example.com',
    text: 'Body',
    html: '',
    attachments: [{ filename: 'a.txt', content: Buffer.from('x'), contentType: 'text/plain' }],
    inReplyTo: '<m1@example.com>',
    references: ['<m0@example.com>', '<m1@example.com>'],
  });
  assert.deepEqual(message.from, { name: 'Me', address: 'me@example.com' });
  assert.deepEqual(message.to, ['a@example.com']);
  assert.deepEqual(message.cc, ['b@example.com']);
  assert.deepEqual(message.bcc, ['secret@example.com']);
  assert.equal('headers' in message, false, 'Bcc must never be written as a visible header');
  assert.equal(message.subject, 'Hi Bcc: injected@example.com', 'line breaks are stripped from the subject');
  assert.deepEqual(message.attachments, [{ filename: 'a.txt', content: Buffer.from('x'), contentType: 'text/plain' }]);
  assert.equal(message.inReplyTo, '<m1@example.com>');
  assert.deepEqual(message.references, ['<m0@example.com>', '<m1@example.com>']);

  const plain = buildSmtpMessage(account, { to: ['a@example.com'], subject: 'Plain', text: 'Body' });
  assert.equal('attachments' in plain, false);
  assert.equal('inReplyTo' in plain, false);
  assert.equal('references' in plain, false);
  assert.deepEqual(plain.bcc, []);
});

test('searchQuery maps structured filters to IMAP criteria and treats until as an exclusive next-day bound', () => {
  const criteria = searchQuery({
    filter: 'unread',
    from: 'alice@example.com',
    to: 'bob@example.com',
    subject: 'Invoice',
    body: 'total',
    text: 'quarterly',
    since: '2026-12-01',
    until: '2026-12-22',
  });
  assert.equal(criteria.seen, false);
  assert.equal(criteria.from, 'alice@example.com');
  assert.equal(criteria.to, 'bob@example.com');
  assert.equal(criteria.subject, 'Invoice');
  assert.equal(criteria.body, 'total');
  assert.equal(criteria.text, 'quarterly');
  assert.equal(criteria.since.toISOString(), '2026-12-01T00:00:00.000Z');
  assert.equal(criteria.before.toISOString(), '2026-12-23T00:00:00.000Z');
  assert.equal('or' in criteria, false, 'free-text queries are split instead of using IMAP OR');

  const iso = searchQuery({ since: '2026-12-01T08:30:00+08:00', until: '2026-12-22T10:00:00Z' });
  assert.equal(iso.since.toISOString(), '2026-12-01T00:30:00.000Z');
  assert.equal(iso.before.toISOString(), '2026-12-22T10:00:00.000Z');
  assert.deepEqual(searchQuery({ query: '', filter: 'all' }), { all: true });
  assert.deepEqual(searchQuery({ filter: 'attach', from: 'bob@example.com' }), {
    from: 'bob@example.com',
  });
  assert.deepEqual(searchQuery({ filter: 'starred' }), { flagged: true });
  assert.deepEqual(searchQuery({ filter: 'starred', from: 'bob@example.com', subject: 'Star' }), {
    flagged: true,
    from: 'bob@example.com',
    subject: 'Star',
  });
  assert.deepEqual(searchQuery({ query: 'star', queryField: 'subject', filter: 'starred' }), {
    flagged: true,
    subject: 'star',
  });
  assert.deepEqual(searchQuery({ query: 'star', queryField: 'from' }), { from: 'star' });
});

function queryTestClient(messages) {
  const calls = [];
  return {
    calls,
    async search(criteria) {
      calls.push(criteria);
      if (criteria.or) return [];
      return messages
        .filter((message) => {
          if (criteria.seen === false && message.seen) return false;
          if (criteria.flagged === true && !message.flagged) return false;
          if (criteria.subject && !message.subject.toLowerCase().includes(criteria.subject.toLowerCase())) return false;
          if (criteria.from && !message.from.toLowerCase().includes(criteria.from.toLowerCase())) return false;
          if (criteria.to && !message.to.toLowerCase().includes(criteria.to.toLowerCase())) return false;
          if (criteria.text && !`${message.subject} ${message.from} ${message.to} ${message.text || ''}`.toLowerCase().includes(criteria.text.toLowerCase())) return false;
          return true;
        })
        .map((message) => message.uid);
    },
  };
}

test('searchUidsWithClient splits free-text queries into independent subject/from searches', async () => {
  const client = queryTestClient([
    { uid: 1, subject: 'Invoice', from: 'alice@example.com', to: 'bob@example.com', seen: false },
    { uid: 2, subject: 'Hello', from: 'bob@example.com', to: 'alice@example.com', seen: true },
    { uid: 3, subject: 'Hello', from: 'alice@example.com', to: 'carol@example.com', seen: false },
  ]);
  const merged = await searchUidsWithClient(client, { query: 'alice' });
  assert.deepEqual(merged, [3, 1]);
  assert.equal(client.calls.some((criteria) => 'or' in criteria), false);
  assert.deepEqual(
    client.calls.map((criteria) => criteria.subject ?? criteria.from),
    ['alice', 'alice'],
  );

  const narrowed = await searchUidsWithClient(client, { query: 'hello', subject: 'hello', filter: 'unread' });
  assert.deepEqual(narrowed, [3]);
  const fromCollision = await searchUidsWithClient(client, { query: 'alice', from: 'alice', subject: 'hello' });
  assert.deepEqual(fromCollision, [3], 'a structured from filter and the from branch are intersected');
  const flagged = await searchUidsWithClient(client, { query: 'hello' }, { flagged: true });
  assert.deepEqual(flagged, []);
  assert.equal(client.calls.every((criteria) => criteria.or === undefined), true);

  await searchUidsWithClient(client, { body: 'ignored-by-server', text: 'ignored-by-server' });
  assert.equal(client.calls.at(-1).body, undefined);
  assert.equal(client.calls.at(-1).text, undefined);
});

test('searchUidsWithClient rejects a refused branch instead of returning partial results', async () => {
  const client = {
    async search(criteria) {
      return criteria.from ? false : [1];
    },
  };
  await assert.rejects(
    () => searchUidsWithClient(client, { query: 'alice' }),
    (error) => error.code === 'IMAP_ERROR' && error.status === 502,
  );
});

function fakeImapClient(initial = [], { delimiter = '/' } = {}) {
  const calls = [];
  const mailboxes = initial.map((entry) => ({ delimiter, ...entry }));
  const client = {
    calls,
    mailboxes,
    __dshFolders: null,
    mailbox: { uidValidity: '170' },
    uids: [11, 12, 13],
    async list() {
      calls.push(['list']);
      return mailboxes.map((entry) => ({ ...entry }));
    },
    async mailboxCreate(path) {
      calls.push(['create', path]);
      mailboxes.push({ path, name: path.split(delimiter).pop(), delimiter, specialUse: '' });
      return {};
    },
    async mailboxRename(path, newPath) {
      calls.push(['rename', path, newPath]);
      const entry = mailboxes.find((item) => item.path === path);
      if (entry) entry.path = newPath;
      return {};
    },
    async mailboxDelete(path) {
      calls.push(['delete', path]);
      const index = mailboxes.findIndex((item) => item.path === path);
      if (index >= 0) mailboxes.splice(index, 1);
      return {};
    },
    async search(query, options) {
      calls.push(['search', query, options]);
      return [...client.uids];
    },
    async messageDelete(range, options) {
      calls.push(['messageDelete', range, options]);
      return true;
    },
    async getMailboxLock(path, options) {
      calls.push(['lock', path, options?.readOnly ?? null]);
      return {
        release() {
          calls.push(['release', path]);
        },
      };
    },
  };
  return client;
}

test('buildFolderList orders INBOX, special folders and custom paths, and marks protected folders', () => {
  const mailboxes = [
    { path: 'Archive', name: 'Archive' },
    { path: 'Archive/2026', name: '2026' },
    { path: 'INBOX', name: 'INBOX' },
    { path: 'Sent', name: 'Sent', specialUse: '\\Sent' },
    { path: 'Drafts', name: 'Drafts', specialUse: '\\Drafts' },
    { path: 'Trash', name: 'Trash', specialUse: '\\Trash' },
    { path: 'Junk', name: 'Junk', specialUse: '\\Junk' },
  ];
  const { folders, delimiter } = buildFolderList(mailboxes);
  assert.equal(delimiter, '/');
  assert.deepEqual(
    folders.map((folder) => folder.path),
    ['INBOX', 'Sent', 'Drafts', 'Trash', 'Junk', 'Archive', 'Archive/2026'],
  );
  const byPath = new Map(folders.map((folder) => [folder.path, folder]));
  for (const path of ['INBOX', 'Sent', 'Drafts', 'Trash', 'Junk']) {
    assert.equal(byPath.get(path).protected, true, `${path} is protected`);
  }
  assert.equal(byPath.get('Archive').protected, false);
  assert.equal(byPath.get('Archive/2026').protected, false);
  assert.equal(byPath.get('Archive/2026').parent, 'Archive');
  assert.equal(byPath.get('Archive/2026').name, '2026');
  assert.equal('parent' in byPath.get('Archive'), false);
  assert.deepEqual(Object.keys(byPath.get('Archive/2026')).sort(), [
    'delimiter',
    'name',
    'parent',
    'path',
    'protected',
    'specialUse',
  ]);

  const dotted = buildFolderList(
    [
      { path: 'INBOX', name: 'INBOX', specialUse: '\\Inbox', delimiter: '.' },
      { path: 'Projects.2026', name: '2026', delimiter: '.' },
    ],
    { inbox: 'INBOX', sentitems: null, drafts: null, deleteditems: null },
  );
  const project = dotted.folders.find((folder) => folder.path === 'Projects.2026');
  assert.equal(project.parent, 'Projects');
  assert.equal(project.delimiter, '.');
});

test('folder name/path validators reject control characters, separators and oversized values', () => {
  assert.equal(validateFolderName('  Archive  ', '/'), 'Archive');
  assert.equal(validateFolderName('A.B', '/'), 'A.B');
  for (const bad of ['', '   ', 'a/b', 'a\\b', 'a.b', 'line\nbreak', 'nul\u0000byte', 'x'.repeat(101), '.', '..']) {
    assert.throws(
      () => validateFolderName(bad, '.'),
      (error) => error.code === 'MAIL_INVALID' && error.status === 400,
      `folder name ${JSON.stringify(bad).slice(0, 20)}`,
    );
  }
  assert.equal(validateFolderPath(' Archive/2026 '), 'Archive/2026');
  assert.equal(validateFolderPath('', { allowEmpty: true }), '');
  assert.throws(() => validateFolderPath(''), (error) => error.code === 'MAIL_INVALID' && error.status === 400);
  assert.throws(() => validateFolderPath('x'.repeat(501)), (error) => error.code === 'MAIL_INVALID' && error.status === 400);
  assert.throws(() => validateFolderPath('a\nb'), (error) => error.code === 'MAIL_INVALID' && error.status === 400);
});

test('folder mutations validate input, call imapflow, refresh the cache and protect system folders', async () => {
  const client = fakeImapClient([
    { path: 'INBOX', name: 'INBOX' },
    { path: 'Sent', name: 'Sent', specialUse: '\\Sent' },
    { path: 'Drafts', name: 'Drafts', specialUse: '\\Drafts' },
    { path: 'Trash', name: 'Trash', specialUse: '\\Trash' },
    { path: 'Archive', name: 'Archive' },
    { path: 'Archive/2026', name: '2026' },
    { path: 'Custom', name: 'Custom' },
  ]);

  const listed = await listFoldersWithClient(client);
  assert.equal(listed.delimiter, '/');
  assert.equal(listed.folders[0].path, 'INBOX');
  assert.ok(client.__dshFolders, 'the folder cache is populated');
  assert.equal(client.calls.filter((call) => call[0] === 'list').length, 1);
  await listFoldersWithClient(client);
  assert.equal(client.calls.filter((call) => call[0] === 'list').length, 2, 'listing always refreshes');

  const created = await createFolderWithClient(client, { name: '2027', parent: 'Archive' });
  assert.deepEqual(created, {
    path: 'Archive/2027',
    name: '2027',
    delimiter: '/',
    specialUse: '',
    protected: false,
    parent: 'Archive',
  });
  assert.deepEqual(client.calls.filter((call) => call[0] === 'create'), [['create', 'Archive/2027']]);
  assert.equal(client.__dshFolders, null, 'folder cache is invalidated after create');
  await assert.rejects(
    () => createFolderWithClient(client, { name: 'Child', parent: 'Missing' }),
    (error) => error.code === 'FOLDER_NOT_FOUND' && error.status === 404,
  );
  await assert.rejects(
    () => createFolderWithClient(client, { name: 'bad/name' }),
    (error) => error.code === 'MAIL_INVALID' && error.status === 400,
  );
  await assert.rejects(() => createFolderWithClient(client, {}), (error) => error.code === 'MAIL_INVALID');
  await assert.rejects(
    () => createFolderWithClient(client, { name: 'Archive' }),
    (error) => error.code === 'MAIL_INVALID' && error.status === 400,
  );

  await assert.rejects(
    () => renameFolderWithClient(client, { path: 'INBOX', newName: 'Renamed' }),
    (error) => error.code === 'MAIL_INVALID' && /受保护/.test(error.message),
  );
  await assert.rejects(
    () => renameFolderWithClient(client, { path: 'Sent', newName: 'Renamed' }),
    (error) => error.code === 'MAIL_INVALID' && error.status === 400,
  );
  await assert.rejects(
    () => renameFolderWithClient(client, { path: 'Missing', newName: 'Renamed' }),
    (error) => error.code === 'FOLDER_NOT_FOUND' && error.status === 404,
  );
  await assert.rejects(
    () => renameFolderWithClient(client, { path: 'Custom', newName: 'bad/name' }),
    (error) => error.code === 'MAIL_INVALID' && error.status === 400,
  );
  const renamed = await renameFolderWithClient(client, { path: 'Archive/2026', newName: '2025' });
  assert.deepEqual(renamed, {
    path: 'Archive/2025',
    name: '2025',
    delimiter: '/',
    specialUse: '',
    protected: false,
    parent: 'Archive',
  });
  assert.ok(
    client.calls.some((call) => call[0] === 'rename' && call[1] === 'Archive/2026' && call[2] === 'Archive/2025'),
  );
  assert.equal(client.__dshFolders, null, 'folder cache is invalidated after rename');

  await assert.rejects(
    () => deleteFolderWithClient(client, { path: 'INBOX' }),
    (error) => error.code === 'MAIL_INVALID' && error.status === 400,
  );
  await assert.rejects(
    () => deleteFolderWithClient(client, { path: 'Drafts' }),
    (error) => error.code === 'MAIL_INVALID' && error.status === 400,
  );
  await assert.rejects(
    () => deleteFolderWithClient(client, { path: 'Missing' }),
    (error) => error.code === 'FOLDER_NOT_FOUND' && error.status === 404,
  );
  await assert.rejects(
    () => deleteFolderWithClient(client, { path: 'a\nb' }),
    (error) => error.code === 'MAIL_INVALID' && error.status === 400,
  );
  assert.deepEqual(await deleteFolderWithClient(client, { path: 'Custom' }), { removed: true });
  assert.ok(client.calls.some((call) => call[0] === 'delete' && call[1] === 'Custom'));

  client.calls.length = 0;
  assert.deepEqual(await emptyFolderWithClient(client, { path: 'Archive/2027' }), { emptied: 3 });
  assert.ok(client.calls.some((call) => call[0] === 'lock' && call[1] === 'Archive/2027' && call[2] === false));
  assert.ok(client.calls.some((call) => call[0] === 'search' && call[1].all === true && call[2].uid === true));
  assert.ok(
    client.calls.some(
      (call) => call[0] === 'messageDelete' && Array.isArray(call[1]) && call[1].join(',') === '11,12,13' && call[2].uid === true,
    ),
  );
  assert.ok(client.calls.some((call) => call[0] === 'release' && call[1] === 'Archive/2027'));
  client.uids = [];
  client.calls.length = 0;
  assert.deepEqual(await emptyFolderWithClient(client, { path: 'Archive/2027' }), { emptied: 0 });
  assert.equal(client.calls.some((call) => call[0] === 'messageDelete'), false);
  await assert.rejects(
    () => emptyFolderWithClient(client, { path: 'INBOX' }),
    (error) => error.code === 'MAIL_INVALID' && error.status === 400,
  );
  await assert.rejects(
    () => emptyFolderWithClient(client, { path: 'Missing' }),
    (error) => error.code === 'FOLDER_NOT_FOUND' && error.status === 404,
  );

  const dotClient = fakeImapClient([{ path: 'INBOX', name: 'INBOX' }, { path: 'Archive', name: 'Archive' }], {
    delimiter: '.',
  });
  assert.deepEqual(await createFolderWithClient(dotClient, { name: 'Sub', parent: 'Archive' }), {
    path: 'Archive.Sub',
    name: 'Sub',
    delimiter: '.',
    specialUse: '',
    protected: false,
    parent: 'Archive',
  });
  await assert.rejects(
    () => createFolderWithClient(dotClient, { name: 'Has.Dot' }),
    (error) => error.code === 'MAIL_INVALID' && /分隔符/.test(error.message),
  );
});

test('resolveFolderPath and folderLock verify custom folder paths before locking', async () => {
  const client = fakeImapClient([
    { path: 'INBOX', name: 'INBOX' },
    { path: 'Sent', name: 'Sent', specialUse: '\\Sent' },
    { path: 'Archive', name: 'Archive' },
    { path: 'Archive/2026', name: '2026' },
  ]);
  assert.equal(await resolveFolderPath(client, 'inbox'), 'INBOX');
  assert.equal(await resolveFolderPath(client, 'sentitems'), 'Sent');
  assert.equal(await resolveFolderPath(client, 'Archive/2026'), 'Archive/2026');
  await assert.rejects(
    () => resolveFolderPath(client, 'Archive/Missing'),
    (error) => error.code === 'FOLDER_NOT_FOUND' && error.status === 404,
  );
  await assert.rejects(
    () => resolveFolderPath(client, 'bad\u0000folder'),
    (error) => error.code === 'FOLDER_NOT_FOUND',
  );
  assert.equal(client.calls.some((call) => call[0] === 'lock'), false, 'missing paths never reach getMailboxLock');
  const opened = await folderLock(client, 'Archive/2026', { readOnly: true });
  assert.equal(opened.path, 'Archive/2026');
  assert.ok(client.calls.some((call) => call[0] === 'lock' && call[1] === 'Archive/2026' && call[2] === true));
  opened.lock.release();
});

test('summaryOf exposes isStarred from \\Flagged and leaves it false without a flag set', () => {
  const account = { id: 'a1' };
  const base = {
    uid: 9,
    envelope: { subject: 'Hi', from: [{ name: 'A', address: 'a@example.com' }] },
    internalDate: new Date('2026-12-22T09:00:00Z'),
    flags: new Set(['\\Seen', '\\Flagged']),
    bodyStructure: { childNodes: [{ disposition: 'attachment', dispositionParameters: { filename: 'a.txt' } }] },
  };
  const starred = summaryOf(base, account, 'Archive/2026', '170');
  assert.equal(starred.isStarred, true);
  assert.equal(starred.isRead, true);
  assert.equal(starred.hasAttachments, true);
  assert.deepEqual(decodeMessageId(starred.id), {
    accountId: 'a1',
    folder: 'Archive/2026',
    uid: 9,
    uidValidity: '170',
  });
  assert.equal(summaryOf({ ...base, flags: new Set(['\\Seen']) }, account, 'INBOX', '1').isStarred, false);
  const noFlags = summaryOf({ ...base, flags: undefined }, account, 'INBOX', '1');
  assert.equal(noFlags.isStarred, false);
  assert.equal(noFlags.isRead, false);
});

function starImapClient({ flags = [], exists = true, uidValidity = '170' } = {}) {
  const calls = [];
  const state = { flags: new Set(flags), exists, uidValidity };
  const client = {
    calls,
    state,
    __dshFolders: null,
    get mailbox() {
      return { uidValidity: state.uidValidity };
    },
    async list() {
      calls.push(['list']);
      return [{ path: 'INBOX', name: 'INBOX', delimiter: '/', specialUse: '' }];
    },
    async getMailboxLock(path, options) {
      calls.push(['lock', path, options?.readOnly ?? null]);
      return {
        release() {
          calls.push(['release', path]);
        },
      };
    },
    async fetchOne(uid, query, options) {
      calls.push(['fetchOne', String(uid), query, options]);
      return state.exists ? { uid: Number(uid), flags: new Set(state.flags) } : false;
    },
    async messageFlagsAdd(uid, list, options) {
      calls.push(['add', String(uid), list, options]);
      if (!state.exists) return false;
      for (const flag of list) state.flags.add(flag);
      return true;
    },
    async messageFlagsRemove(uid, list, options) {
      calls.push(['remove', String(uid), list, options]);
      if (!state.exists) return false;
      for (const flag of list) state.flags.delete(flag);
      return true;
    },
  };
  return client;
}

test('setStarredWithClient verifies the message and changes \\Flagged only when needed', async () => {
  const account = { id: 'acc-star' };
  const id = encodeMessageId({ accountId: account.id, folder: 'INBOX', uid: 7, uidValidity: '170' });
  const client = starImapClient({ flags: ['\\Seen'] });
  assert.equal(await setStarredWithClient(client, account, id, true), true);
  assert.equal(client.state.flags.has('\\Flagged'), true);
  assert.deepEqual(
    client.calls.find((call) => call[0] === 'add'),
    ['add', '7', ['\\Flagged'], { uid: true }],
  );
  assert.equal(client.calls.some((call) => call[0] === 'lock' && call[1] === 'INBOX' && call[2] === false), true);
  assert.equal(client.calls.some((call) => call[0] === 'release' && call[1] === 'INBOX'), true);

  const adds = client.calls.filter((call) => call[0] === 'add').length;
  assert.equal(await setStarredWithClient(client, account, id, true), true);
  assert.equal(client.calls.filter((call) => call[0] === 'add').length, adds, 'already starred is a no-op');
  assert.equal(client.state.flags.has('\\Flagged'), true);

  assert.equal(await setStarredWithClient(client, account, id, false), true);
  assert.equal(client.state.flags.has('\\Flagged'), false);
  assert.deepEqual(
    client.calls.find((call) => call[0] === 'remove'),
    ['remove', '7', ['\\Flagged'], { uid: true }],
  );
  const removes = client.calls.filter((call) => call[0] === 'remove').length;
  assert.equal(await setStarredWithClient(client, account, id, false), true);
  assert.equal(client.calls.filter((call) => call[0] === 'remove').length, removes, 'already unstarred is a no-op');

  const missing = starImapClient({ exists: false });
  await assert.rejects(
    () => setStarredWithClient(missing, account, id, true),
    (error) => error.code === 'MESSAGE_NOT_FOUND' && error.status === 404,
  );
  assert.equal(missing.calls.some((call) => call[0] === 'add' || call[0] === 'remove'), false);
  assert.equal(missing.calls.some((call) => call[0] === 'release'), true);

  const wrong = starImapClient({ flags: [] });
  await assert.rejects(
    () => setStarredWithClient(wrong, { id: 'acc-other' }, id, true),
    (error) => error.code === 'MESSAGE_NOT_FOUND' && error.status === 404,
  );
  assert.equal(wrong.calls.length, 0, 'a message id from another account never reaches the transport');

  const stale = starImapClient({ flags: [], uidValidity: '171' });
  await assert.rejects(
    () => setStarredWithClient(stale, account, id, true),
    (error) => error.code === 'MESSAGE_NOT_FOUND' && error.status === 404,
  );
  assert.equal(stale.calls.some((call) => call[0] === 'fetchOne'), false, 'UIDVALIDITY is checked before flags');
  assert.equal(stale.calls.some((call) => call[0] === 'release'), true);

  await assert.rejects(
    () => setStarredWithClient(client, account, 'not-a-message', true),
    (error) => error.code === 'MAIL_INVALID',
  );
});

test('isSelectableStarredMailbox excludes trash/junk/noselect/all/flagged folders and includes the rest', () => {
  const excluded = [
    { path: 'Trash', name: 'Trash' },
    { path: 'Junk', name: 'Junk' },
    { path: 'Deleted Items', name: 'Deleted Items' },
    { path: 'Bin', name: 'Bin' },
    { path: 'Spam', name: 'Spam' },
    { path: '垃圾邮件', name: '垃圾邮件' },
    { path: '垃圾箱', name: '垃圾箱' },
    { path: '已删除', name: '已删除' },
    { path: 'Trash', name: 'Trash', specialUse: '\\Trash' },
    { path: 'Junk', name: 'Junk', specialUse: '\\Junk' },
    { path: 'Weird', name: 'Weird', specialUse: '\\Noselect' },
    { path: 'All', name: 'All', specialUse: '\\All' },
    { path: 'Flag', name: 'Flag', specialUse: '\\Flagged' },
    { path: 'NoSelect', name: 'NoSelect', flags: new Set(['\\Noselect']) },
    { path: 'Archive/Trash', name: 'Trash' },
    { path: 'Archive/已删除', name: '已删除' },
  ];
  for (const mailbox of excluded) {
    assert.equal(isSelectableStarredMailbox(mailbox), false, mailbox.path);
  }
  const included = [
    { path: 'INBOX', name: 'INBOX' },
    { path: 'Sent', name: 'Sent', specialUse: '\\Sent' },
    { path: 'Drafts', name: 'Drafts', specialUse: '\\Drafts' },
    { path: 'Archive', name: 'Archive' },
    { path: 'Archive/2026', name: '2026' },
    { path: 'Projects', name: 'Projects' },
    { path: '[Gmail]/Sent Mail', name: 'Sent Mail', specialUse: '\\Sent' },
  ];
  for (const mailbox of included) {
    assert.equal(isSelectableStarredMailbox(mailbox), true, mailbox.path);
  }
});

function starredVirtualClient(mailboxes, folderMessages, { failPaths = [] } = {}) {
  const calls = [];
  const client = {
    calls,
    mailbox: { uidValidity: '' },
    __dshFolders: null,
    current: '',
    async list() {
      calls.push(['list']);
      return mailboxes.map((entry) => ({ delimiter: '/', ...entry }));
    },
    async getMailboxLock(path, options) {
      calls.push(['lock', path, options?.readOnly ?? null]);
      if (failPaths.includes(path)) throw new Error(`unavailable ${path}`);
      client.current = path;
      client.mailbox = { uidValidity: String(folderMessages[path]?.uidValidity ?? '999') };
      return {
        release() {
          calls.push(['release', path]);
        },
      };
    },
    async search(criteria, options) {
      calls.push(['search', client.current, criteria, options]);
      const messages = folderMessages[client.current]?.messages ?? [];
      const matched = messages.filter((message) => {
        if (criteria.flagged === true && !message.flags.has('\\Flagged')) return false;
        if (criteria.seen === false && message.flags.has('\\Seen')) return false;
        if (criteria.seen === true && !message.flags.has('\\Seen')) return false;
        const subject = String(message.envelope.subject || '').toLowerCase();
        const from = (message.envelope.from || []).map((item) => String(item.address || '')).join(' ').toLowerCase();
        const to = (message.envelope.to || []).map((item) => String(item.address || '')).join(' ').toLowerCase();
        const text = `${subject} ${from} ${to} ${String(message.text || '')}`.toLowerCase();
        if (criteria.subject && !subject.includes(String(criteria.subject).toLowerCase())) return false;
        if (criteria.from && !from.includes(String(criteria.from).toLowerCase())) return false;
        if (criteria.to && !to.includes(String(criteria.to).toLowerCase())) return false;
        if (criteria.text && !text.includes(String(criteria.text).toLowerCase())) return false;
        if (criteria.or) {
          const needles = criteria.or.map((item) => String(item.subject ?? item.from ?? '').toLowerCase()).filter(Boolean);
          if (!needles.some((needle) => subject.includes(needle) || from.includes(needle))) return false;
        }
        if (criteria.since && !(message.internalDate >= criteria.since)) return false;
        if (criteria.before && !(message.internalDate < criteria.before)) return false;
        return true;
      });
      return matched.map((message) => message.uid);
    },
    async fetchAll(uids, query, options) {
      calls.push(['fetchAll', client.current, uids, query, options]);
      const messages = folderMessages[client.current]?.messages ?? [];
      const wanted = new Set(uids);
      const selected = messages.filter((message) => wanted.has(message.uid));
      if (query.bodyStructure && !query.envelope) {
        return selected.map((message) => ({ uid: message.uid, bodyStructure: message.bodyStructure }));
      }
      return selected.map((message) => ({ ...message, flags: new Set(message.flags) }));
    },
  };
  return client;
}

test('listStarredWithClient aggregates flagged mail across selectable folders, sorts, filters and paginates', async () => {
  const account = { id: 'acc-virtual' };
  const message = (uid, subject, date, flags, attachment = false) => ({
    uid,
    flags: new Set(flags),
    envelope: { subject, from: [{ name: 'Alice', address: 'alice@example.com' }], date: new Date(date) },
    internalDate: new Date(date),
    bodyStructure: attachment
      ? { childNodes: [{ disposition: 'attachment', dispositionParameters: { filename: 'file.txt' } }] }
      : { childNodes: [] },
  });
  const mailboxes = [
    { path: 'INBOX', name: 'INBOX' },
    { path: 'Sent', name: 'Sent', specialUse: '\\Sent' },
    { path: 'Drafts', name: 'Drafts', specialUse: '\\Drafts' },
    { path: 'Archive', name: 'Archive' },
    { path: 'Custom', name: 'Custom' },
    { path: 'Trash', name: 'Trash', specialUse: '\\Trash' },
    { path: 'Junk', name: 'Junk', specialUse: '\\Junk' },
    { path: 'Deleted Items', name: 'Deleted Items' },
    { path: 'All Mail', name: 'All Mail', specialUse: '\\All' },
    { path: 'Starred', name: 'Starred', specialUse: '\\Flagged' },
    { path: 'NoSelect', name: 'NoSelect', flags: new Set(['\\Noselect']) },
  ];
  const folderMessages = {
    INBOX: {
      uidValidity: '11',
      messages: [
        message(10, 'Standup', '2026-12-22T10:00:00Z', ['\\Flagged', '\\Seen']),
        message(11, 'Not flagged', '2026-12-22T12:00:00Z', []),
        message(12, 'Invoice', '2026-12-23T10:00:00Z', ['\\Flagged'], true),
      ],
    },
    Sent: {
      uidValidity: '22',
      messages: [
        message(30, 'Sent flagged', '2026-12-22T11:00:00Z', ['\\Flagged']),
        message(31, 'Old sent', '2026-12-20T10:00:00Z', ['\\Flagged', '\\Seen']),
      ],
    },
    Drafts: { uidValidity: '33', messages: [message(40, 'Draft flagged', '2026-12-21T09:00:00Z', ['\\Flagged'])] },
    Archive: {
      uidValidity: '44',
      messages: [
        message(50, 'Archive flagged', '2026-12-22T10:00:00Z', ['\\Flagged']),
        message(51, 'Archive plain', '2026-12-22T13:00:00Z', []),
      ],
    },
    Custom: { uidValidity: '55', messages: [message(60, 'Custom flagged', '2026-12-19T09:00:00Z', ['\\Flagged'])] },
    Trash: { uidValidity: '66', messages: [message(70, 'Trash flagged', '2026-12-24T11:00:00Z', ['\\Flagged'])] },
    Junk: { uidValidity: '77', messages: [message(80, 'Junk flagged', '2026-12-24T11:00:00Z', ['\\Flagged'])] },
    'Deleted Items': { uidValidity: '88', messages: [message(90, 'Deleted flagged', '2026-12-24T11:00:00Z', ['\\Flagged'])] },
    'All Mail': { uidValidity: '99', messages: [message(100, 'All flagged', '2026-12-24T11:00:00Z', ['\\Flagged'])] },
    Starred: { uidValidity: '101', messages: [message(110, 'Flagged folder', '2026-12-24T11:00:00Z', ['\\Flagged'])] },
    NoSelect: { uidValidity: '102', messages: [message(120, 'Noselect flagged', '2026-12-24T11:00:00Z', ['\\Flagged'])] },
  };

  const client = starredVirtualClient(mailboxes, folderMessages);
  const all = await listStarredWithClient(client, account, { limit: 50 });
  assert.equal(all.folder, 'starred');
  assert.equal(all.total, 7);
  assert.equal(all.offset, 0);
  assert.equal(all.limit, 50);
  assert.deepEqual(all.items.map((item) => item.subject), [
    'Invoice',
    'Sent flagged',
    'Standup',
    'Archive flagged',
    'Draft flagged',
    'Old sent',
    'Custom flagged',
  ]);
  assert.equal(all.items.every((item) => item.isStarred === true), true);
  assert.equal(all.items.some((item) => /Trash|Junk|Deleted|All flagged|Flagged folder|Noselect/.test(item.subject)), false);
  assert.deepEqual(decodeMessageId(all.items[0].id), {
    accountId: 'acc-virtual',
    folder: 'INBOX',
    uid: 12,
    uidValidity: '11',
  });
  assert.deepEqual(decodeMessageId(all.items[1].id), {
    accountId: 'acc-virtual',
    folder: 'Sent',
    uid: 30,
    uidValidity: '22',
  });
  assert.deepEqual(decodeMessageId(all.items[3].id), {
    accountId: 'acc-virtual',
    folder: 'Archive',
    uid: 50,
    uidValidity: '44',
  });
  assert.equal(
    client.calls.filter((call) => call[0] === 'lock').every((call) => call[2] === true),
    true,
    'virtual folder scans are read-only',
  );
  assert.equal(
    client.calls.some((call) => call[0] === 'lock' && ['Trash', 'Junk', 'Deleted Items', 'All Mail', 'Starred', 'NoSelect'].includes(call[1])),
    false,
    'excluded folders are never locked or searched',
  );

  const page = await listStarredWithClient(client, account, { offset: 2, limit: 3 });
  assert.equal(page.total, 7);
  assert.equal(page.offset, 2);
  assert.equal(page.limit, 3);
  assert.deepEqual(page.items.map((item) => item.subject), ['Standup', 'Archive flagged', 'Draft flagged']);

  const unread = await listStarredWithClient(client, account, { filter: 'unread' });
  assert.equal(unread.total, 5);
  assert.deepEqual(unread.items.map((item) => item.subject), [
    'Invoice',
    'Sent flagged',
    'Archive flagged',
    'Draft flagged',
    'Custom flagged',
  ]);

  const withAttachments = await listStarredWithClient(client, account, { filter: 'attach' });
  assert.equal(withAttachments.total, 1);
  assert.deepEqual(withAttachments.items.map((item) => item.subject), ['Invoice']);

  const queried = await listStarredWithClient(client, account, { query: 'invoice' });
  assert.equal(queried.total, 1);
  assert.deepEqual(queried.items.map((item) => item.subject), ['Invoice']);

  const lastPage = await listStarredWithClient(client, account, { offset: 10, limit: 3 });
  assert.equal(lastPage.total, 7);
  assert.deepEqual(lastPage.items, []);

  const partial = await listStarredWithClient(starredVirtualClient(mailboxes, folderMessages, { failPaths: ['Sent'] }), account, {});
  assert.equal(partial.total, 5, 'an unavailable folder is skipped without losing the others');
  assert.equal(partial.items.some((item) => item.subject === 'Sent flagged'), false);

  const empty = await listStarredWithClient(
    starredVirtualClient([{ path: 'Trash', name: 'Trash', specialUse: '\\Trash' }], { Trash: { uidValidity: '1', messages: [] } }),
    account,
    {},
  );
  assert.deepEqual(empty, { items: [], total: 0, offset: 0, limit: 30, folder: 'starred' });
});

test('listStarredWithClient filters attachment names locally and keeps paging totals', async () => {
  const account = { id: 'acc-attach-name' };
  const message = (uid, subject, filename, disposition = 'attachment') => ({
    uid,
    flags: new Set(['\\Flagged']),
    envelope: {
      subject,
      from: [{ name: 'Alice', address: 'alice@example.com' }],
      to: [{ name: 'Bob', address: 'bob@example.com' }],
      date: new Date(`2026-12-${20 + uid}T08:00:00Z`),
    },
    internalDate: new Date(`2026-12-${20 + uid}T08:00:00Z`),
    bodyStructure: filename
      ? { disposition, dispositionParameters: { filename }, childNodes: [] }
      : { childNodes: [] },
  });
  const mailboxes = [{ path: 'INBOX', name: 'INBOX' }];
  const folderMessages = {
    INBOX: {
      uidValidity: '1',
      messages: [
        message(1, 'Invoice', 'Report.PDF'),
        message(2, 'Photos', 'photo.png', 'inline'),
        message(3, 'No attachment'),
        message(4, 'Second', 'report-final.pdf'),
      ],
    },
  };
  const client = starredVirtualClient(mailboxes, folderMessages);
  const byName = await listStarredWithClient(client, account, { attachmentName: 'report' });
  assert.equal(byName.total, 2);
  assert.deepEqual(byName.items.map((item) => item.subject), ['Second', 'Invoice']);
  const combined = await listStarredWithClient(client, account, { filter: 'attach', attachmentName: 'pdf' });
  assert.equal(combined.total, 2);
  const inlineOnly = await listStarredWithClient(client, account, { attachmentName: 'png' });
  assert.equal(inlineOnly.total, 0, 'inline body images are not attachment-name matches');
  const paged = await listStarredWithClient(client, account, { attachmentName: 'report', offset: 1, limit: 1 });
  assert.equal(paged.total, 2);
  assert.deepEqual(paged.items.map((item) => item.subject), ['Invoice']);
});

test('listStarredWithClient applies body and full-text filters locally', async () => {
  const account = { id: 'acc-local-text' };
  const message = (uid, subject, body) => ({
    uid,
    flags: new Set(['\\Flagged']),
    envelope: {
      subject,
      from: [{ name: 'Alice', address: 'alice@example.com' }],
      to: [{ name: 'Bob', address: 'bob@example.com' }],
      date: new Date('2026-12-22T08:00:00Z'),
    },
    internalDate: new Date('2026-12-22T08:00:00Z'),
    bodyStructure: { childNodes: [] },
    source: [
      'From: Alice <alice@example.com>',
      'To: Bob <bob@example.com>',
      `Subject: ${subject}`,
      'Date: Mon, 22 Dec 2025 08:00:00 +0000',
      'Content-Type: text/plain; charset=utf-8',
      '',
      body,
      '',
    ].join('\r\n'),
  });
  const client = starredVirtualClient([{ path: 'INBOX', name: 'INBOX' }], {
    INBOX: {
      uidValidity: '1',
      messages: [
        message(1, 'Invoice', 'The quarterly budget is attached.'),
        message(2, 'Hello', 'No matching words here.'),
      ],
    },
  });
  const byBody = await listStarredWithClient(client, account, { body: 'QUARTERLY' });
  assert.equal(byBody.total, 1);
  assert.deepEqual(byBody.items.map((item) => item.subject), ['Invoice']);
  const byHeader = await listStarredWithClient(client, account, { text: 'alice@example.com' });
  assert.equal(byHeader.total, 2);
  const byText = await listStarredWithClient(client, account, { text: 'budget' });
  assert.equal(byText.total, 1);
  assert.deepEqual(byText.items.map((item) => item.subject), ['Invoice']);
});
