// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin
// Modified 2026-12-27: in-panel attachment preview coverage (image, text, PDF, limits, cleanup).
// Modified 2026-12-28: Office attachments are previewable through the Host officeKit PDF conversion.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

function loadPlugin(fetchImpl) {
  let loaded;
  const objectUrls = [];
  const revoked = [];
  const Url = class extends URL {};
  Url.createObjectURL = (blob) => {
    objectUrls.push(blob);
    return `blob:preview-${objectUrls.length}`;
  };
  Url.revokeObjectURL = (href) => {
    revoked.push(href);
  };
  const sandbox = {
    URL: Url,
    URLSearchParams,
    Blob,
    AbortController,
    TextDecoder,
    TextEncoder,
    console,
    setTimeout,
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
    createContext: (defaultValue) => ({ defaultValue, Provider: 'ContextProvider' }),
    useContext: (context) => (context ? context.defaultValue : undefined),
    Fragment: 'Fragment',
  };
  const plugin = loaded.factory(() => fakeReact);
  const dicts = {};
  const bind = (ns) => (key, params) => {
    let value = dicts[ns]?.en?.[key] ?? key;
    if (params) {
      for (const [name, replacement] of Object.entries(params)) {
        value = String(value).replace(new RegExp(`\\{${name}\\}`, 'g'), String(replacement));
      }
    }
    return value;
  };
  plugin.apply({
    effect: (callback) => callback(),
    locale: {
      getSnapshot: () => ({ active: 'en' }),
      bind,
      register: (ns, messages) => {
        dicts[ns] = messages;
        return () => {};
      },
      subscribe: () => () => {},
    },
    slots: { inject: (_name, callback) => callback(), register: () => () => {} },
  });
  return { T: plugin.__test, objectUrls, revoked };
}

function walk(node, fn) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    node.forEach((item) => walk(item, fn));
    return;
  }
  fn(node);
  if (Array.isArray(node.children)) node.children.forEach((item) => walk(item, fn));
}

function find(tree, predicate) {
  let hit = null;
  walk(tree, (node) => {
    if (!hit && predicate(node)) hit = node;
  });
  return hit;
}

function findAll(tree, predicate) {
  const hits = [];
  walk(tree, (node) => {
    if (predicate(node)) hits.push(node);
  });
  return hits;
}

const tick = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));

test('attachment preview eligibility covers images, text, PDF and Office, but not archives or HEIC/TIFF', () => {
  const { T } = loadPlugin(async () => new Response('x'));
  assert.equal(T.attachmentPreviewKind({ name: 'photo.PNG', contentType: 'image/png' }).kind, 'image');
  assert.equal(T.attachmentPreviewKind({ name: 'vector.svg', contentType: 'image/svg+xml' }).kind, 'image');
  assert.equal(T.attachmentPreviewKind({ name: 'report.pdf', contentType: 'application/pdf' }).kind, 'pdf');
  assert.equal(T.attachmentPreviewKind({ name: 'notes.txt', contentType: 'text/plain' }).kind, 'text');
  assert.equal(T.attachmentPreviewKind({ name: 'rows.csv', contentType: 'text/csv' }).kind, 'text');
  assert.equal(T.attachmentPreviewKind({ name: 'data.json', contentType: 'application/json' }).kind, 'text');
  assert.equal(T.attachmentPreviewKind({ name: 'report.docx', contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }).kind, 'office');
  assert.equal(T.attachmentPreviewKind({ name: 'sheet.xlsx', contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }).kind, 'office');
  assert.equal(T.attachmentPreviewKind({ name: 'slides.pptx', contentType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' }).kind, 'office');
  assert.equal(T.attachmentPreviewKind({ name: 'legacy.doc', contentType: 'application/msword' }).kind, 'office');
  assert.equal(T.attachmentPreviewKind({ name: 'no-extension', contentType: 'application/vnd.ms-excel' }).kind, 'office');
  assert.equal(T.attachmentPreviewKind({ name: 'bundle.zip', contentType: 'application/zip' }), null);
  assert.equal(T.attachmentPreviewKind({ name: 'photo.heic', contentType: 'image/heic' }), null);
  assert.equal(T.attachmentPreviewKind({ name: 'scan.tiff', contentType: 'image/tiff' }), null);

  const block = T.Attachments({
    message: {
      id: 'm1',
      attachments: [
        { id: 'img', name: 'photo.png', contentType: 'image/png', size: 100 },
        { id: 'doc', name: 'report.docx', contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', size: 200 },
        { id: 'txt', name: 'notes.txt', contentType: 'text/plain', size: 50 },
      ],
    },
    states: {},
    archive: null,
  });
  const previewButtons = findAll(block, (node) => node.type === 'button' && String(node.props?.className || '').includes('attach-preview'));
  assert.equal(previewButtons.length, 3);
  const downloadItems = findAll(block, (node) => node.type === 'button' && String(node.props?.className || '').includes('attach-item'));
  assert.equal(downloadItems.length, 3, 'download buttons remain for every attachment');
  assert.match(previewButtons[0].props['aria-label'], /photo\.png/);
});

test('text preview decodes UTF-8 and UTF-16 as plain text without interpreting HTML', async () => {
  const calls = [];
  const fetch = async (url, options = {}) => {
    calls.push({ href: String(url), signal: options.signal });
    const parsed = new URL(String(url));
    const attachment = parsed.searchParams.get('attachment');
    if (attachment === 'utf16') {
      const text = '你好 UTF16';
      const bytes = new Uint8Array(2 + text.length * 2);
      bytes[0] = 0xff;
      bytes[1] = 0xfe;
      for (let i = 0; i < text.length; i += 1) {
        const code = text.charCodeAt(i);
        bytes[2 + i * 2] = code & 0xff;
        bytes[3 + i * 2] = code >> 8;
      }
      return new Response(bytes, { status: 200, headers: { 'content-type': 'text/plain' } });
    }
    return new Response(new TextEncoder().encode('<h1>Hello</h1> & world'), {
      status: 200,
      headers: { 'content-type': 'text/plain' },
    });
  };
  const { T } = loadPlugin(fetch);
  const file = { id: 'txt1', name: 'notes.txt', contentType: 'text/plain', size: 64 };
  assert.equal(await T.openAttachmentPreview(file, 'm1'), true);
  let state = T.ui.getSnapshot();
  assert.equal(state.attachmentPreview.open, true);
  assert.equal(state.attachmentPreview.kind, 'text');
  assert.equal(state.attachmentPreview.text, '<h1>Hello</h1> & world');
  assert.equal(state.attachmentPreview.url, '');
  assert.equal(calls.length, 1);
  assert.ok(calls[0].href.includes('/dsh-flash-mail/api/attachment'));
  assert.ok(calls[0].href.includes('item=m1'));
  assert.ok(calls[0].href.includes('attachment=txt1'));

  let tree = T.AttachmentPreview({ state });
  const pre = find(tree, (node) => node.type === 'pre' && String(node.props?.className || '').includes('attachment-preview-text'));
  assert.ok(pre);
  assert.equal(pre.children.join(''), '<h1>Hello</h1> & world');
  assert.equal(find(tree, (node) => node.type === 'iframe'), null);
  assert.equal(find(tree, (node) => node.type === 'script'), null);

  T.closeAttachmentPreview();
  assert.equal(T.ui.getSnapshot().attachmentPreview.open, false);

  const utf16 = { id: 'utf16', name: 'utf16.txt', contentType: 'text/plain', size: 40 };
  assert.equal(await T.openAttachmentPreview(utf16, 'm1'), true);
  state = T.ui.getSnapshot();
  assert.equal(state.attachmentPreview.text, '你好 UTF16');
  T.closeAttachmentPreview();

  // Very large text is truncated and the notice is rendered.
  const hugeText = 'a'.repeat(200001);
  const hugeFetch = async () => new Response(new TextEncoder().encode(hugeText), { status: 200 });
  const huge = loadPlugin(hugeFetch);
  assert.equal(await huge.T.openAttachmentPreview({ id: 'long', name: 'long.txt', contentType: 'text/plain', size: 5 }, 'm1'), true);
  const hugeState = huge.T.ui.getSnapshot();
  assert.equal(hugeState.attachmentPreview.text.length, 200000);
  assert.equal(hugeState.attachmentPreview.textTruncated, true);
  tree = huge.T.AttachmentPreview({ state: hugeState });
  assert.ok(find(tree, (node) => node.props?.className === 'attachment-preview-note'));
  huge.T.closeAttachmentPreview();
});

test('image, SVG and PDF previews use Blob URLs and release them on close', async () => {
  const bodies = {
    img: new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
    svg: new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'),
    pdf: new TextEncoder().encode('%PDF-1.7'),
  };
  const fetch = async (url) => {
    const attachment = new URL(String(url)).searchParams.get('attachment');
    return new Response(bodies[attachment] || new Uint8Array(), { status: 200 });
  };
  const { T, objectUrls, revoked } = loadPlugin(fetch);

  assert.equal(await T.openAttachmentPreview({ id: 'img', name: 'photo.png', contentType: 'image/png', size: 4 }, 'm1'), true);
  let state = T.ui.getSnapshot();
  assert.equal(state.attachmentPreview.kind, 'image');
  assert.equal(state.attachmentPreview.url, 'blob:preview-1');
  assert.equal(objectUrls[0].type, 'image/png');
  let tree = T.AttachmentPreview({ state });
  const image = find(tree, (node) => node.type === 'img');
  assert.ok(image);
  assert.equal(image.props.src, 'blob:preview-1');
  assert.equal(image.props.alt, 'photo.png');
  assert.equal(find(tree, (node) => node.type === 'iframe'), null);
  const closeButton = find(
    tree,
    (node) => node.type === 'button' && String(node.props?.className || '').includes('attachment-preview-close'),
  );
  assert.ok(closeButton);
  closeButton.props.onClick();
  assert.deepEqual(revoked, ['blob:preview-1']);
  assert.equal(T.ui.getSnapshot().attachmentPreview.open, false);

  assert.equal(await T.openAttachmentPreview({ id: 'svg', name: 'vector.svg', contentType: 'image/svg+xml', size: 20 }, 'm1'), true);
  state = T.ui.getSnapshot();
  assert.equal(state.attachmentPreview.kind, 'image');
  assert.equal(objectUrls.at(-1).type, 'image/svg+xml', 'SVG is only used in a static img context');
  tree = T.AttachmentPreview({ state });
  assert.ok(find(tree, (node) => node.type === 'img'));
  assert.equal(find(tree, (node) => node.type === 'script'), null);
  T.closeAttachmentPreview();
  assert.ok(revoked.includes('blob:preview-2'));

  assert.equal(await T.openAttachmentPreview({ id: 'pdf', name: 'doc.pdf', contentType: 'application/pdf', size: 8 }, 'm1'), true);
  state = T.ui.getSnapshot();
  assert.equal(state.attachmentPreview.kind, 'pdf');
  assert.equal(state.attachmentPreview.url, 'blob:preview-3');
  assert.equal(objectUrls.at(-1).type, 'application/pdf');
  tree = T.AttachmentPreview({ state });
  const embed = find(tree, (node) => node.type === 'embed');
  assert.ok(embed);
  assert.equal(embed.props.type, 'application/pdf');
  assert.equal(embed.props.src, 'blob:preview-3');
  assert.equal(find(tree, (node) => node.type === 'iframe'), null);
  assert.ok(JSON.stringify(tree).includes(T.dictionaries.en['preview.pdfHint']));
  T.closeAttachmentPreview();
  assert.ok(revoked.includes('blob:preview-3'));
  assert.equal(T.ui.getSnapshot().attachmentPreview.open, false);
});

test('Office preview requests PDF conversion, renders an embed and keeps the original download name', async () => {
  const calls = [];
  const fetch = async (url) => {
    const parsed = new URL(String(url));
    calls.push(parsed);
    assert.equal(parsed.pathname, '/dsh-flash-mail/api/attachment/preview');
    return new Response(new TextEncoder().encode('%PDF-1.7'), {
      status: 200,
      headers: { 'content-type': 'application/pdf', 'content-length': '8' },
    });
  };
  const { T, objectUrls, revoked } = loadPlugin(fetch);
  const file = {
    id: 'doc1',
    name: 'report.docx',
    contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    size: 200,
  };
  assert.equal(await T.openAttachmentPreview(file, 'm1'), true);
  const state = T.ui.getSnapshot();
  assert.equal(state.attachmentPreview.kind, 'office');
  assert.equal(state.attachmentPreview.mime, file.contentType);
  assert.equal(state.attachmentPreview.name, 'report.docx');
  assert.equal(objectUrls.at(-1).type, 'application/pdf');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].searchParams.get('item'), 'm1');
  assert.equal(calls[0].searchParams.get('attachment'), 'doc1');

  const tree = T.AttachmentPreview({ state });
  const embed = find(tree, (node) => node.type === 'embed');
  assert.ok(embed);
  assert.equal(embed.props.type, 'application/pdf');
  assert.equal(embed.props.src, state.attachmentPreview.url);
  assert.ok(JSON.stringify(tree).includes(T.dictionaries.en['preview.pdfHint']));
  assert.ok(JSON.stringify(tree).includes(T.dictionaries.en['reader.fileWord']));
  T.closeAttachmentPreview();
  assert.ok(revoked.includes(state.attachmentPreview.url));
});

test('Office preview surfaces conversion errors and retries through the converted endpoint', async () => {
  let fail = true;
  const calls = [];
  const fetch = async (url) => {
    calls.push(new URL(String(url)));
    if (fail) {
      return new Response(JSON.stringify({ ok: false, error: { code: 'OFFICE_PREVIEW_BUSY', message: 'busy' } }), {
        status: 429,
        headers: { 'content-type': 'application/json' },
      });
    }
    return new Response(new TextEncoder().encode('%PDF-1.7'), {
      status: 200,
      headers: { 'content-type': 'application/pdf' },
    });
  };
  const { T, objectUrls } = loadPlugin(fetch);
  const file = {
    id: 'sheet1',
    name: 'sheet.xlsx',
    contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    size: 20,
  };
  assert.equal(await T.openAttachmentPreview(file, 'm1'), false);
  let state = T.ui.getSnapshot();
  assert.equal(state.attachmentPreview.error?.code, 'OFFICE_PREVIEW_BUSY');
  let tree = T.AttachmentPreview({ state });
  assert.ok(JSON.stringify(tree).includes(T.dictionaries.en['error.OFFICE_PREVIEW_BUSY']));
  const retry = find(
    tree,
    (node) => node.type === 'button' && String(node.props?.className || '').includes('attachment-preview-retry'),
  );
  assert.ok(retry);
  fail = false;
  retry.props.onClick();
  await tick(30);
  state = T.ui.getSnapshot();
  assert.equal(state.attachmentPreview.error, null);
  assert.equal(state.attachmentPreview.kind, 'office');
  assert.equal(state.attachmentPreview.mime, file.contentType);
  assert.equal(objectUrls.at(-1).type, 'application/pdf');
  assert.equal(calls.length, 2);
  assert.equal(calls[1].pathname, '/dsh-flash-mail/api/attachment/preview');
  T.closeAttachmentPreview();
});

test('Office preview explains a disabled Host feature and shows the enable-or-download hint', async () => {
  const fetch = async () => new Response(JSON.stringify({
    ok: false,
    error: { code: 'OFFICE_PREVIEW_DISABLED', message: 'disabled' },
  }), {
    status: 503,
    headers: { 'content-type': 'application/json' },
  });
  const { T } = loadPlugin(fetch);
  const file = {
    id: 'slides1',
    name: 'slides.pptx',
    contentType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    size: 20,
  };
  assert.equal(await T.openAttachmentPreview(file, 'm1'), false);
  const state = T.ui.getSnapshot();
  assert.equal(state.attachmentPreview.error?.code, 'OFFICE_PREVIEW_DISABLED');
  const tree = T.AttachmentPreview({ state });
  const text = JSON.stringify(tree);
  assert.ok(text.includes(T.dictionaries.en['error.OFFICE_PREVIEW_DISABLED']));
  assert.ok(text.includes(T.dictionaries.en['preview.officeHint']));
  assert.ok(text.includes(T.dictionaries.en['reader.filePpt']));
  assert.ok(find(tree, (node) => node.type === 'button' && String(node.props?.className || '').includes('attachment-preview-retry')));
  assert.ok(find(tree, (node) => node.type === 'button' && String(node.props?.className || '').includes('attachment-preview-download')));
  T.closeAttachmentPreview();
});

test('Office conversion failures stop suggesting the Host switch and disguised formats get their own message', async () => {
  for (const [code, status] of [['OFFICE_PREVIEW_FAILED', 422], ['OFFICE_PREVIEW_NOT_OFFICE', 422]]) {
    const fetch = async () => new Response(JSON.stringify({ ok: false, error: { code, message: code } }), {
      status,
      headers: { 'content-type': 'application/json' },
    });
    const { T } = loadPlugin(fetch);
    const file = { id: 'sheet1', name: 'sheet.xls', contentType: 'application/vnd.ms-excel', size: 20 };
    assert.equal(await T.openAttachmentPreview(file, 'm1'), false);
    const state = T.ui.getSnapshot();
    assert.equal(state.attachmentPreview.error?.code, code);
    const tree = T.AttachmentPreview({ state });
    const text = JSON.stringify(tree);
    assert.ok(text.includes(T.dictionaries.en[`error.${code}`]));
    assert.ok(!text.includes(T.dictionaries.en['preview.officeHint']), `${code} must not show the enable-Host hint`);
    T.closeAttachmentPreview();
  }
});

test('preview rejects oversized files, surfaces fetch errors and retries successfully', async () => {
  let calls = 0;
  let fail = true;
  const fetch = async () => {
    calls += 1;
    if (fail) {
      return new Response(JSON.stringify({ ok: false, error: { code: 'ATTACHMENT_NOT_FOUND', message: 'gone' } }), {
        status: 404,
        headers: { 'content-type': 'application/json' },
      });
    }
    return new Response(new TextEncoder().encode('ok'), { status: 200 });
  };
  const { T } = loadPlugin(fetch);

  assert.equal(
    await T.openAttachmentPreview({ id: 'huge', name: 'big.txt', contentType: 'text/plain', size: 3 * 1024 * 1024 }, 'm1'),
    false,
  );
  assert.equal(calls, 0, 'an oversized file is rejected before fetching');
  let state = T.ui.getSnapshot();
  assert.equal(state.attachmentPreview.open, true);
  assert.equal(state.attachmentPreview.error?.code, 'ATTACHMENT_PREVIEW_TOO_LARGE');
  let tree = T.AttachmentPreview({ state });
  assert.ok(find(tree, (node) => node.props?.className === 'attachment-preview-state error'));
  assert.equal(find(tree, (node) => node.props?.className === 'attachment-preview-retry'), null);
  assert.ok(find(tree, (node) => node.type === 'button' && String(node.props?.className || '').includes('attachment-preview-download')));
  T.closeAttachmentPreview();

  const file = { id: 'small', name: 'small.txt', contentType: 'text/plain', size: 10 };
  assert.equal(await T.openAttachmentPreview(file, 'm1'), false);
  state = T.ui.getSnapshot();
  assert.equal(state.attachmentPreview.loading, false);
  assert.equal(state.attachmentPreview.error?.code, 'ATTACHMENT_NOT_FOUND');
  tree = T.AttachmentPreview({ state });
  const retry = find(
    tree,
    (node) => node.type === 'button' && String(node.props?.className || '').includes('attachment-preview-retry'),
  );
  assert.ok(retry);
  fail = false;
  retry.props.onClick();
  await tick(30);
  state = T.ui.getSnapshot();
  assert.equal(state.attachmentPreview.error, null);
  assert.equal(state.attachmentPreview.text, 'ok');
  assert.equal(state.attachmentPreview.loading, false);
  T.closeAttachmentPreview();
});

test('closing a pending preview aborts it and never creates a Blob URL', async () => {
  let release;
  let receivedSignal;
  const fetch = (_url, options = {}) => {
    receivedSignal = options.signal;
    return new Promise((resolve) => {
      release = () => resolve(new Response(new Uint8Array([1, 2, 3]), { status: 200 }));
    });
  };
  const { T, objectUrls } = loadPlugin(fetch);
  const pending = T.openAttachmentPreview({ id: 'slow', name: 'slow.png', contentType: 'image/png', size: 3 }, 'm1');
  assert.equal(T.ui.getSnapshot().attachmentPreview.loading, true);
  T.closeAttachmentPreview();
  assert.equal(receivedSignal?.aborted, true);
  release();
  await pending;
  assert.equal(objectUrls.length, 0);
  const state = T.ui.getSnapshot();
  assert.equal(state.attachmentPreview.open, false);
  assert.equal(state.attachmentPreview.loading, false);
});
