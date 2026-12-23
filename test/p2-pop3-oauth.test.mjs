// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin
// Modified 2026-12-23: POP3 read-only adapter and Gmail/Outlook OAuth2 PKCE coverage with loopback callback and fake token endpoint.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as config from '../lib/config.js';
import * as pop3 from '../lib/pop3.js';
import { createMailService } from '../lib/service.js';
import { createApiHandler } from '../lib/api.js';
import { fakeRequest, fakeResponse, json } from './helpers.mjs';
import { MailError } from '../lib/errors.js';
import { startOAuthFlow, getOAuthFlowStatus, getOAuthToken, getOAuthAccessToken, closeOAuthFlows } from '../lib/oauth.js';

const home = await mkdtemp(join(tmpdir(), 'dsh-flash-mail-pop3-oauth-'));
process.env.FLASH_MAIL_HOME = home;
after(async () => {
  pop3.setPop3ClientFactory(null);
  closeOAuthFlows();
  delete process.env.FLASH_MAIL_HOME;
  await rm(home, { recursive: true, force: true });
});

function rawMail({ subject, from = 'Alice <alice@example.com>', body, attachment = false }) {
  if (!attachment) {
    return [
      `From: ${from}`,
      'To: me@example.com',
      `Subject: ${subject}`,
      'Date: Tue, 22 Dec 2026 10:00:00 +0000',
      `Message-ID: <${subject.replace(/\s/g, '-')}@example.com>`,
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=utf-8',
      '',
      body,
      '',
    ].join('\r\n');
  }
  const boundary = 'b1';
  return [
    `From: ${from}`,
    'To: me@example.com',
    `Subject: ${subject}`,
    'Date: Tue, 22 Dec 2026 11:00:00 +0000',
    'MIME-Version: 1.0',
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset=utf-8',
    '',
    body,
    `--${boundary}`,
    'Content-Type: text/plain; name="note.txt"',
    'Content-Disposition: attachment; filename="note.txt"',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from('attachment-body').toString('base64'),
    `--${boundary}--`,
    '',
  ].join('\r\n');
}

test('POP3 adapter exposes only INBOX, stable UIDL ids, read-only message/attachment access and rejects server-side mutations', async () => {
  const raws = new Map([
    [1, rawMail({ subject: 'First POP3', body: 'First body' })],
    [2, rawMail({ subject: 'Second POP3', body: 'Second body with file', attachment: true })],
  ]);
  let factoryAccount = null;
  pop3.setPop3ClientFactory((account) => {
    factoryAccount = account;
    return {
      async UIDL() { return [[1, 'uidl-first'], [2, 'uidl-second']]; },
      async TOP(number) { return raws.get(Number(number)); },
      async RETR(number) { return raws.get(Number(number)); },
      async QUIT() { return 'bye'; },
    };
  });
  const account = { id: 'a1', email: 'pop@example.com', password: 'x', pop3Host: 'pop.example.com', pop3Port: 995, pop3Secure: true };
  const state = await pop3.status(account);
  assert.equal(state.totalCount, 2);
  assert.equal(state.readOnly, true);
  assert.equal(factoryAccount.email, 'pop@example.com');
  const folders = await pop3.listFolders(account);
  assert.deepEqual(folders.folders.map((folder) => folder.path), ['inbox']);
  const listed = await pop3.listMessages(account, { folder: 'inbox', limit: 30 });
  assert.equal(listed.total, 2);
  assert.equal(listed.items.length, 2);
  assert.equal(listed.items[0].subject, 'Second POP3');
  assert.equal(listed.items[0].isRead, true);
  assert.equal(listed.items[0].isStarred, false);
  assert.equal(listed.items[0].hasAttachments, true);
  assert.equal(listed.items[1].subject, 'First POP3');
  assert.match(listed.items[0].id, /^pop3:/);
  const found = await pop3.listMessages(account, { query: 'First' });
  assert.equal(found.total, 1);
  assert.equal(found.items[0].subject, 'First POP3');
  const message = await pop3.getMessage(account, listed.items[0].id);
  assert.equal(message.subject, 'Second POP3');
  assert.equal(message.bodyType, 'TEXT');
  assert.match(message.body, /Second body/);
  assert.equal(message.attachments.length, 1);
  assert.equal(message.attachments[0].name, 'note.txt');
  const attachment = await pop3.getAttachment(account, listed.items[0].id, '0');
  assert.equal(attachment.name, 'note.txt');
  assert.equal(attachment.content.toString('utf8'), 'attachment-body');
  const foreign = listed.items[0].id;
  await assert.rejects(() => pop3.getMessage({ ...account, id: 'other' }, foreign), (error) => error.code === 'MESSAGE_NOT_FOUND');
  for (const operation of [
    () => pop3.markRead(account, listed.items[0].id),
    () => pop3.setStarred(account, listed.items[0].id, true),
    () => pop3.deleteMessage(account, listed.items[0].id),
    () => pop3.moveMessage(account, listed.items[0].id, { to: 'inbox' }),
    () => pop3.emptyTrash(account),
    () => pop3.createFolder(account, { name: 'x' }),
  ]) {
    await assert.rejects(operation, (error) => error.code === 'MAIL_UNSUPPORTED');
  }
  await assert.rejects(() => pop3.listMessages(account, { folder: 'sentitems' }), (error) => error.code === 'FOLDER_NOT_FOUND');
  await assert.rejects(() => pop3.listMessages(account, { filter: 'unread' }), (error) => error.code === 'MAIL_UNSUPPORTED');
  await assert.rejects(() => pop3.listMessages(account, { filter: 'starred' }), (error) => error.code === 'MAIL_UNSUPPORTED');
});

test('POP3 rejects duplicate UIDL and missing UIDL instead of guessing message identity', async () => {
  pop3.setPop3ClientFactory(() => ({
    async UIDL() { return [[1, 'same'], [2, 'same']]; },
    async QUIT() {},
  }));
  const account = { id: 'a2', email: 'pop@example.com', password: 'x', pop3Host: 'pop.example.com', pop3Port: 995, pop3Secure: true };
  await assert.rejects(() => pop3.status(account), (error) => error.code === 'POP3_ERROR' && /重复 UIDL/.test(error.message));
  pop3.setPop3ClientFactory(() => ({
    async UIDL() { throw new Error('UIDL not supported'); },
    async QUIT() {},
  }));
  await assert.rejects(() => pop3.status(account), (error) => error.code === 'MAIL_UNSUPPORTED' && /UIDL/.test(error.message));
});

test('account config accepts POP3 password accounts, OAuth Gmail/Outlook accounts without a password and rejects OAuth+POP3', async () => {
  const savedPop3 = await config.saveAccount({
    provider: '163', email: 'pop163@example.com', password: 'auth-code', receiveProtocol: 'pop3',
  }, { activate: false });
  const pop = savedPop3.accounts.find((entry) => entry.email === 'pop163@example.com');
  assert.equal(pop.configured, true);
  assert.equal(pop.receiveProtocol, 'pop3');
  assert.equal(pop.pop3Host, 'pop.163.com');
  assert.equal(pop.pop3Port, 995);
  const pubPop = config.publicAccount(pop);
  assert.equal(pubPop.receiveProtocol, 'pop3');
  assert.equal(pubPop.authKind, 'password');
  assert.equal(pubPop.hasPassword, true);

  const savedOAuth = await config.saveAccount({
    provider: 'gmail', email: 'oauth@example.com', authKind: 'oauth2', oauthClientId: 'client-123', oauthClientSecret: 'secret-456',
    smtpHost: 'smtp.gmail.com', smtpPort: 465, smtpSecure: true,
  }, { activate: false });
  const oauth = savedOAuth.accounts.find((entry) => entry.email === 'oauth@example.com');
  assert.equal(oauth.configured, true);
  assert.equal(oauth.authKind, 'oauth2');
  const pubOAuth = config.publicAccount(oauth);
  assert.equal(pubOAuth.authKind, 'oauth2');
  assert.equal(pubOAuth.hasPassword, false);
  assert.equal(pubOAuth.oauthClientId, 'client-123');
  assert.equal(pubOAuth.hasOAuthClientSecret, true);
  assert.equal(Object.hasOwn(pubOAuth, 'oauthClientSecret'), false);
  assert.equal(JSON.stringify(pubOAuth).includes('secret-456'), false);

  await assert.rejects(
    () => config.saveAccount({ provider: 'gmail', email: 'bad@example.com', authKind: 'oauth2', oauthClientId: 'cid', receiveProtocol: 'pop3' }, { activate: false }),
    (error) => error.code === 'INVALID_CONFIG' && /POP3/.test(error.message),
  );
});

test('OAuth loopback flow uses PKCE state, stores tokens and refreshes with rotation', async () => {
  const data = await config.loadConfig();
  const account = data.accounts.find((entry) => entry.email === 'oauth@example.com');
  assert.ok(account);
  const requests = [];
  const fetchImpl = async (url, options = {}) => {
    const params = new URLSearchParams(String(options.body || ''));
    requests.push({ url: String(url), params });
    const refresh = params.get('grant_type') === 'refresh_token';
    const doc = refresh
      ? { access_token: 'access-new', expires_in: 3600, refresh_token: 'refresh-2', token_type: 'Bearer', scope: 'https://mail.google.com/' }
      : params.get('code') === 'good-code'
        ? { access_token: 'access-1', expires_in: 0, refresh_token: 'refresh-1', token_type: 'Bearer', scope: 'https://mail.google.com/' }
        : { error: 'invalid_grant', error_description: 'bad code' };
    const response = new Response(JSON.stringify(doc), { status: doc.error ? 400 : 200, headers: { 'content-type': 'application/json' } });
    Object.defineProperty(response, 'url', { value: String(url) });
    return response;
  };
  const started = await startOAuthFlow(account, { fetchImpl });
  assert.match(started.url, /code_challenge=/);
  assert.match(started.url, /code_challenge_method=S256/);
  assert.match(started.url, /accounts\.google\.com/);
  assert.match(started.redirectUri, /^http:\/\/localhost:\d+\/oauth\/callback$/);
  const state = new URL(started.url).searchParams.get('state');
  assert.ok(state);
  assert.equal((await getOAuthFlowStatus(account)).status, 'pending');
  const callback = new URL(started.redirectUri);
  callback.searchParams.set('code', 'good-code');
  callback.searchParams.set('state', state);
  const callbackStatus = await new Promise((resolve, reject) => {
    http.get(callback, (response) => { response.resume(); response.on('end', () => resolve(response.statusCode)); }).on('error', reject);
  });
  assert.equal(callbackStatus, 200);
  for (let i = 0; i < 20; i += 1) {
    if ((await getOAuthFlowStatus(account)).status === 'authorized') break;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.equal((await getOAuthFlowStatus(account)).status, 'authorized');
  const stored = await getOAuthToken(account);
  assert.equal(stored.refreshToken, 'refresh-1');
  assert.equal(requests[0].params.get('grant_type'), 'authorization_code');
  assert.equal(requests[0].params.get('code'), 'good-code');
  assert.ok(requests[0].params.get('code_verifier'));
  assert.equal(requests[0].params.get('client_secret'), 'secret-456');
  // expires_in=0 forces immediate refresh; the rotated refresh token is stored.
  const token = await getOAuthAccessToken(account, { fetchImpl });
  assert.equal(token, 'access-new');
  assert.equal(requests[1].params.get('grant_type'), 'refresh_token');
  assert.equal(requests[1].params.get('refresh_token'), 'refresh-1');
  assert.equal((await getOAuthToken(account)).refreshToken, 'refresh-2');
  assert.equal(await getOAuthAccessToken(account, { fetchImpl }), 'access-new');
  assert.equal(requests.length, 2);
  await assert.rejects(() => getOAuthAccessToken({ ...account, id: 'no-token-account' }, { fetchImpl }), (error) => error.code === 'OAUTH_REQUIRED' && error.status === 401);
});

test('service injects an OAuth access token into mail requests and API exposes start/status/cancel without tokens', async () => {
  const data = await config.loadConfig();
  const account = data.accounts.find((entry) => entry.email === 'oauth@example.com');
  const seen = [];
  const service = createMailService({
    cache: false,
    mail: {
      async listFolders(received) {
        seen.push({ id: received.id, token: received.oauthAccessToken });
        return { folders: [], delimiter: '/' };
      },
    },
  });
  const listed = await service.listFolders({ account: account.id });
  assert.deepEqual(listed, { folders: [], delimiter: '/' });
  assert.equal(seen[0].id, account.id);
  assert.equal(typeof seen[0].token, 'string');
  assert.ok(seen[0].token.length > 0);

  const handler = createApiHandler({
    prefix: '/dsh-flash-mail',
    service: {
      async startOAuth({ account: selector }) { return { url: `https://auth.example/?account=${selector}`, redirectUri: 'http://localhost:1234/oauth/callback', status: 'pending' }; },
      async getOAuthStatus({ account: selector }) { return { status: 'pending', hasToken: false, url: `https://auth.example/?account=${selector}`, error: '' }; },
      async cancelOAuth({ account: selector }) { return { cancelled: true, selector }; },
    },
  });
  let response = fakeResponse();
  await handler(fakeRequest('POST', '/dsh-flash-mail/api/oauth/start', { account: account.id }), response);
  assert.equal(response.statusCode, 200);
  assert.equal(json(response.body).url, `https://auth.example/?account=${account.id}`);
  response = fakeResponse();
  await handler(fakeRequest('GET', `/dsh-flash-mail/api/oauth/status?account=${account.id}`), response);
  assert.equal(json(response.body).status, 'pending');
  response = fakeResponse();
  await handler(fakeRequest('POST', '/dsh-flash-mail/api/oauth/cancel', { account: account.id }), response);
  assert.equal(json(response.body).cancelled, true);
  assert.equal((await (async () => { const r = fakeResponse(); await handler(fakeRequest('GET', '/dsh-flash-mail/api/oauth/start'), r); return r; })()).statusCode, 405);
});
