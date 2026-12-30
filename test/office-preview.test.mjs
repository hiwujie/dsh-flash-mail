// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin
// Modified 2026-12-28: Office attachment preview conversion, service and route coverage.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as config from '../lib/config.js';
import { createApiHandler } from '../lib/api.js';
import { MailError } from '../lib/errors.js';
import {
  OFFICE_PREVIEW_MAX_BYTES,
  convertOfficeAttachment,
  sniffOfficeContent,
} from '../lib/office-preview.js';
import { createMailService } from '../lib/service.js';
import { fakeRequest, fakeResponse, json } from './helpers.mjs';

const home = await mkdtemp(join(tmpdir(), 'dsh-flash-mail-office-preview-'));
process.env.FLASH_MAIL_HOME = home;

after(async () => {
  delete process.env.FLASH_MAIL_HOME;
  await rm(home, { recursive: true, force: true });
});

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

function fakeOfficeKit(impl) {
  return {
    calls: [],
    async convert(request, signal) {
      this.calls.push({ request, signal });
      return impl(request, signal);
    },
  };
}

test('convertOfficeAttachment adapts one attachment to officeKit.convert and returns PDF bytes', async () => {
  const source = Buffer.from('docx-bytes');
  const officeKit = fakeOfficeKit(async (request, signal) => {
    const read = await request.source.read(signal, 1024 * 1024);
    assert.deepEqual(Buffer.from(read.bytes), source);
    assert.equal(read.version, request.source.version);
    return { pdf: new Uint8Array([0x25, 0x50, 0x44, 0x46]), missingFonts: ['Calibri'] };
  });
  const result = await convertOfficeAttachment({
    officeKit,
    accountId: 'acct-1',
    itemId: 'msg-1',
    attachmentId: 'att-1',
    name: 'report.docx',
    contentType: DOCX_MIME,
    content: source,
  });
  assert.equal(result.name, 'report.docx');
  assert.equal(result.contentType, 'application/pdf');
  assert.deepEqual([...result.content], [0x25, 0x50, 0x44, 0x46]);
  assert.deepEqual(result.missingFonts, ['Calibri']);
  assert.equal(officeKit.calls.length, 1);
  const { request, signal } = officeKit.calls[0];
  assert.equal(request.extension, 'docx');
  assert.equal(request.priority, 'foreground');
  assert.equal(request.source.bytes, source.byteLength);
  assert.match(request.source.version, /^[0-9a-f]{64}$/);
  assert.match(request.source.key, /acct|acct-1/);
  assert.equal(signal, undefined);
});

test('convertOfficeAttachment detects Office extensions and MIME types, and rejects unsupported input', async () => {
  const officeKit = fakeOfficeKit(async () => ({ pdf: new Uint8Array([1]) }));
  const base = { officeKit, itemId: 'm1', attachmentId: 'a1', content: Buffer.from('x') };
  await assert.rejects(
    () => convertOfficeAttachment({ ...base, name: 'archive.zip', contentType: 'application/zip' }),
    (error) => error.code === 'OFFICE_PREVIEW_UNSUPPORTED' && error.status === 400,
  );
  await assert.rejects(
    () => convertOfficeAttachment({ ...base, name: 'empty.docx', content: Buffer.alloc(0) }),
    (error) => error.code === 'OFFICE_PREVIEW_FAILED' && error.status === 422,
  );
  await assert.rejects(
    () => convertOfficeAttachment({ ...base, name: 'huge.docx', content: Buffer.alloc(OFFICE_PREVIEW_MAX_BYTES + 1) }),
    (error) => error.code === 'OFFICE_PREVIEW_TOO_LARGE' && error.status === 413,
  );
  await assert.rejects(
    () => convertOfficeAttachment({ ...base, officeKit: null, name: 'report.docx' }),
    (error) => error.code === 'OFFICE_PREVIEW_DISABLED' && error.status === 503,
  );

  // A MIME type is enough when the file name has no extension.
  const mimeOnly = await convertOfficeAttachment({ ...base, name: 'sheet', contentType: XLSX_MIME });
  assert.equal(officeKit.calls.at(-1).request.extension, 'xlsx');
  assert.equal(mimeOnly.contentType, 'application/pdf');
});

test('convertOfficeAttachment sniffs the real container and remaps misleading extensions', async () => {
  const officeKit = fakeOfficeKit(async () => ({ pdf: new Uint8Array([1]) }));
  const base = { officeKit, itemId: 'm1', attachmentId: 'a1' };
  const zip = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]);
  const ole = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0x00]);
  assert.equal(sniffOfficeContent(zip), 'zip');
  assert.equal(sniffOfficeContent(ole), 'ole');
  assert.equal(sniffOfficeContent(Buffer.from('<html><body>table</body></html>')), 'html');

  // A legacy extension whose bytes are an OOXML ZIP package converts as OOXML.
  await convertOfficeAttachment({ ...base, name: 'export.xls', contentType: 'application/vnd.ms-excel', content: zip });
  assert.equal(officeKit.calls.at(-1).request.extension, 'xlsx');
  // An OOXML extension whose bytes are a legacy OLE document converts as legacy Office.
  await convertOfficeAttachment({ ...base, name: 'export.docx', contentType: DOCX_MIME, content: ole });
  assert.equal(officeKit.calls.at(-1).request.extension, 'doc');
  // Matching containers keep their declared extension.
  await convertOfficeAttachment({ ...base, name: 'report.docx', contentType: DOCX_MIME, content: zip });
  assert.equal(officeKit.calls.at(-1).request.extension, 'docx');
  await convertOfficeAttachment({ ...base, name: 'legacy.xls', contentType: 'application/vnd.ms-excel', content: ole });
  assert.equal(officeKit.calls.at(-1).request.extension, 'xls');
});

test('convertOfficeAttachment rejects HTML, XML and RTF text masquerading as Office', async () => {
  const officeKit = fakeOfficeKit(async () => ({ pdf: new Uint8Array([1]) }));
  const disguised = [
    ['export.xls', 'application/vnd.ms-excel', '<html xmlns:v="urn:schemas-microsoft-com:vml"><body><table><tr><td>x</td></tr></table></body></html>'],
    ['export.xls', 'application/vnd.ms-excel', '\uFEFF  <!DOCTYPE html><html><body>report</body></html>'],
    ['export.xls', 'application/vnd.ms-excel', '<?xml version="1.0"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"></Workbook>'],
    ['export.doc', 'application/msword', '{\\rtf1\\ansi hello}'],
  ];
  for (const [name, contentType, content] of disguised) {
    await assert.rejects(
      () => convertOfficeAttachment({
        officeKit,
        itemId: 'm1',
        attachmentId: 'a1',
        name,
        contentType,
        content: Buffer.from(content),
      }),
      (error) => error.code === 'OFFICE_PREVIEW_NOT_OFFICE' && error.status === 422
        && /不是真正的 Office/.test(error.message),
      name,
    );
  }
  assert.equal(officeKit.calls.length, 0);
});

test('convertOfficeAttachment maps officeKit failures and preserves cancellation', async () => {
  const cases = [
    ['busy', 'OFFICE_PREVIEW_BUSY', 429],
    ['timeout', 'OFFICE_PREVIEW_TIMEOUT', 504],
    ['input-too-large', 'OFFICE_PREVIEW_TOO_LARGE', 413],
    ['unavailable', 'OFFICE_PREVIEW_UNAVAILABLE', 503],
    ['invalid-document', 'OFFICE_PREVIEW_FAILED', 422],
    ['failed', 'OFFICE_PREVIEW_FAILED', 422],
  ];
  for (const [code, expectedCode, status] of cases) {
    const officeKit = fakeOfficeKit(async () => {
      const error = new Error(code);
      error.code = code;
      throw error;
    });
    await assert.rejects(
      () => convertOfficeAttachment({
        officeKit,
        itemId: 'm1',
        attachmentId: 'a1',
        name: 'report.pptx',
        content: Buffer.from('x'),
      }),
      (error) => error.code === expectedCode && error.status === status,
      code,
    );
  }

  const controller = new AbortController();
  controller.abort(new Error('preview cancelled'));
  await assert.rejects(
    () => convertOfficeAttachment({
      officeKit: fakeOfficeKit(async () => ({ pdf: new Uint8Array([1]) })),
      itemId: 'm1',
      attachmentId: 'a1',
      name: 'report.docx',
      content: Buffer.from('x'),
      signal: controller.signal,
    }),
    /preview cancelled/,
  );
});

test('service.previewOfficeAttachment uses the Host officeKit reference and attachment bytes', async () => {
  await config.saveAccount({ email: 'alice@example.com', provider: 'gmail', password: 'app-password' });
  const officeKit = fakeOfficeKit(async () => ({ pdf: new Uint8Array([0x25, 0x50, 0x44, 0x46]) }));
  const fakeMail = {
    async getAttachment(account, id, attachmentId) {
      assert.equal(account.email, 'alice@example.com');
      assert.equal(id, 'msg-1');
      assert.equal(attachmentId, 'att-1');
      return { name: 'report.docx', contentType: DOCX_MIME, content: Buffer.from('docx') };
    },
  };
  const service = createMailService({ mail: fakeMail, officeKitRef: { current: officeKit } });
  const result = await service.previewOfficeAttachment({ item: 'msg-1', attachment: 'att-1' });
  assert.equal(result.contentType, 'application/pdf');
  assert.equal(officeKit.calls.length, 1);
  assert.equal(officeKit.calls[0].request.extension, 'docx');

  const withoutKit = createMailService({ mail: fakeMail, officeKitRef: { current: null } });
  await assert.rejects(
    () => withoutKit.previewOfficeAttachment({ item: 'msg-1', attachment: 'att-1' }),
    (error) => error.code === 'OFFICE_PREVIEW_DISABLED' && error.status === 503,
  );
});

test('GET /api/attachment/preview returns an inline PDF and maps service errors', async () => {
  const pdf = Buffer.from('%PDF-1.7');
  let mode = 'ok';
  const service = {
    async previewOfficeAttachment({ item, attachment }) {
      assert.equal(item, 'msg-1');
      assert.equal(attachment, 'att-1');
      if (mode === 'busy') throw new MailError('OFFICE_PREVIEW_BUSY', 'busy', { status: 429 });
      return { name: 'report.docx', contentType: 'application/pdf', content: pdf };
    },
  };
  const handler = createApiHandler({ prefix: '/dsh-flash-mail', service });
  const call = async (method, url) => {
    const response = fakeResponse();
    await handler(fakeRequest(method, url), response);
    return response;
  };

  const ok = await call('GET', '/dsh-flash-mail/api/attachment/preview?item=msg-1&attachment=att-1');
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.headers['content-type'], 'application/pdf');
  assert.match(ok.headers['content-disposition'], /^inline; filename\*=UTF-8''report\.docx$/);
  assert.deepEqual(ok.rawBody, pdf);

  mode = 'busy';
  const busy = await call('GET', '/dsh-flash-mail/api/attachment/preview?item=msg-1&attachment=att-1');
  assert.equal(busy.statusCode, 429);
  assert.equal(json(busy.body).error.code, 'OFFICE_PREVIEW_BUSY');

  const wrongMethod = await call('POST', '/dsh-flash-mail/api/attachment/preview?item=msg-1&attachment=att-1');
  assert.equal(wrongMethod.statusCode, 405);
});
