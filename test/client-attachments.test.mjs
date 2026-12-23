// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin
// Modified 2026-12-23: pinned attachment shelf and one-click download-all coverage.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

function loadPlugin(fetch) {
  let loaded;
  const clicks = [];
  const document = {
    createElement(tag) {
      if (tag !== 'a') return { style: {} };
      return { href: '', download: '', click() { clicks.push(this.download); }, remove() {} };
    },
    body: { appendChild() {} },
  };
  const timer = (fn, ms, ...args) => { const handle = setTimeout(fn, ms, ...args); handle.unref?.(); return handle; };
  const sandbox = { URL, URLSearchParams, Blob, document, console, setTimeout: timer, clearTimeout, fetch, location: { origin: 'http://localhost', search: '' }, window: { __ModuleLoader__: { load(module) { loaded = module; } } } };
  vm.runInNewContext(readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8'), sandbox);
  const fakeReact = { createElement: (type, props, ...children) => ({ type, props, children }), useState: (value) => [typeof value === 'function' ? value() : value, () => {}], useEffect: () => {}, useRef: (value) => ({ current: value }), Fragment: 'Fragment' };
  const plugin = loaded.factory(() => fakeReact);
  const dicts = {};
  const bind = (ns) => (key, params) => {
    let value = dicts[ns]?.en?.[key] ?? key;
    if (params) for (const [name, replacement] of Object.entries(params)) value = String(value).replace(new RegExp(`\\{${name}\\}`, 'g'), String(replacement));
    return value;
  };
  plugin.apply({ effect: (cb) => cb(), locale: { getSnapshot: () => ({ active: 'en' }), bind, register: (ns, messages) => { dicts[ns] = messages; return () => {}; }, subscribe: () => () => {} }, slots: { inject: (name, cb) => cb(), register: () => () => {} } });
  return { T: plugin.__test, clicks };
}
function walk(node, fn) { if (!node || typeof node !== 'object') return; if (Array.isArray(node)) { node.forEach((item) => walk(item, fn)); return; } fn(node); if (Array.isArray(node.children)) node.children.forEach((item) => walk(item, fn)); }
function find(tree, pred) { let hit = null; walk(tree, (node) => { if (!hit && pred(node)) hit = node; }); return hit; }
function textOf(node) { if (node === null || node === undefined) return ''; if (typeof node !== 'object') return String(node); if (Array.isArray(node)) return node.map(textOf).join(' '); return textOf(node.children); }
const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

test('attachments are pinned above the scrollable body and header offers Download all instead of 点击下载', () => {
  const { T } = loadPlugin(async () => ({ ok: true }));
  const message = { id: 'm1', subject: 'Attachments', from: { name: 'Alice', email: 'alice@example.com' }, attachments: [
    { id: 'a1', name: 'one.pdf', size: 100, contentType: 'application/pdf' },
    { id: 'a2', name: 'two.xlsx', size: 200, contentType: 'application/vnd.ms-excel' },
  ] };
  const reader = T.Reader({ state: { ...T.getState(), message, folder: 'inbox', attachmentStates: {}, attachmentAllBusy: true } });
  const children = reader.children.filter(Boolean);
  const attachIndex = children.findIndex((node) => node?.type?.name === 'Attachments');
  const bodyIndex = children.findIndex((node) => node?.props?.className === 'readerbody');
  assert.ok(attachIndex >= 0);
  assert.ok(bodyIndex > attachIndex, 'attachment shelf is a sibling before the scrolling readerbody');
  const block = T.Attachments({ message, states: {}, allBusy: true });
  assert.equal(JSON.stringify(block).includes('点击下载'), false);
  assert.equal(T.t('reader.downloadAllN', { count: 2 }), 'Download all 2 attachment(s)');
  assert.equal(find(block, (node) => String(node.props?.className || '').includes('attach-head')), null, 'no 附件 N 个 header text row');
  assert.equal(find(block, (node) => String(node.props?.className || '').includes('attach-title')), null);
  const row = find(block, (node) => node.props?.className === 'attach-row');
  assert.ok(row);
  assert.deepEqual(row.children.filter(Boolean).map((node) => node.props?.className), ['attach-list', 'btn attach-download-all']);
  const all = find(block, (node) => node.type === 'button' && String(node.props?.className || '').includes('attach-download-all'));
  assert.ok(all);
  assert.equal(all.props.title, T.t('reader.downloadingAll'));
  assert.equal(all.props['aria-label'], T.t('reader.downloadingAll'));
  assert.equal(all.props.disabled, true);
  const css = readFileSync(new URL('../public/mail-react.css', import.meta.url), 'utf8');
  for (const needle of [
    '.reader .attach-block{flex:none;margin:0;',
    'max-height:min(230px,40vh)',
    '.reader .attach-row{display:flex;align-items:center;gap:10px;width:100%;min-height:0;flex:1;overflow:hidden}',
    '.reader .attach-download-all{width:40px;height:40px;padding:0;margin-left:0;align-self:center;flex-shrink:0}',
    '.reader .attach-list{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:8px;flex:1;min-width:0;min-height:0;overflow-y:auto',
  ]) assert.ok(css.includes(needle), `attachment CSS missing ${needle}`);
  assert.equal(T.dictionaries.zh['reader.downloadAllN'], '一键下载全部{count}个附件');
});

test('one click downloads every attachment sequentially, summarizes success and resets bulk busy', async () => {
  const calls = [];
  const fetch = async (url) => {
    const href = String(url);
    calls.push(href);
    const bytes = new Uint8Array([1, 2, 3]).buffer;
    return new Response(bytes, { status: 200, headers: { 'content-type': 'application/octet-stream', 'content-length': '3' } });
  };
  const { T, clicks } = loadPlugin(fetch);
  const message = { id: 'm1', subject: 'Attachments', from: { name: 'Alice', email: 'alice@example.com' }, attachments: [
    { id: 'a1', name: 'one.pdf', size: 3, contentType: 'application/pdf' },
    { id: 'a2', name: 'two.xlsx', size: 3, contentType: 'application/vnd.ms-excel' },
  ] };
  T.ui.set((prev) => ({ ...prev, message, selectedId: 'm1', folder: 'inbox', attachmentStates: {}, attachmentAllBusy: false }));
  const block = T.Attachments({ message, states: T.getState().attachmentStates, allBusy: false });
  const all = find(block, (node) => node.type === 'button' && String(node.props?.className || '').includes('attach-download-all'));
  assert.ok(all);
  assert.equal(all.props.title, T.t('reader.downloadAllN', { count: 2 }));
  assert.equal(all.props['aria-label'], T.t('reader.downloadAllN', { count: 2 }));
  assert.equal(textOf(all).includes('Download all'), false, 'button is icon-only; explanation is in title/aria-label');
  all.props.onClick();
  for (let index = 0; index < 120 && (T.getState().attachmentAllBusy || clicks.length < 2); index += 1) await tick(5);
  assert.equal(calls.length, 2);
  assert.match(calls[0], /attachment=a1/);
  assert.match(calls[1], /attachment=a2/);
  assert.deepEqual(clicks, ['one.pdf', 'two.xlsx']);
  assert.equal(T.getState().attachmentAllBusy, false);
  assert.equal(T.getState().attachmentStates.a1.status, 'done');
  assert.equal(T.getState().attachmentStates.a2.status, 'done');
  assert.equal(T.getState().toast.message, T.t('reader.downloadAllDone', { count: 2 }));
  assert.equal(T.dictionaries.zh['reader.downloadAllDone'], '已发起 {count} 个附件下载');
});
