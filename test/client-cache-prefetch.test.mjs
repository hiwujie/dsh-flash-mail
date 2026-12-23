// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin
// Client coverage for cache-first list entry, message snapshots and next-unread prefetch targeting.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

function loadPlugin(fetch) {
  let loaded;
  const sandbox = { URL, URLSearchParams, console, setTimeout, clearTimeout, fetch, location: { origin: 'http://localhost', search: '' }, window: { __ModuleLoader__: { load(module) { loaded = module; } } } };
  vm.runInNewContext(readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8'), sandbox);
  const fakeReact = { createElement: (type, props, ...children) => ({ type, props, children }), useState: (value) => [typeof value === 'function' ? value() : value, () => {}], useEffect: () => {}, useRef: (value) => ({ current: value }), Fragment: 'Fragment' };
  const plugin = loaded.factory(() => fakeReact);
  const dicts = {};
  const bind = (ns) => (key, params) => {
    let value = dicts[ns]?.en?.[key] ?? key;
    if (params) for (const [name, replacement] of Object.entries(params)) value = String(value).replace(new RegExp(`\{${name}\}`, 'g'), String(replacement));
    return value;
  };
  plugin.apply({ effect: (cb) => cb(), locale: { getSnapshot: () => ({ active: 'en' }), bind, register: (ns, messages) => { dicts[ns] = messages; return () => {}; }, subscribe: () => () => {} }, slots: { inject: (name, cb) => cb(), register: () => () => {} } });
  return plugin.__test;
}
function json(payload) { return { ok: true, status: 200, json: async () => payload }; }
function baseState(T, overrides = {}) {
  return {
    ...T.getState(),
    booted: true, accountLoaded: true, connected: true, loading: false, loadingMore: false,
    account: { id: 'a1', configured: true, email: 'me@example.com', receiveProtocol: 'imap' },
    accounts: [{ id: 'a1', configured: true, email: 'me@example.com', receiveProtocol: 'imap' }],
    activeId: 'a1', view: 'mail', folder: 'inbox', items: [], total: 0, unread: 0,
    ...overrides,
  };
}
const tick = (ms = 10) => new Promise((resolve) => setTimeout(resolve, ms));

test('reloadMailbox shows cached rows before the live status resolves and refreshes only when counts change', async () => {
  const calls = [];
  let resolveStatus;
  const liveStatus = new Promise((resolve) => { resolveStatus = resolve; });
  const fetch = async (url) => {
    const href = String(url);
    calls.push(href);
    if (href.includes('/api/unread?cacheOnly=1')) {
      return json({ ok: true, cached: true, account: { id: 'a1', configured: true, email: 'me@example.com' }, connected: true, unreadCount: 2, totalCount: 1, folderName: 'INBOX', syncedAt: '2026-12-23T00:00:00.000Z' });
    }
    if (href.includes('/api/messages')) {
      const refreshed = href.includes('refresh=1');
      return json({ items: [{ id: 'm1', subject: refreshed ? 'New' : 'Cached', isRead: true, hasAttachments: false }], total: 1, offset: 0, limit: 30, folder: 'inbox' });
    }
    if (href.includes('/api/status')) return liveStatus;
    throw new Error(`unexpected ${href}`);
  };
  const T = loadPlugin(fetch);
  T.ui.set(() => baseState(T, { status: { unreadCount: 2, totalCount: 1 } }));
  const finished = await Promise.race([
    T.actions.reloadMailbox({ preferCache: true, keepItems: true }).then(() => true),
    tick(150).then(() => false),
  ]);
  assert.equal(finished, true, 'cache-first reload must not wait for live /api/status');
  let state = T.getState();
  assert.equal(state.items[0].subject, 'Cached');
  assert.equal(state.loading, false);
  assert.equal(state.status.unreadCount, 2);
  assert.equal(state.unread, 2);
  assert.equal(calls.some((href) => href.includes('/api/status')), true, 'live status runs in the background');

  resolveStatus(json({ account: { id: 'a1', configured: true, email: 'me@example.com' }, connected: true, unreadCount: 3, totalCount: 3 }));
  let refreshed = false;
  for (let i = 0; i < 60; i += 1) {
    await tick(5);
    if (calls.some((href) => href.includes('/api/messages') && href.includes('refresh=1'))) { refreshed = true; break; }
  }
  assert.equal(refreshed, true, 'changed live counts force a keep-items list refresh');
  await tick(30);
  state = T.getState();
  assert.equal(state.items[0].subject, 'New');
  assert.equal(state.status.unreadCount, 3);
  T.actions.clearPrefetchSchedule();
});

test('unread cacheOnly exposes cached status and falls back to a live status without blocking', async () => {
  let statusCalls = 0;
  const fetch = async (url) => {
    const href = String(url);
    if (href.includes('/api/unread?cacheOnly=1')) {
      return json({ ok: true, cached: true, account: { id: 'a1', configured: true, email: 'me@example.com' }, connected: true, unreadCount: 4, totalCount: 9 });
    }
    if (href.includes('/api/status')) { statusCalls += 1; return json({ account: { id: 'a1', configured: true, email: 'me@example.com' }, connected: true, unreadCount: 5, totalCount: 10 }); }
    throw new Error(`unexpected ${href}`);
  };
  const T = loadPlugin(fetch);
  T.ui.set(() => baseState(T));
  const cached = await T.actions.loadStatus({ cacheOnly: true });
  assert.equal(cached.ok, true);
  assert.equal(T.getState().status.unreadCount, 4);
  assert.equal(statusCalls, 0, 'cacheOnly never calls the live status endpoint');
  const live = await T.actions.loadStatus();
  assert.equal(live.ok, true);
  assert.equal(statusCalls, 1);
  assert.equal(T.getState().status.unreadCount, 5);
});

test('selectMessage reuses a client snapshot immediately, refreshes in the background and keeps it on failure', async () => {
  let messageCalls = 0;
  let mode = 'first';
  let resolveSecond;
  const fetch = async (url) => {
    const href = String(url);
    if (!href.includes('/api/message?')) throw new Error(`unexpected ${href}`);
    messageCalls += 1;
    if (mode === 'first') return json({ id: 'm1', subject: 'Hello', bodyType: 'TEXT', body: 'First body', isRead: true, attachments: [] });
    if (mode === 'second') return new Promise((resolve) => { resolveSecond = resolve; });
    throw new Error('network down');
  };
  const T = loadPlugin(fetch);
  T.ui.set(() => baseState(T, { items: [{ id: 'm1', subject: 'Hello', isRead: true, hasAttachments: false }], total: 1 }));
  await T.actions.selectMessage('m1');
  assert.equal(T.getState().message.body, 'First body');
  assert.equal(messageCalls, 1);
  T.actions.backToList();
  assert.equal(T.getState().message, null);

  mode = 'second';
  const pending = T.actions.selectMessage('m1');
  assert.equal(T.getState().selectedId, 'm1');
  assert.equal(T.getState().message.body, 'First body', 'cached snapshot is shown synchronously');
  assert.equal(T.getState().readerLoading, false, 'no loading skeleton for a cached message');
  assert.equal(messageCalls, 2, 'a background freshness request still runs');
  resolveSecond(json({ id: 'm1', subject: 'Hello', bodyType: 'TEXT', body: 'Second body', isRead: true, attachments: [] }));
  await pending;
  assert.equal(T.getState().message.body, 'Second body');
  T.actions.backToList();

  mode = 'fail';
  await T.actions.selectMessage('m1');
  assert.equal(T.getState().selectedId, 'm1');
  assert.equal(T.getState().message.body, 'Second body', 'a failed background refresh must not blank the cached reader');
  T.actions.backToList();
  T.actions.clearPrefetchSchedule();
});

test('prefetch targets only the next unread message in the loaded list, falling back to the first unread', async () => {
  const prefetchCalls = [];
  const fetch = async (url, options = {}) => {
    if (String(url).includes('/api/message/prefetch')) {
      prefetchCalls.push(JSON.parse(options.body));
      return json({ ok: true, cached: false, prefetched: true });
    }
    throw new Error(`unexpected ${url}`);
  };
  const T = loadPlugin(fetch);
  const items = [
    { id: 'm1', isRead: true, subject: 'read 1' },
    { id: 'm2', isRead: false, subject: 'unread 2' },
    { id: 'm3', isRead: false, subject: 'unread 3' },
    { id: 'm4', isRead: true, subject: 'read 4' 
    },
  ];
  T.ui.set(() => baseState(T, { items, selectedId: 'm1', total: 4 }));
  assert.equal(T.actions.messagePrefetchTarget(T.getState()).id, 'm2');
  T.ui.set((prev) => ({ ...prev, selectedId: 'm2' }));
  assert.equal(T.actions.messagePrefetchTarget(T.getState()).id, 'm3');
  T.ui.set((prev) => ({ ...prev, selectedId: 'm3' }));
  assert.equal(T.actions.messagePrefetchTarget(T.getState()).id, 'm2', 'no later unread falls back to the first unread');
  T.ui.set((prev) => ({ ...prev, selectedId: '' }));
  assert.equal(T.actions.messagePrefetchTarget(T.getState()).id, 'm2');
  T.ui.set((prev) => ({ ...prev, account: { ...prev.account, receiveProtocol: 'pop3' } }));
  assert.equal(T.actions.messagePrefetchTarget(T.getState()), null, 'POP3 must not trigger body prefetch');
  T.ui.set((prev) => ({ ...prev, account: { ...prev.account, receiveProtocol: 'imap' }, items: items.map((item) => ({ ...item, isRead: true })) }));
  assert.equal(T.actions.messagePrefetchTarget(T.getState()), null, 'no unread means no prefetch');

  T.ui.set(() => baseState(T, { items, selectedId: 'm1', total: 4 }));
  assert.equal(await T.actions.runMessagePrefetch(), true);
  assert.deepEqual(prefetchCalls, [{ account: 'a1', id: 'm2' }]);
  assert.equal(await T.actions.runMessagePrefetch(), false, 'the same target is requested only once');
  assert.equal(prefetchCalls.length, 1);
  T.ui.set((prev) => ({ ...prev, selectedId: 'm2' }));
  assert.equal(await T.actions.runMessagePrefetch(), true);
  assert.deepEqual(prefetchCalls[1], { account: 'a1', id: 'm3' });
  assert.equal(prefetchCalls.length, 2);
  T.actions.clearPrefetchSchedule();
});

test('boot shows the cached list without waiting for folder loading', async () => {
  let resolveFolders;
  let resolveStatus;
  const foldersPending = new Promise((resolve) => { resolveFolders = resolve; });
  let statusCalls = 0;
  const fetch = async (url) => {
    const href = String(url);
    if (href.includes('/api/setup')) return json({ account: { id: 'a1', configured: true, email: 'me@example.com' }, accounts: [{ id: 'a1', configured: true, email: 'me@example.com' }], activeId: 'a1', providers: [] });
    if (href.includes('/api/unread?cacheOnly=1')) return json({ ok: true, cached: true, account: { id: 'a1', configured: true, email: 'me@example.com' }, connected: true, unreadCount: 0, totalCount: 1, folderName: 'INBOX', syncedAt: '2026-12-23T00:00:00.000Z' });
    if (href.includes('/api/messages')) return json({ items: [{ id: 'm1', subject: 'Cached on boot', isRead: true, hasAttachments: false }], total: 1, offset: 0, limit: 30, folder: 'inbox' });
    if (href.includes('/api/folders')) return foldersPending;
    if (href.includes('/api/signature')) return json({ signature: '' });
    if (href.includes('/api/status')) { statusCalls += 1; return new Promise((resolve) => { resolveStatus = resolve; }); }
    throw new Error(`unexpected ${href}`);
  };
  const T = loadPlugin(fetch);
  T.ui.set(() => baseState(T, { booted: false }));
  const finished = await Promise.race([T.actions.boot().then(() => true), tick(150).then(() => false)]);
  assert.equal(finished, true, 'boot must not wait for live folders before making cached rows visible');
  let state = T.getState();
  assert.equal(state.booted, true);
  assert.equal(state.items[0].subject, 'Cached on boot');
  assert.equal(statusCalls, 1, 'live status still starts in the background');
  resolveFolders(json({ folders: [{ path: 'INBOX', name: 'INBOX', specialUse: '\Inbox' }], delimiter: '/' }));
  await tick(20);
  state = T.getState();
  assert.equal(state.folders.loaded, true);
  assert.equal(state.folders.items.length, 1);
  resolveStatus(json({ account: { id: 'a1', configured: true, email: 'me@example.com' }, connected: true, unreadCount: 0, totalCount: 1 }));
  await tick(20);
  T.actions.clearPrefetchSchedule();
});
