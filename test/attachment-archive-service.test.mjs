// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import yauzl from 'yauzl';
import * as config from '../lib/config.js';
import { createMailService } from '../lib/service.js';
import { createApiHandler } from '../lib/api.js';
import { MailError } from '../lib/errors.js';
import { fakeRequest, fakeResponse, json } from './helpers.mjs';

const home = await mkdtemp(join(tmpdir(), 'dsh-flash-mail-archive-'));
process.env.FLASH_MAIL_HOME = home;
after(async () => {
  delete process.env.FLASH_MAIL_HOME;
  await rm(home, { recursive: true, force: true });
});
await config.saveAccount({ email: 'archive@example.com', provider: 'gmail', password: 'app-password' });

const calls = [];
let source = async () => ({
  subject: '合同与报价',
  attachments: [
    { name: '报价.txt', contentType: 'text/plain', content: Buffer.from('price') },
    { name: '报价.txt', contentType: 'text/plain', content: Buffer.from([0, 1, 2]) },
  ],
});
const fakeMail = {
  getAttachments(account, id, options) {
    calls.push(['batch', account.email, id, options]);
    return source(account, id, options);
  },
  async getMessage() {
    calls.push(['message']);
    throw new Error('batch archive must not fetch a second message');
  },
  async getAttachment() {
    calls.push(['attachment']);
    throw new Error('batch archive must not refetch individual attachments');
  },
  async markRead() {
    calls.push(['mark']);
    return true;
  },
};
const service = createMailService({ mail: fakeMail });
const handler = createApiHandler({ prefix: '/dsh-flash-mail', service });

function readZip(buffer) {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(buffer, { lazyEntries: true }, (error, zip) => {
      if (error) return reject(error);
      const files = [];
      zip.on('error', reject);
      zip.on('end', () => resolve(files));
      zip.on('entry', (entry) => {
        zip.openReadStream(entry, (streamError, stream) => {
          if (streamError) return reject(streamError);
          const chunks = [];
          stream.on('data', (chunk) => chunks.push(chunk));
          stream.on('error', reject);
          stream.on('end', () => {
            files.push({ name: entry.fileName, content: Buffer.concat(chunks) });
            zip.readEntry();
          });
        });
      });
      zip.readEntry();
    });
  });
}

async function waitFor(check) {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  throw new Error('condition was not reached');
}

test('service builds a ZIP from one canonical attachment read without marking mail read', async () => {
  calls.length = 0;
  const controller = new AbortController();
  const archive = await service.getAttachmentArchive({ item: 'msg-1', signal: controller.signal });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], 'batch');
  assert.equal(calls[0][1], 'archive@example.com');
  assert.equal(calls[0][2], 'msg-1');
  assert.equal(calls[0][3].signal.aborted, false);
  assert.equal(typeof calls[0][3].signal.addEventListener, 'function');
  assert.equal(archive.count, 2);
  assert.equal(archive.filename, '附件 - 合同与报价.zip');
  const files = await readZip(archive.buffer);
  assert.deepEqual(files.map((file) => file.name), ['报价.txt', '报价 (2).txt']);
  assert.equal(files[0].content.toString(), 'price');
  assert.deepEqual(files[1].content, Buffer.from([0, 1, 2]));
  assert.equal(calls.some(([type]) => type === 'mark' || type === 'message' || type === 'attachment'), false);
});

test('service rejects invalid ids, empty attachment sets and oversized counts', async () => {
  calls.length = 0;
  await assert.rejects(() => service.getAttachmentArchive({ item: ' ' }), (error) => error.code === 'MAIL_INVALID');
  assert.equal(calls.length, 0);
  source = async () => ({ subject: '', attachments: [] });
  await assert.rejects(() => service.getAttachmentArchive({ item: 'empty' }), (error) => error.code === 'MAIL_INVALID');
  source = async () => ({ subject: 'many', attachments: Array.from({ length: 201 }, (_, index) => ({ name: `${index}.txt`, content: Buffer.alloc(0) })) });
  await assert.rejects(
    () => service.getAttachmentArchive({ item: 'many' }),
    (error) => error.code === 'ATTACHMENT_ARCHIVE_TOO_LARGE' && error.status === 413,
  );
  source = async () => ({
    subject: 'ok', attachments: [{ name: 'x.txt', size: 0, content: Buffer.from('actual') }],
  });
  assert.equal((await service.getAttachmentArchive({ item: 'after-error' })).count, 1);
});

test('service allows bounded concurrent archives, rejects duplicates and releases slots after failures', async () => {
  const gates = new Map();
  const started = [];
  source = (_account, id) => {
    started.push(id);
    return new Promise((resolve) => gates.set(id, () => resolve({
      subject: id, attachments: [{ name: 'x.txt', content: Buffer.from(id) }],
    })));
  };
  const first = service.getAttachmentArchive({ item: 'one' });
  const second = service.getAttachmentArchive({ item: 'two' });
  await waitFor(() => started.length === 2);
  await assert.rejects(
    () => service.getAttachmentArchive({ item: 'one' }),
    (error) => error.code === 'ATTACHMENT_ARCHIVE_BUSY' && error.status === 429,
  );
  await assert.rejects(
    () => service.getAttachmentArchive({ item: 'three' }),
    (error) => error.code === 'ATTACHMENT_ARCHIVE_BUSY' && error.status === 429,
  );
  gates.get('one')();
  gates.get('two')();
  const results = await Promise.all([first, second]);
  assert.deepEqual(results.map((result) => result.filename), ['附件 - one.zip', '附件 - two.zip']);
  source = async () => ({ subject: 'again', attachments: [{ name: 'ok.txt', content: Buffer.from('ok') }] });
  assert.equal((await service.getAttachmentArchive({ item: 'three' })).count, 1);
});

test('an aborted request is rejected and releases its slot even if the transport ignores the signal', async () => {
  let started = false;
  source = () => {
    started = true;
    return new Promise(() => {});
  };
  const controller = new AbortController();
  const pending = service.getAttachmentArchive({ item: 'stuck', signal: controller.signal });
  await waitFor(() => started);
  controller.abort();
  await assert.rejects(() => pending, (error) => error.name === 'AbortError');
  source = async () => ({ subject: 'next', attachments: [{ name: 'ok.txt', content: Buffer.from('ok') }] });
  assert.equal((await service.getAttachmentArchive({ item: 'next' })).count, 1);
});

test('authenticated archive route returns one real ZIP with download-only headers', async () => {
  source = async () => ({
    subject: '报价单',
    attachments: [
      { name: '报价.txt', contentType: 'text/plain', content: Buffer.from('hello') },
      { name: '图片.png', contentType: 'image/png', content: Buffer.from([0, 1, 2, 255]) },
    ],
  });
  const response = fakeResponse();
  await handler(fakeRequest('GET', '/dsh-flash-mail/api/attachments/archive?item=msg-1'), response);
  assert.equal(response.statusCode, 200);
  assert.equal(response.headers['content-type'], 'application/zip');
  assert.equal(response.headers['content-length'], response.rawBody.length);
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.equal(response.headers['x-archive-count'], '2');
  assert.equal(response.headers['x-content-type-options'], 'nosniff');
  assert.match(response.headers['content-disposition'], /^attachment; filename="attachments\.zip"; filename\*=UTF-8''/);
  assert.equal(decodeURIComponent(response.headers['content-disposition'].split("UTF-8''")[1]), '附件 - 报价单.zip');
  const files = await readZip(response.rawBody);
  assert.equal(files.length, 2);
  assert.equal(files[0].content.toString(), 'hello');
  assert.deepEqual(files[1].content, Buffer.from([0, 1, 2, 255]));
});

test('archive route rejects other methods and reports failures before any ZIP headers', async () => {
  const post = fakeResponse();
  await handler(fakeRequest('POST', '/dsh-flash-mail/api/attachments/archive?item=msg-1', {}), post);
  assert.equal(post.statusCode, 405);
  assert.equal(json(post.body).error.code, 'METHOD_NOT_ALLOWED');
  const missing = fakeResponse();
  await handler(fakeRequest('GET', '/dsh-flash-mail/api/attachments/archive'), missing);
  assert.equal(missing.statusCode, 400);
  assert.equal(json(missing.body).error.code, 'MAIL_INVALID');
  source = async () => {
    throw new MailError('MAIL_TIMEOUT', 'timed out', { status: 504 });
  };
  const failed = fakeResponse();
  await handler(fakeRequest('GET', '/dsh-flash-mail/api/attachments/archive?item=msg-1'), failed);
  assert.equal(failed.statusCode, 504);
  assert.match(failed.headers['content-type'], /^application\/json/);
  assert.equal(failed.headers['content-disposition'], undefined);
  assert.equal(failed.rawBody.subarray(0, 2).toString(), '{"');
});

test('closing the response cancels the service signal and writes nothing', async () => {
  let observed;
  const abortHandler = createApiHandler({
    prefix: '/dsh-flash-mail',
    service: {
      getAttachmentArchive({ signal }) {
        observed = signal;
        return new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
      },
    },
  });
  const response = Object.assign(new EventEmitter(), {
    destroyed: false,
    writeHead() {
      throw new Error('a disconnected request must not receive headers');
    },
    end() {
      throw new Error('a disconnected request must not receive a body');
    },
  });
  const pending = abortHandler(fakeRequest('GET', '/dsh-flash-mail/api/attachments/archive?item=msg-1'), response);
  await waitFor(() => Boolean(observed));
  response.destroyed = true;
  response.emit('close');
  await pending;
  assert.equal(observed.aborted, true);
});
