// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin
// Modified 2026-12-24: one-click download-all now saves one server-built ZIP.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

function loadPlugin(fetchImpl) {
  let loaded;
  const downloads = [];
  const objectUrls = [];
  const revoked = [];
  const Url = class extends URL {};
  Url.createObjectURL = (blob) => {
    objectUrls.push(blob);
    return `blob:archive-${objectUrls.length}`;
  };
  Url.revokeObjectURL = (href) => { revoked.push(href); };
  const document = {
    createElement(tag) {
      if (tag !== 'a') return { style: {} };
      return {
        href: '',
        download: '',
        click() { downloads.push({ filename: this.download, href: this.href }); },
        remove() {},
      };
    },
    body: { appendChild() {} },
  };
  const timer = (fn, ms, ...args) => {
    const handle = setTimeout(fn, ms, ...args);
    handle.unref?.();
    return handle;
  };
  const sandbox = {
    URL: Url,
    URLSearchParams,
    Blob,
    AbortController,
    document,
    console,
    setTimeout: timer,
    clearTimeout,
    fetch: (...args) => fetchImpl(...args),
    location: { origin: 'http://localhost', search: '' },
    window: { __ModuleLoader__: { load(module) { loaded = module; } } },
  };
  vm.runInNewContext(readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8'), sandbox);
  const fakeReact = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: (value) => [typeof value === 'function' ? value() : value, () => {}],
    useEffect: () => {},
    useRef: (value) => ({ current: value }),
    Fragment: 'Fragment',
  };
  const plugin = loaded.factory(() => fakeReact);
  const dicts = {};
  const bind = (ns) => (key, params) => {
    let value = dicts[ns]?.en?.[key] ?? key;
    if (params) for (const [name, replacement] of Object.entries(params)) value = String(value).replace(new RegExp(`\\{${name}\\}`, 'g'), String(replacement));
    return value;
  };
  plugin.apply({
    effect: (callback) => callback(),
    locale: {
      getSnapshot: () => ({ active: 'en' }),
      bind,
      register: (ns, messages) => { dicts[ns] = messages; return () => {}; },
      subscribe: () => () => {},
    },
    slots: { inject: (name, callback) => callback(), register: () => () => {} },
  });
  return { T: plugin.__test, downloads, objectUrls, revoked };
}

function walk(node, fn) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) { node.forEach((item) => walk(item, fn)); return; }
  fn(node);
  if (Array.isArray(node.children)) node.children.forEach((item) => walk(item, fn));
}

function find(tree, predicate) {
  let hit = null;
  walk(tree, (node) => { if (!hit && predicate(node)) hit = node; });
  return hit;
}

const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));
const twoFiles = { id: 'm1', subject: 'Reports', attachments: [
  { id: 'a1', name: 'one.pdf', size: 100, contentType: 'application/pdf' },
  { id: 'a2', name: 'two.xlsx', size: 200, contentType: 'application/vnd.ms-excel' },
] };
const zipResponse = (filename = 'Reports.zip', count = 2) => new Response(new Uint8Array([80, 75, 3, 4]), {
  status: 200,
  headers: {
    'content-type': 'application/zip',
    'x-archive-count': String(count),
    'content-disposition': `attachment; filename="attachments.zip"; filename*=UTF-8''${encodeURIComponent(filename)}`,
  },
});

test('attachment shelf keeps its layout and exposes ZIP states without doubling buttons', () => {
  const { T } = loadPlugin(async () => zipResponse());
  const state = { ...T.getState(), message: twoFiles, folder: 'inbox', attachmentStates: {} };
  const reader = T.Reader({ state });
  const children = reader.children.filter(Boolean);
  const attachIndex = children.findIndex((node) => node?.type?.name === 'Attachments');
  const bodyIndex = children.findIndex((node) => node?.props?.className === 'readerbody');
  assert.ok(attachIndex >= 0 && bodyIndex > attachIndex, 'attachment shelf stays before the scrolling body');
  assert.equal(T.dictionaries.zh['reader.archiveAll'], '打包下载全部 {count} 个附件');
  assert.equal(T.t('reader.archiveAll', { count: 2 }), 'Download all 2 as ZIP');

  const block = T.Attachments({ message: twoFiles, states: {}, archive: null });
  const row = find(block, (node) => node.props?.className === 'attach-row');
  assert.deepEqual(row.children.filter(Boolean).map((node) => node.props?.className), ['btn attach-download-all', 'attach-list']);
  const button = find(block, (node) => node.type === 'button' && String(node.props?.className || '').includes('attach-download-all'));
  assert.equal(button.props.title, 'Download all 2 as ZIP');
  assert.equal(button.props['aria-label'], 'Download all 2 as ZIP');
  assert.equal(button.props['aria-busy'], undefined);
  const zipMark = find(button, (node) => node.props?.className === 'attach-zip-mark');
  assert.ok(zipMark);
  assert.equal(zipMark.children.includes('ZIP'), true);

  const packing = T.Attachments({ message: twoFiles, states: {}, archive: { status: 'packing' } });
  const busy = find(packing, (node) => node.type === 'button' && String(node.props?.className || '').includes('attach-download-all'));
  assert.equal(busy.props.disabled, true);
  assert.equal(busy.props['aria-busy'], 'true');
  assert.equal(busy.props.title, 'Packing 2…');
  assert.ok(find(packing, (node) => node.props?.className === 'spin'));

  const failed = T.Attachments({ message: twoFiles, states: {}, archive: { status: 'error' } });
  const retry = find(failed, (node) => node.type === 'button' && String(node.props?.className || '').includes('attach-download-all'));
  assert.equal(Boolean(retry.props.disabled), false);
  assert.match(retry.props.className, /failed/);
  assert.equal(retry.props.title, 'Packing failed. Click to retry.');

  const single = { ...twoFiles, attachments: [twoFiles.attachments[0]] };
  const one = T.Attachments({ message: single, states: {}, archive: null });
  assert.equal(find(one, (node) => String(node.props?.className || '').includes('attach-download-all')), null);
  assert.equal(find(one, (node) => node.props?.className === 'attach-item')?.type, 'button');

  const css = readFileSync(new URL('../public/mail-react.css', import.meta.url), 'utf8');
  for (const needle of [
    '.attach-download-all{position:relative;width:40px;height:40px',
    '.attach-zip-mark{position:absolute',
    '.attach-download-all.failed{',
    '.attach-download-all .spin{',
    'grid-template-columns:repeat(auto-fill,minmax(240px,1fr))',
  ]) assert.ok(css.includes(needle), `attachment CSS missing ${needle}`);
});

test('one click makes one ZIP request, blocks duplicates and produces exactly one save and toast', async () => {
  const requests = [];
  let finish;
  const { T, downloads, objectUrls } = loadPlugin((url, options) => {
    requests.push({ url: String(url), options });
    return new Promise((resolve) => { finish = resolve; });
  });
  T.ui.set((prev) => ({ ...prev, message: twoFiles, selectedId: twoFiles.id }));
  const pending = T.actions.downloadAttachmentArchive(twoFiles);
  assert.equal(T.getState().attachmentArchives.m1.status, 'packing');
  assert.equal(await T.actions.downloadAttachmentArchive(twoFiles), false);
  assert.equal(requests.length, 1);
  assert.equal(downloads.length, 0);

  finish(zipResponse('附件 - 测试.zip', 2));
  assert.equal(await pending, true);
  assert.match(requests[0].url, /\/dsh-flash-mail\/api\/attachments\/archive\?item=m1$/);
  assert.equal(requests[0].options.cache, 'no-store');
  assert.equal(requests[0].options.signal.aborted, false);
  assert.deepEqual(downloads, [{ filename: '附件 - 测试.zip', href: 'blob:archive-1' }]);
  assert.equal(objectUrls.length, 1);
  assert.equal(objectUrls[0].size, 4);
  assert.equal(objectUrls[0].type, 'application/zip');
  assert.equal(T.getState().attachmentArchives.m1, undefined);
  assert.equal(T.getState().toast.message, T.t('reader.archiveDone', { filename: '附件 - 测试.zip', count: 2 }));
  assert.equal(T.getState().toast.error, false);
  assert.equal(T.dictionaries.zh['reader.archiveDone'], '已下载 {filename}，共 {count} 个附件');
});

test('archive failures do not save partial files and leave a retry that can succeed', async () => {
  let respond = async () => new Response(JSON.stringify({
    ok: false, error: { code: 'ATTACHMENT_ARCHIVE_TOO_LARGE', message: 'too large' },
  }), { status: 413, headers: { 'content-type': 'application/json' } });
  const requests = [];
  const { T, downloads } = loadPlugin((...args) => { requests.push(args); return respond(); });
  assert.equal(await T.actions.downloadAttachmentArchive({ ...twoFiles, attachments: [twoFiles.attachments[0]] }), false);
  assert.equal(requests.length, 0, 'a single attachment keeps using the original file download');
  assert.equal(await T.actions.downloadAttachmentArchive(twoFiles), false);
  assert.equal(downloads.length, 0);
  assert.equal(T.getState().attachmentArchives.m1.status, 'error');
  assert.equal(T.getState().toast.error, true);
  assert.match(T.getState().toast.message, /Could not create ZIP/);
  assert.equal(T.getState().toast.message.includes(T.t('error.ATTACHMENT_ARCHIVE_TOO_LARGE')), true);
  respond = async () => zipResponse('Recovered.zip');
  assert.equal(await T.actions.downloadAttachmentArchive(twoFiles), true);
  assert.deepEqual(downloads.map((item) => item.filename), ['Recovered.zip']);

  respond = async () => new Response('<html>not a zip</html>', { status: 200, headers: { 'content-type': 'text/html' } });
  assert.equal(await T.actions.downloadAttachmentArchive(twoFiles), false);
  assert.equal(T.getState().attachmentArchives.m1.message, T.t('reader.archiveInvalid'));
  assert.equal(downloads.length, 1, 'HTML responses are never saved as an archive');

  respond = async () => { throw new TypeError('Failed to fetch'); };
  assert.equal(await T.actions.downloadAttachmentArchive(twoFiles), false);
  assert.equal(T.getState().attachmentArchives.m1.message, T.t('reader.archiveNetwork'));
  assert.equal(T.dictionaries.zh['reader.archiveNetwork'], '无法下载压缩包，请检查连接后重试。');
});

test('archive jobs survive leaving the reader but account changes abort and discard them', async () => {
  let finish;
  const requests = [];
  let { T, downloads, objectUrls } = loadPlugin((url, options) => {
    requests.push({ url: String(url), options });
    return new Promise((resolve) => { finish = resolve; });
  });
  const leaving = T.actions.downloadAttachmentArchive(twoFiles);
  T.actions.backToList();
  assert.equal(T.getState().message, null);
  assert.equal(T.getState().attachmentArchives.m1.status, 'packing');
  finish(zipResponse('Original-mail.zip'));
  assert.equal(await leaving, true);
  assert.deepEqual(downloads.map((item) => item.filename), ['Original-mail.zip']);
  assert.equal(T.getState().attachmentArchives.m1, undefined);
  assert.equal(objectUrls.length, 1);

  let rejectFetch;
  let aborted = false;
  ({ T, downloads, objectUrls } = loadPlugin((_url, options) => new Promise((_resolve, reject) => {
    rejectFetch = reject;
    options.signal.addEventListener('abort', () => {
      aborted = true;
      const error = new Error('aborted');
      error.name = 'AbortError';
      reject(error);
    }, { once: true });
  })));
  T.ui.set((prev) => ({ ...prev, selectedId: twoFiles.id, message: twoFiles, attachmentArchives: { m1: { status: 'packing' } } }));
  const cancelled = T.actions.downloadAttachmentArchive(twoFiles);
  assert.equal(T.getState().attachmentArchives.m1.status, 'packing');
  T.actions.resetMailboxView();
  assert.equal(aborted, true);
  assert.equal(await cancelled, false);
  assert.equal(typeof rejectFetch, 'function');
  assert.equal(Object.keys(T.getState().attachmentArchives).length, 0);
  assert.equal(T.getState().toast.error, false);
  assert.equal(downloads.length, 0);
  assert.equal(objectUrls.length, 0);
});
