// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin
// Modified 2026-12-22: P0/P1 backend coverage for move/restore, batch delete ids, trash empty, unread folder counts, signatures and approval audit.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as config from '../lib/config.js';
import { createMailService } from '../lib/service.js';
import { createApiHandler } from '../lib/api.js';
import { fakeRequest, fakeResponse, json } from './helpers.mjs';
import {
  deleteMessageWithClient,
  emptyTrashWithClient,
  encodeMessageId,
  decodeMessageId,
  listFoldersWithClient,
  moveMessageWithClient,
} from '../lib/imap.js';
import { ExchangeClient, encodeFolderKey } from '../lib/ews.js';
import { parseXml } from '../lib/xml.js';
import {
  getSignature,
  saveSignature,
  normalizeSignatureText,
  SIGNATURE_TEXT_MAX,
  getSignatureCollection,
  saveSignatureCollection,
  sanitizeSignatureHtml,
  SIGNATURE_COUNT_MAX,
} from '../lib/signatures.js';
import { writeFile } from 'node:fs/promises';
import { listApprovalAudit, recordApproval, APPROVAL_AUDIT_MAX_ENTRIES } from '../lib/approval-audit.js';

const home = await mkdtemp(join(tmpdir(), 'dsh-flash-mail-mail-actions-'));
process.env.FLASH_MAIL_HOME = home;

after(async () => {
  delete process.env.FLASH_MAIL_HOME;
  await rm(home, { recursive: true, force: true });
});

await config.saveAccount({ email: 'me@example.com', provider: 'gmail', password: 'app-password' });
const accountInfo = await config.loadConfig();
const me = accountInfo.accounts.find((entry) => entry.email === 'me@example.com');

const calls = [];
const fakeMail = {
  async moveMessage(account, id, options) {
    calls.push(['move', account.email, id, options.to]);
    return { moved: true, id: `moved:${id}` };
  },
  async deleteMessage(account, id, options) {
    calls.push(['delete', account.email, id, options.hard]);
    return options.hard ? { deleted: true, id: '' } : { moved: true, id: `trash:${id}` };
  },
  async emptyTrash(account) {
    calls.push(['emptyTrash', account.email]);
    return { emptied: 7 };
  },
  async markRead(account, id, read) {
    calls.push(['mark', account.email, id, read]);
    return true;
  },
};
const service = createMailService({ mail: fakeMail });
const handler = createApiHandler({ prefix: '/dsh-flash-mail', mail: fakeMail });

async function call(method, url, body) {
  const response = fakeResponse();
  await handler(fakeRequest(method, url, body), response);
  return response;
}

test('service moves messages, returns the moved id from delete, empties trash and marks read/unread', async () => {
  const moved = await service.moveMessage({ id: 'msg-1', to: 'Archive' });
  assert.deepEqual(moved, { moved: true, id: 'moved:msg-1' });
  assert.deepEqual(calls.findLast((entry) => entry[0] === 'move'), ['move', 'me@example.com', 'msg-1', 'Archive']);

  const deleted = await service.deleteMessage({ id: 'msg-2', hard: false });
  assert.deepEqual(deleted, { moved: true, id: 'trash:msg-2' });
  const hard = await service.deleteMessage({ id: 'msg-3', hard: true });
  assert.deepEqual(hard, { deleted: true, id: '' });

  const emptied = await service.emptyTrash();
  assert.deepEqual(emptied, { emptied: 7 });
  assert.ok(calls.some((entry) => entry[0] === 'emptyTrash' && entry[1] === 'me@example.com'));

  await service.markRead({ id: 'msg-1', read: false });
  assert.deepEqual(calls.findLast((entry) => entry[0] === 'mark'), ['mark', 'me@example.com', 'msg-1', false]);

  const before = calls.length;
  await assert.rejects(() => service.moveMessage({ id: 'msg-1', to: '' }), (error) => error.code === 'MAIL_INVALID' && error.status === 400);
  await assert.rejects(() => service.moveMessage({ id: '', to: 'Archive' }), (error) => error.code === 'MAIL_INVALID');
  assert.equal(calls.length, before, 'invalid move inputs never reach the transport');
});

test('API routes expose move, delete ids, empty-trash, signature and approval-audit with auth-safe validation', async () => {
  let response = await call('POST', '/dsh-flash-mail/api/move', { id: 'msg-1', to: 'Archive' });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(json(response.body), { ok: true, id: 'moved:msg-1' });

  response = await call('GET', '/dsh-flash-mail/api/move');
  assert.equal(response.statusCode, 405);

  response = await call('POST', '/dsh-flash-mail/api/delete', { id: 'msg-2', hard: false });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(json(response.body), { ok: true, id: 'trash:msg-2' });

  response = await call('POST', '/dsh-flash-mail/api/empty-trash', {});
  assert.equal(response.statusCode, 200);
  assert.deepEqual(json(response.body), { ok: true, emptied: 7 });
  assert.equal((await call('GET', '/dsh-flash-mail/api/empty-trash')).statusCode, 405);

  response = await call('GET', '/dsh-flash-mail/api/signature');
  assert.equal(response.statusCode, 200);
  assert.deepEqual(json(response.body), { ok: true, signature: '' });

  response = await call('POST', '/dsh-flash-mail/api/signature', { text: '  Best regards,  \r\nMe  ' });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(json(response.body), { ok: true, signature: 'Best regards,  \nMe' });
  assert.equal(json((await call('GET', '/dsh-flash-mail/api/signature')).body).signature, 'Best regards,  \nMe');

  response = await call('POST', '/dsh-flash-mail/api/signature', { text: 42 });
  assert.equal(response.statusCode, 400);
  assert.equal(json(response.body).error.code, 'MAIL_INVALID');
  response = await call('PUT', '/dsh-flash-mail/api/signature', { text: 'x' });
  assert.equal(response.statusCode, 405);
  // Clearing the signature removes it for the active account.
  response = await call('POST', '/dsh-flash-mail/api/signature', { text: '' });
  assert.equal(json(response.body).signature, '');
  assert.equal(json((await call('GET', '/dsh-flash-mail/api/signature')).body).signature, '');

  await recordApproval({ toolName: 'mail_send', outcome: 'allowed-once', allowed: true, reason: 'Send email (to: a@example.com)' });
  await recordApproval({ toolName: 'mail_schedule', outcome: 'denied', allowed: false, reason: 'Cancel scheduled email' });
  response = await call('GET', '/dsh-flash-mail/api/approval-audit?limit=1');
  assert.equal(response.statusCode, 200);
  const approvalPayload = json(response.body);
  assert.equal(approvalPayload.ok, true);
  assert.equal(approvalPayload.entries.length, 1);
  assert.equal(approvalPayload.entries[0].toolName, 'mail_schedule');
  assert.equal(approvalPayload.entries[0].allowed, false);
  assert.equal((await call('POST', '/dsh-flash-mail/api/approval-audit', {})).statusCode, 405);

  // Send audit route still works alongside the approval route.
  response = await call('GET', '/dsh-flash-mail/api/send-audit?limit=5');
  assert.equal(response.statusCode, 200);
  assert.ok(Array.isArray(json(response.body).entries));
});

test('signature store is per-account plain text with normalization and limits', async () => {
  const sigAccount = 'sig-test-account';
  assert.equal(await getSignature(sigAccount), '');
  assert.equal(await saveSignature(sigAccount, '  Hello\r\nWorld\t\t'), 'Hello\nWorld');
  assert.equal(await getSignature(sigAccount), 'Hello\nWorld');
  // Another account is isolated.
  assert.equal(await getSignature('other-account'), '');
  assert.equal(normalizeSignatureText('line\u0000break'), 'linebreak');
  assert.throws(() => normalizeSignatureText(42), (error) => error.code === 'MAIL_INVALID');
  assert.throws(() => normalizeSignatureText('x'.repeat(SIGNATURE_TEXT_MAX + 1)), (error) => error.code === 'MAIL_INVALID');
  assert.equal(await saveSignature(sigAccount, ''), '');
  assert.equal(await getSignature(sigAccount), '');
});

test('approval audit is metadata-only, newest-first, bounded and best-effort', async () => {
  await recordApproval({ toolName: 'mail_send', outcome: 'denied', allowed: false, reason: 'Send email' });
  await recordApproval({ toolName: 'mail_send', outcome: 'allowed-once', allowed: true, reason: 'Send email 2' });
  const entries = await listApprovalAudit({ limit: 10 });
  assert.ok(entries.length >= 2);
  for (const limit of [1, 500]) {
    const listed = await listApprovalAudit({ limit });
    assert.ok(listed.length <= limit);
  }
  await recordApproval({ toolName: 'mail_send', outcome: 'allowed-once', allowed: true, reason: `Send ${'x'.repeat(2000)}` });
  const newest = (await listApprovalAudit({ limit: 1 }))[0];
  assert.equal(newest.toolName, 'mail_send');
  assert.ok(newest.summary.length <= 600);
  assert.equal(Object.hasOwn(newest, 'body'), false);
  assert.ok(APPROVAL_AUDIT_MAX_ENTRIES >= 500);
});

function fakeImap() {
  const calls = [];
  const mailboxes = [
    { path: 'INBOX', name: 'INBOX', delimiter: '/', specialUse: '\\Inbox' },
    { path: 'Sent', name: 'Sent', delimiter: '/', specialUse: '\\Sent' },
    { path: 'Drafts', name: 'Drafts', delimiter: '/', specialUse: '\\Drafts' },
    { path: 'Trash', name: 'Trash', delimiter: '/', specialUse: '\\Trash' },
    { path: 'Junk', name: 'Junk', delimiter: '/', specialUse: '\\Junk' },
    { path: 'Archive', name: 'Archive', delimiter: '/', specialUse: '' },
    { path: 'Archive/2026', name: '2026', delimiter: '/', specialUse: '' },
  ];
  const client = {
    calls,
    mailboxes,
    __dshFolders: null,
    mailbox: { uidValidity: '170' },
    async list() {
      calls.push(['list']);
      return mailboxes.map((entry) => ({ ...entry }));
    },
    async status(path) {
      calls.push(['status', path]);
      return { unseen: path === 'INBOX' ? 2 : path === 'Archive' ? 3 : 0, messages: path === 'INBOX' ? 10 : 5 };
    },
    async getMailboxLock(path, options) {
      calls.push(['lock', path, options?.readOnly ?? null]);
      client.mailbox = { uidValidity: path === 'Trash' ? '170' : '170' };
      return { release() { calls.push(['release', path]); } };
    },
    async messageMove(range, destination, options) {
      calls.push(['messageMove', range, destination, options]);
      return { path: 'INBOX', destination, uidValidity: 999n, uidMap: new Map([[Number(range), 501]]) };
    },
    async search(query, options) {
      calls.push(['search', query, options]);
      return [1, 2, 3];
    },
    async messageDelete(range, options) {
      calls.push(['messageDelete', range, options]);
      return true;
    },
  };
  return client;
}

test('IMAP move/delete/emptyTrash guard UIDVALIDITY and return destination ids for undo/restore', async () => {
  const client = fakeImap();
  const account = { id: me.id, email: me.email };
  const sourceId = encodeMessageId({ accountId: account.id, folder: 'inbox', uid: 42, uidValidity: '170' });
  const moved = await moveMessageWithClient(client, account, sourceId, { to: 'Archive/2026' });
  assert.equal(moved.moved, true);
  assert.equal(moved.folder, 'Archive/2026');
  assert.deepEqual(decodeMessageId(moved.id), { accountId: account.id, folder: 'Archive/2026', uid: 501, uidValidity: '999' });
  assert.ok(client.calls.some((entry) => entry[0] === 'messageMove' && entry[1] === '42' && entry[2] === 'Archive/2026' && entry[3].uid === true));
  assert.ok(client.calls.some((entry) => entry[0] === 'lock' && entry[1] === 'INBOX' && entry[2] === false));
  assert.ok(client.calls.some((entry) => entry[0] === 'release' && entry[1] === 'INBOX'));

  await assert.rejects(
    () => moveMessageWithClient(client, account, sourceId, { to: 'inbox' }),
    (error) => error.code === 'MAIL_INVALID',
  );
  await assert.rejects(
    () => moveMessageWithClient(client, account, sourceId, { to: 'Missing' }),
    (error) => error.code === 'FOLDER_NOT_FOUND',
  );
  const staleId = encodeMessageId({ accountId: account.id, folder: 'inbox', uid: 43, uidValidity: '169' });
  await assert.rejects(
    () => moveMessageWithClient(client, account, staleId, { to: 'Archive' }),
    (error) => error.code === 'MESSAGE_NOT_FOUND',
  );
  const trashId = encodeMessageId({ accountId: account.id, folder: 'deleteditems', uid: 7, uidValidity: '170' });
  await assert.rejects(
    () => deleteMessageWithClient(client, account, trashId, { hard: false }),
    (error) => error.code === 'MAIL_INVALID' && error.status === 400,
  );
  // Soft delete returns the destination id; hard delete stays permanent.
  client.calls.length = 0;
  const soft = await deleteMessageWithClient(client, account, sourceId, { hard: false });
  assert.equal(soft.moved, true);
  assert.equal(soft.folder, 'deleteditems');
  assert.deepEqual(decodeMessageId(soft.id), { accountId: account.id, folder: 'deleteditems', uid: 501, uidValidity: '999' });
  const hard = await deleteMessageWithClient(client, account, trashId, { hard: true });
  assert.equal(hard.deleted, true);
  assert.ok(client.calls.some((entry) => entry[0] === 'messageDelete' && entry[1] === '7' && entry[2].uid === true));

  client.calls.length = 0;
  assert.deepEqual(await emptyTrashWithClient(client), { emptied: 3 });
  assert.ok(client.calls.some((entry) => entry[0] === 'lock' && entry[1] === 'Trash' && entry[2] === false));
  assert.ok(client.calls.some((entry) => entry[0] === 'messageDelete' && entry[1].join(',') === '1,2,3'));
});

test('IMAP folder listing adds built-in keys and per-folder unread/total counts without hiding folders on STATUS failure', async () => {
  const client = fakeImap();
  const listed = await listFoldersWithClient(client);
  const byPath = new Map(listed.folders.map((folder) => [folder.path, folder]));
  assert.equal(byPath.get('INBOX').key, 'inbox');
  assert.equal(byPath.get('Sent').key, 'sentitems');
  assert.equal(byPath.get('Drafts').key, 'drafts');
  assert.equal(byPath.get('Trash').key, 'deleteditems');
  assert.equal(byPath.get('INBOX').unreadCount, 2);
  assert.equal(byPath.get('INBOX').totalCount, 10);
  assert.equal(byPath.get('Archive').unreadCount, 3);
  assert.equal(byPath.get('Archive/2026').unreadCount, 0);
  assert.equal(byPath.get('Junk').key, undefined);
  const statusCalls = client.calls.filter((entry) => entry[0] === 'status').map((entry) => entry[1]);
  assert.ok(statusCalls.includes('INBOX') && statusCalls.includes('Archive/2026'));

  const failing = fakeImap();
  failing.status = async () => { throw new Error('STATUS not supported'); };
  const listed2 = await listFoldersWithClient(failing);
  assert.ok(listed2.folders.some((folder) => folder.path === 'Archive'));
  assert.equal('unreadCount' in listed2.folders.find((folder) => folder.path === 'Archive'), false);
});

test('EWS MoveItem targets built-in folders and EmptyFolder empties Deleted Items with hard delete', async () => {
  const calls = [];
  const client = new ExchangeClient({ endpoint: 'https://example/EWS/Exchange.asmx', username: 'u', password: 'p', domain: 'D' });
  client.call = async (action, bodyXml) => {
    calls.push({ action, bodyXml });
    if (action === 'MoveItem') {
      return parseXml(`<s:Envelope xmlns:s="s"><s:Body><m:MoveItemResponse xmlns:m="m"><m:ResponseMessages>
        <m:MoveItemResponseMessage ResponseClass="Success"><m:Items><t:Message xmlns:t="t"><t:ItemId Id="NEW-ID" ChangeKey="CK2"/></t:Message></m:Items></m:MoveItemResponseMessage>
      </m:ResponseMessages></m:MoveItemResponse></s:Body></s:Envelope>`);
    }
    if (action === 'EmptyFolder') {
      return parseXml(`<s:Envelope xmlns:s="s"><s:Body><m:EmptyFolderResponse xmlns:m="m"><m:ResponseMessages>
        <m:EmptyFolderResponseMessage ResponseClass="Success"/>
      </m:ResponseMessages></m:EmptyFolderResponse></s:Body></s:Envelope>`);
    }
    throw new Error(`unexpected action ${action}`);
  };
  const moved = await client.moveMessage('OLD-ID', { to: 'inbox' });
  assert.deepEqual(moved, { moved: true, rawId: 'NEW-ID', folder: 'inbox' });
  assert.equal(calls[0].action, 'MoveItem');
  assert.match(calls[0].bodyXml, /<t:DistinguishedFolderId Id="inbox"\/>/);
  assert.match(calls[0].bodyXml, /<t:ItemId Id="OLD-ID"\/>/);

  const customFolder = encodeFolderKey('CUSTOM-FOLDER-ID');
  const customMove = await client.moveMessage('OLD-ID', { to: customFolder });
  assert.deepEqual(customMove, { moved: true, rawId: 'NEW-ID', folder: customFolder });
  assert.equal(calls[1].action, 'MoveItem');
  assert.match(calls[1].bodyXml, /<m:ToFolderId><t:FolderId Id="CUSTOM-FOLDER-ID"\/><\/m:ToFolderId>/);
  assert.doesNotMatch(calls[1].bodyXml, /DistinguishedFolderId/);

  await assert.rejects(
    () => client.moveMessage('OLD-ID', { to: 'Archive' }),
    (error) => error.code === 'FOLDER_NOT_FOUND' && error.status === 404,
  );
  assert.equal(calls.length, 2, 'an unknown move target must not send SOAP');
  assert.equal(await client.emptyTrash(), true);
  assert.equal(calls.at(-1).action, 'EmptyFolder');
  assert.match(calls.at(-1).bodyXml, /DeleteType="HardDelete"/);
  assert.match(calls.at(-1).bodyXml, /DistinguishedFolderId Id="deleteditems"/);
});

test('version 2 signature collections are per-account, validated, sanitized and atomic', async () => {
  const account = 'sig-v2-account';
  const saved = await saveSignatureCollection(account, {
    signatures: [
      { id: 'sig_work', name: '工作签名', html: '<p onclick="bad()">你好<script>bad()</script><b>团队</b></p>', text: '你好\n团队' },
      { id: 'sig_formal', name: '对外联络', html: '<p>Regards</p>', text: 'Regards' },
    ],
    defaults: { compose: 'sig_work', reply: 'sig_formal' },
  });
  assert.equal(saved.signatures.length, 2);
  assert.equal(saved.defaults.compose, 'sig_work');
  assert.equal(saved.defaults.reply, 'sig_formal');
  assert.equal(saved.signatures[0].html.includes('script'), false);
  assert.equal(saved.signatures[0].html.includes('onclick'), false);
  assert.equal(saved.signatures[0].html.includes('<b>团队</b>'), true);
  let got = await getSignatureCollection(account);
  assert.equal(got.signatures[0].name, '工作签名');
  assert.equal(got.defaults.compose, 'sig_work');
  assert.equal(await getSignature(account), '你好\n团队');
  assert.equal((await getSignatureCollection('another-account')).signatures.length, 0);

  await assert.rejects(
    () => saveSignatureCollection(account, { signatures: [{ name: 'A', text: 'a' }, { name: 'A', text: 'b' }], defaults: {} }),
    (error) => error.code === 'MAIL_INVALID',
  );
  await assert.rejects(
    () => saveSignatureCollection(account, { signatures: [{ name: 'A', text: 'a' }], defaults: { compose: 'missing', reply: '' } }),
    (error) => error.code === 'MAIL_INVALID',
  );
  await assert.rejects(
    () => saveSignatureCollection(account, { signatures: Array.from({ length: SIGNATURE_COUNT_MAX + 1 }, (_, i) => ({ name: `S${i}`, text: 'x' })), defaults: {} }),
    (error) => error.code === 'MAIL_INVALID',
  );
  assert.equal((await getSignatureCollection(account)).signatures.length, 2, 'a rejected save leaves the stored collection intact');

  const generated = await saveSignatureCollection('sig-v2-generated', {
    signatures: [{ name: 'Generated', html: '<p>One</p>', text: 'One' }],
    defaults: {},
  });
  assert.match(generated.signatures[0].id, /^sig_[A-Za-z0-9_-]{1,80}$/);
  assert.equal(sanitizeSignatureHtml('<p>x</p><iframe src="x"></iframe>').includes('iframe'), false);

  // Legacy plain-text save still maps to one new-mail default and stays readable.
  assert.equal(await saveSignature('sig-v2-legacy-save', ' Legacy\r\nText '), 'Legacy\nText');
  assert.equal(await getSignature('sig-v2-legacy-save'), 'Legacy\nText');
});

test('signature v2 API reads and saves a collection for a configured account', async () => {
  const id = encodeURIComponent(me.email || me.id);
  let response = await call('GET', `/dsh-flash-mail/api/signatures?account=${id}`);
  assert.equal(response.statusCode, 200);
  let body = json(response.body);
  assert.equal(body.ok, true);
  assert.ok(Array.isArray(body.signatures));
  response = await call('POST', '/dsh-flash-mail/api/signatures/save', {
    account: me.email,
    signatures: [{ id: 'sig_api', name: 'API signature', html: '<p>API body</p>', text: 'API body' }],
    defaults: { compose: 'sig_api', reply: 'sig_api' },
  });
  assert.equal(response.statusCode, 200);
  body = json(response.body);
  assert.equal(body.signatures[0].id, 'sig_api');
  assert.equal(body.defaults.reply, 'sig_api');
  response = await call('POST', '/dsh-flash-mail/api/signatures/save', {
    account: me.email,
    signatures: [{ id: 'sig_api', name: 'API signature', html: '<p>API body</p>', text: 'API body' }],
    defaults: { compose: 'sig_api', reply: 'missing' },
  });
  assert.equal(response.statusCode, 400);
});

test('version 1 plain-text signature documents migrate to a single legacy signature', async () => {
  const file = join(home, 'data', 'signatures.json');
  await writeFile(file, JSON.stringify({ version: 1, accounts: { 'legacy-read-account': 'Old\r\nText' } }), 'utf8');
  const collection = await getSignatureCollection('legacy-read-account');
  assert.equal(collection.signatures.length, 1);
  assert.equal(collection.signatures[0].id, 'legacy');
  assert.equal(collection.signatures[0].name, '默认签名');
  assert.equal(collection.signatures[0].text, 'Old\nText');
  assert.equal(collection.signatures[0].html.includes('Old<br>Text'), true);
  assert.equal(collection.defaults.compose, 'legacy');
  assert.equal(collection.defaults.reply, '');
});
