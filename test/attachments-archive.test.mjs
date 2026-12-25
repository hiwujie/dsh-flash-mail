// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin

import { test } from 'node:test';
import assert from 'node:assert/strict';
import yauzl from 'yauzl';
import {
  ATTACHMENT_ARCHIVE_LIMITS,
  createAttachmentArchive,
  safeArchiveEntryName,
  safeArchiveFilename,
  uniqueArchiveEntryNames,
} from '../lib/attachments-archive.js';

// Decode with a separate library. Yauzl checks CRC-32 and sizes while each
// entry stream is consumed, so this verifies real interoperable ZIP output.
function decodeZip(buffer) {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(buffer, { lazyEntries: true }, (openError, zip) => {
      if (openError) return reject(openError);
      const entries = [];
      zip.on('error', reject);
      zip.on('end', () => resolve(entries));
      zip.on('entry', (entry) => {
        zip.openReadStream(entry, (streamError, stream) => {
          if (streamError) return reject(streamError);
          const chunks = [];
          stream.on('data', (chunk) => chunks.push(chunk));
          stream.on('error', reject);
          stream.on('end', () => {
            entries.push({
              name: entry.fileName,
              data: Buffer.concat(chunks),
              method: entry.compressionMethod,
              modified: entry.getLastModDate(),
            });
            zip.readEntry();
          });
        });
      });
      zip.readEntry();
    });
  });
}

test('ZIP preserves all attachment bytes, UTF-8 names and safe unique entry names', async () => {
  const files = [
    { name: '报告.txt', contentType: 'text/plain', content: Buffer.from('重复文本'.repeat(2000)) },
    { name: 'Report.txt', contentType: 'text/plain', content: Buffer.from('first') },
    { name: 'report.txt', contentType: 'text/plain', content: Buffer.from('second') },
    { name: '../../CON.txt', contentType: 'text/plain', content: Buffer.from('flat') },
    { name: 'invoice\u202efdp.exe', contentType: 'application/octet-stream', content: Buffer.from([0, 1, 2, 255]) },
    { name: '照片📎.png', contentType: 'image/png', content: Buffer.from([137, 80, 78, 71, 0, 9]) },
    { name: 'empty.txt', contentType: 'text/plain', content: Buffer.alloc(0) },
  ];
  const first = await createAttachmentArchive({ subject: '季度/报告\n', files });
  const second = await createAttachmentArchive({ subject: '季度/报告\n', files });
  assert.deepEqual(first.buffer, second.buffer, 'the archive timestamp and ordering are deterministic');
  assert.equal(first.count, files.length);
  assert.equal(first.rawBytes, files.reduce((sum, file) => sum + file.content.length, 0));
  assert.equal(first.archiveBytes, first.buffer.length);
  assert.equal(first.filename, '附件 - 季度_报告.zip');

  const entries = await decodeZip(first.buffer);
  assert.equal(entries.length, files.length);
  assert.deepEqual(entries.map((entry) => entry.name), [
    '报告.txt', 'Report.txt', 'report (2).txt', '.._.._CON.txt',
    'invoice_fdp.exe', '照片📎.png', 'empty.txt',
  ]);
  for (let index = 0; index < files.length; index += 1) {
    assert.deepEqual(entries[index].data, files[index].content);
    assert.equal(entries[index].name.includes('/'), false);
    assert.equal(entries[index].name.includes('\\'), false);
  }
  assert.equal(entries[0].method, 8, 'text uses deflate');
  assert.equal(entries[5].method, 0, 'already-compressed images are stored without recompression');
  assert.equal(entries[6].data.length, 0);
  assert.ok(entries.every((entry) => entry.modified.getUTCFullYear() === 1980 || entry.modified.getFullYear() === 1980));
});

test('entry and archive names neutralize traversal, reserved names and display controls', () => {
  for (const unsafe of ['../secret', '..\\secret', '/absolute', 'C:\\drive', 'a\u0000b', 'CON', 'LPT1.txt', 'name. ', 'tab\there']) {
    const safe = safeArchiveEntryName(unsafe, 2);
    assert.ok(safe.length > 0);
    assert.equal(/[/\\\u0000-\u001f\u202e]/.test(safe), false, safe);
    assert.notEqual(safe.toUpperCase(), 'CON');
    assert.equal(safe.endsWith('.'), false);
  }
  assert.equal(safeArchiveEntryName('', 2), 'attachment-3');
  assert.equal(safeArchiveEntryName('..', 2), 'attachment-3');
  assert.equal(safeArchiveFilename('..'), '附件.zip');
  assert.equal(safeArchiveFilename('a\r\nb'), '附件 - a b.zip');
  const long = `${'😀'.repeat(100)}.docx`;
  const shortened = safeArchiveEntryName(long, 0);
  assert.ok(Buffer.byteLength(shortened) <= 160);
  assert.ok(shortened.endsWith('.docx'));
  assert.equal(shortened.includes('\ufffd'), false);
  assert.deepEqual(
    uniqueArchiveEntryNames([{ name: 'a.txt' }, { name: 'A.TXT' }, { name: 'a (2).txt' }, { name: 'a.txt' }]),
    ['a.txt', 'A (2).TXT', 'a (2) (2).txt', 'a (3).txt'],
  );
});

test('archive budgets use actual bytes and reject without truncating', async () => {
  const limits = { ...ATTACHMENT_ARCHIVE_LIMITS, maxEntries: 2, maxRawBytes: 5, maxArchiveBytes: 1024 };
  await assert.rejects(
    () => createAttachmentArchive({ files: [], limits }),
    (error) => error.code === 'MAIL_INVALID' && error.status === 400,
  );
  await assert.rejects(
    () => createAttachmentArchive({ files: [{ name: 'a' }, { name: 'b' }, { name: 'c' }], limits }),
    (error) => error.code === 'ATTACHMENT_ARCHIVE_TOO_LARGE' && error.status === 413,
  );
  await assert.rejects(
    () => createAttachmentArchive({ files: [{ name: 'lying.txt', size: 1, content: Buffer.alloc(6) }], limits }),
    (error) => error.code === 'ATTACHMENT_ARCHIVE_TOO_LARGE',
  );
  const small = await createAttachmentArchive({
    files: [{ name: 'small.txt', size: 999_999, content: Buffer.from('ok') }], limits,
  });
  assert.equal((await decodeZip(small.buffer))[0].data.toString(), 'ok');
  await assert.rejects(
    () => createAttachmentArchive({ files: [{ name: 'x.txt', content: Buffer.alloc(20) }], limits: { ...limits, maxRawBytes: 30, maxArchiveBytes: 4 } }),
    (error) => error.code === 'ATTACHMENT_ARCHIVE_TOO_LARGE',
  );
});

test('an aborted archive is rejected rather than returned incomplete', async () => {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    () => createAttachmentArchive({ files: [{ name: 'x.txt', content: Buffer.from('x') }], signal: controller.signal }),
    (error) => error.name === 'AbortError',
  );
  const during = new AbortController();
  const pending = createAttachmentArchive({
    files: [{ name: 'x.txt', content: Buffer.from('x'.repeat(20000)) }], signal: during.signal,
  });
  during.abort();
  await assert.rejects(() => pending, (error) => error.name === 'AbortError');
});
