// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { createApiHandler } from '../lib/api.js';

const home = await mkdtemp(join(tmpdir(), 'dsh-exchange-mail-api-'));
process.env.EXCHANGE_MAIL_HOME = home;

after(async () => {
  delete process.env.EXCHANGE_MAIL_HOME;
  await rm(home, { recursive: true, force: true });
});

const handler = createApiHandler({ prefix: '/dsh-exchange-mail' });

function fakeRequest(method, url, body) {
  const request = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]);
  request.method = method;
  request.url = url;
  return request;
}

function fakeResponse() {
  const chunks = [];
  return {
    statusCode: 0,
    headers: {},
    body: '',
    writeHead(statusCode, headers) {
      this.statusCode = statusCode;
      this.headers = headers;
    },
    end(chunk) {
      if (chunk) chunks.push(Buffer.from(chunk));
      this.body = Buffer.concat(chunks).toString('utf8');
    },
  };
}

async function call(method, url, body) {
  const response = fakeResponse();
  await handler(fakeRequest(method, url, body), response);
  return response;
}

test('panel HTML is served with a restrictive CSP', async () => {
  const response = await call('GET', '/dsh-exchange-mail/panel/');
  assert.equal(response.statusCode, 200);
  assert.match(response.headers['content-type'], /text\/html/);
  assert.match(response.body, /<!DOCTYPE html>/);
  assert.match(response.headers['content-security-policy'], /frame-ancestors 'self'/);
  assert.equal(response.headers['cache-control'], 'no-store');
});

test('HEAD returns headers without a body', async () => {
  const response = await call('HEAD', '/dsh-exchange-mail/panel/');
  assert.equal(response.statusCode, 200);
  assert.equal(response.body, '');
  assert.ok(Number(response.headers['content-length']) > 1000);
});

test('the mount point redirects to the panel', async () => {
  const response = await call('GET', '/dsh-exchange-mail');
  assert.equal(response.statusCode, 302);
  assert.equal(response.headers.location, '/dsh-exchange-mail/panel/');
});

test('setup reports an unconfigured account', async () => {
  const response = await call('GET', '/dsh-exchange-mail/api/setup');
  assert.equal(response.statusCode, 200);
  const payload = JSON.parse(response.body);
  assert.equal(payload.account.configured, false);
  assert.equal(payload.account.source, 'none');
});

test('the sidebar unread endpoint stays 200 and says not-configured', async () => {
  const response = await call('GET', '/dsh-exchange-mail/api/unread');
  assert.equal(response.statusCode, 200);
  const payload = JSON.parse(response.body);
  assert.equal(payload.connected, false);
  assert.equal(payload.unreadCount, 0);
  assert.equal(payload.reason, 'not-configured');
});

test('status stays 200 and says not-configured', async () => {
  const response = await call('GET', '/dsh-exchange-mail/api/status');
  assert.equal(response.statusCode, 200);
  const payload = JSON.parse(response.body);
  assert.equal(payload.connected, false);
  assert.equal(payload.reason, 'not-configured');
});

test('mail routes return 409 with NOT_CONFIGURED', async () => {
  const response = await call('GET', '/dsh-exchange-mail/api/messages');
  assert.equal(response.statusCode, 409);
  const payload = JSON.parse(response.body);
  assert.equal(payload.ok, false);
  assert.equal(payload.error.code, 'NOT_CONFIGURED');
});

test('wrong methods and unknown routes stay JSON', async () => {
  const method = await call('POST', '/dsh-exchange-mail/api/setup');
  assert.equal(method.statusCode, 405);
  assert.equal(JSON.parse(method.body).error.code, 'METHOD_NOT_ALLOWED');

  const missing = await call('GET', '/dsh-exchange-mail/api/unknown');
  assert.equal(missing.statusCode, 404);
  assert.equal(JSON.parse(missing.body).error.code, 'NOT_FOUND');
});

test('connection tests reject plain HTTP before touching the network', async () => {
  const response = await call('POST', '/dsh-exchange-mail/api/setup/test', {
    endpoint: 'http://mail.example.com/EWS/Exchange.asmx',
    username: 'alice',
    password: 'secret',
    domain: 'EXAMPLE',
  });
  assert.equal(response.statusCode, 400);
  assert.equal(JSON.parse(response.body).error.code, 'EWS_INVALID');
});

test('invalid save payload returns 400 INVALID_CONFIG', async () => {
  const response = await call('POST', '/dsh-exchange-mail/api/setup/save', {
    endpoint: 'http://mail.example.com/EWS/Exchange.asmx',
    username: 'alice',
    password: 'secret',
    domain: 'EXAMPLE',
  });
  assert.equal(response.statusCode, 400);
  const payload = JSON.parse(response.body);
  assert.equal(payload.error.code, 'INVALID_CONFIG');
});

test('panel traversal attempts do not reach source files', async () => {
  const response = await call('GET', '/dsh-exchange-mail/panel/../../lib/index.js');
  assert.equal(response.statusCode, 404);
});
