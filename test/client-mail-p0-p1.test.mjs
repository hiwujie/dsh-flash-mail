// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin
// Modified 2026-12-22: P0/P1 client coverage for list delete/batch/undo/restore, trash empty, read state, folder tree, move, remote images, signature/reminder and audit.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

function interpolate(template, params) {
  if (!params) return template;
  return String(template).replace(/\{(\w+)\}/g, (match, name) => (name in params ? String(params[name]) : match));
}

function loadPlugin(activeLanguage = 'en', options = {}) {
  let loaded;
  const sandbox = {
    URL,
    URLSearchParams,
    console,
    setTimeout,
    clearTimeout,
    fetch: options.fetch,
    ...(options.document ? { document: options.document } : {}),
    location: { origin: 'http://localhost', search: '' },
    window: { __ModuleLoader__: { load(module) { loaded = module; } } },
  };
  vm.runInNewContext(readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8'), sandbox);
  assert.ok(loaded);
  const fakeReact = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: (value) => [typeof value === 'function' ? value() : value, () => {}],
    useEffect: () => {},
    useRef: (value) => {
      const ref = { current: value };
      if (options.refs) options.refs.push(ref);
      return ref;
    },
    Fragment: 'Fragment',
  };
  const plugin = loaded.factory(() => fakeReact);
  const dictionaries = {};
  plugin.apply({
    effect: (callback) => callback(),
    locale: {
      getSnapshot: () => ({ active: activeLanguage }),
      bind: (ns) => (key, params) => {
        const template = dictionaries[ns]?.[activeLanguage]?.[key];
        if (template === undefined) return key;
        return interpolate(template, params);
      },
      register: (ns, messages) => { dictionaries[ns] = messages; return () => {}; },
      subscribe: () => () => {},
    },
    slots: { inject: (name, callback) => callback(), register: () => () => {} },
  });
  return { plugin, dictionaries };
}

function json(payload, { ok = true, status = 200 } = {}) {
  return { ok, status, json: async () => payload };
}
function tick(ms = 0) { return new Promise((resolve) => setTimeout(resolve, ms)); }
function plain(value) { return JSON.parse(JSON.stringify(value)); }
function walkTree(node, visit) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) { for (const child of node) walkTree(child, visit); return; }
  visit(node);
  if (Array.isArray(node.children)) for (const child of node.children) walkTree(child, visit);
}
function findTreeNode(tree, predicate) {
  let found = null;
  walkTree(tree, (node) => { if (!found && predicate(node)) found = node; });
  return found;
}
function findAllTreeNodes(tree, predicate) {
  const found = [];
  walkTree(tree, (node) => { if (predicate(node)) found.push(node); });
  return found;
}
function hasClass(node, name) { return String(node?.props?.className || '').split(/\s+/).includes(name); }

function item(id, overrides = {}) {
  return {
    id,
    subject: `Subject ${id}`,
    from: { name: 'Alice', email: 'alice@example.com' },
    preview: 'Preview',
    receivedAt: '2026-12-22T08:00:00.000Z',
    isRead: false,
    isStarred: false,
    hasAttachments: false,
    ...overrides,
  };
}

function baseState(T, overrides = {}) {
  return {
    ...T.getState(),
    booted: true,
    accountLoaded: true,
    connected: true,
    account: { id: 'a1', configured: true, email: 'me@example.com', provider: 'gmail' },
    accounts: [{ id: 'a1', email: 'me@example.com' }],
    activeId: 'a1',
    view: 'mail',
    folder: 'inbox',
    items: [],
    total: 0,
    unread: 0,
    loading: false,
    folders: { ...T.getState().folders, loaded: true, supported: true, items: [], delimiter: '/' },
    ...overrides,
  };
}

test('list rows expose selection and delete; batch delete yields undo and restores through move', async () => {
  const calls = [];
  const fetch = async (url, options = {}) => {
    const href = String(url);
    const method = options.method || 'GET';
    const body = typeof options.body === 'string' ? JSON.parse(options.body) : null;
    calls.push({ href, method, body });
    if (href.endsWith('/api/delete')) return json({ ok: true, ...(body.hard ? {} : { id: `trash:${body.id}` }) });
    if (href.endsWith('/api/move')) return json({ ok: true });
    if (href.endsWith('/api/read')) return json({ ok: true });
    if (href.includes('/api/status')) return json({ account: { id: 'a1', configured: true, email: 'me@example.com' }, connected: true, unreadCount: 0, totalCount: 0, folderName: 'INBOX' });
    if (href.includes('/api/messages')) return json({ items: [item('m1')], total: 1, offset: 0, limit: 30, folder: 'inbox' });
    if (href.includes('/api/folders')) return json({ ok: true, folders: [], delimiter: '/' });
    if (href.endsWith('/api/setup')) return json({ ok: true, account: { id: 'a1', configured: true, email: 'me@example.com' }, accounts: [] });
    throw new Error(`unexpected request ${method} ${href}`);
  };
  const { plugin } = loadPlugin('en', { fetch });
  const T = plugin.__test;
  const dict = T.dictionaries.en;
  const state = baseState(T, { items: [item('m1'), item('m2', { isRead: true })], total: 2, unread: 1, selectedId: 'm1', message: { id: 'm1', subject: 'Subject m1' } });
  T.ui.set(() => state);

  // Row markup: checkbox + hover delete + direct delete callback without opening the reader.
  let tree = T.MessageRow({ item: state.items[0], selected: true, checked: false, onToggleSelect: T.actions.toggleMessageSelection, permanent: false, deleteBusy: false, onDelete: () => {}, starredSupported: true });
  assert.equal(findTreeNode(tree, (node) => node.type === 'input' && node.props?.type === 'checkbox' && hasClass(node, 'row-check')).props['aria-label'], T.t('list.selectMessage', { subject: 'Subject m1' }));
  assert.ok(findTreeNode(tree, (node) => node.type === 'button' && hasClass(node, 'row-hover-delete') && node.props.title === T.t('message.delete', { subject: 'Subject m1' })));
  assert.equal(findTreeNode(tree, (node) => node.type === 'button' && hasClass(node, 'row-act')), null, 'hover keeps only the far-right delete button');
  const trashTree = T.MessageRow({ item: state.items[0], selected: false, permanent: true, onDelete: () => {}, onRestore: () => {}, starredSupported: true });
  assert.ok(findTreeNode(trashTree, (node) => node.type === 'button' && node.props.title === T.t('message.deletePermanent', { subject: 'Subject m1' })));
  // Restore/delete live in the right-click menu; hover exposes only delete.
  const trashMenu = T.RowContextMenu({ state: { ...T.getState(), folder: 'deleteditems', rowMenu: { open: true, id: 'm1', x: 12, y: 12 } } });
  assert.ok(findTreeNode(trashMenu, (node) => node.type === 'button' && hasClass(node, 'row-ctx-restore')));

  T.actions.toggleMessageSelection('m1', true);
  T.actions.toggleMessageSelection('m2', true);
  assert.deepEqual(Array.from(T.selectedMessageIds()), ['m1', 'm2']);
  assert.equal(findTreeNode(T.ListPane({ state: T.getState() }), (node) => hasClass(node, 'bulkbar')) !== null, true);
  T.actions.toggleSelectAllMessages(); // all selected -> clear
  assert.deepEqual(Array.from(T.selectedMessageIds()), []);
  T.actions.toggleSelectAllMessages(); // none -> all
  assert.deepEqual(Array.from(T.selectedMessageIds()), ['m1', 'm2']);

  // Soft batch delete: no dialog, removes rows, keeps a 15s undo with destination ids.
  assert.equal(await T.actions.deleteMessagesByIds(['m1', 'm2']), true);
  let current = T.getState();
  assert.equal(current.items.length, 0);
  assert.equal(current.total, 0);
  assert.equal(current.unread, 0);
  assert.equal(current.deleteUndo.count, 2);
  assert.deepEqual(plain(current.deleteUndo.items.map((entry) => entry.id)), ['trash:m1', 'trash:m2']);
  assert.equal(current.deleteUndo.items[0].to, 'inbox');
  assert.ok(current.deleteUndo.items[0].subject.includes('m1'));
  assert.equal(calls.filter((call) => call.href.endsWith('/api/delete')).every((call) => call.body.hard === false), true);
  const listTree = T.ListPane({ state: current });
  assert.ok(findTreeNode(listTree, (node) => hasClass(node, 'undo-bar')));
  assert.ok(findTreeNode(listTree, (node) => hasClass(node, 'undo-delete')));

  assert.equal(await T.actions.undoDelete(), true);
  current = T.getState();
  assert.equal(current.deleteUndo, null);
  assert.equal(current.toast.message, dict['toast.undoDone']);
  const moveCall = calls.find((call) => call.href.endsWith('/api/move'));
  assert.deepEqual(moveCall.body, { id: 'trash:m1', to: 'inbox' });

  // Batch partial failures are reported and successful rows still removed.
  calls.length = 0;
  T.ui.set((prev) => ({ ...prev, items: [item('m1'), item('m2')], total: 2, selectedId: '', message: null, rowSelection: { m1: true, m2: true } }));
  const partialFetchPlugin = loadPlugin('en', {
    fetch: async (url, options = {}) => {
      const href = String(url);
      const body = JSON.parse(options.body);
      if (body.id === 'm2') return json({ ok: false, error: { code: 'INTERNAL', message: 'nope' } }, { ok: false, status: 500 });
      return json({ ok: true, id: `trash:${body.id}` });
    },
  });
  const P = partialFetchPlugin.plugin.__test;
  P.ui.set(() => baseState(P, { items: [item('m1'), item('m2')], total: 2, rowSelection: { m1: true, m2: true } }));
  assert.equal(await P.actions.deleteMessagesByIds(['m1', 'm2']), false);
  current = P.getState();
  assert.equal(current.items[0].id, 'm2');
  assert.equal(current.total, 1);
  assert.deepEqual(plain(current.rowSelection), { m2: true });
  assert.equal(current.toast.error, true);
  assert.ok(current.toast.message.includes(dict['toast.deleteFailedCount'].split('{')[0]));
});

test('permanent delete and empty trash require danger confirmation; restore moves to inbox and updates counts', async () => {
  const calls = [];
  let failEmpty = false;
  const fetch = async (url, options = {}) => {
    const href = String(url);
    const method = options.method || 'GET';
    const body = typeof options.body === 'string' ? JSON.parse(options.body) : null;
    calls.push({ href, method, body });
    if (href.endsWith('/api/delete')) return json({ ok: true });
    if (href.endsWith('/api/move')) return json({ ok: true });
    if (href.endsWith('/api/empty-trash')) {
      if (failEmpty) return json({ ok: false, error: { code: 'INTERNAL', message: 'boom' } }, { ok: false, status: 500 });
      return json({ ok: true, emptied: 2 });
    }
    if (href.includes('/api/status')) return json({ account: { id: 'a1', configured: true, email: 'me@example.com' }, connected: true, unreadCount: T.getState().unread, totalCount: T.getState().total, folderName: 'INBOX' });
    if (href.includes('/api/folders')) return json({ ok: true, folders: [], delimiter: '/' });
    throw new Error(`unexpected request ${method} ${href}`);
  };
  const { plugin } = loadPlugin('en', { fetch });
  const T = plugin.__test;
  const dict = T.dictionaries.en;

  // Permanent single delete in Deleted Items: cancel keeps everything, confirm calls hard=true.
  T.ui.set(() => baseState(T, { folder: 'deleteditems', items: [item('m3'), item('m4', { isRead: true })], total: 2, unread: 0 }));
  let pending = T.actions.deleteMessagesByIds(['m3']);
  let state = T.getState();
  assert.ok(state.dialog);
  assert.equal(state.dialog.title, dict['dialog.deleteHard']);
  assert.equal(state.dialog.body, T.t('dialog.deleteHardBody', { subject: 'Subject m3' }));
  assert.equal(state.dialog.danger, true);
  T.actions.cancelDialog();
  assert.equal(await pending, false);
  assert.equal(T.getState().items.length, 2);
  assert.equal(calls.length, 0);

  pending = T.actions.deleteMessagesByIds(['m3']);
  T.actions.confirmDialog();
  assert.equal(await pending, true);
  state = T.getState();
  assert.equal(state.items.length, 1);
  assert.equal(state.total, 1);
  assert.equal(state.deleteUndo, null);
  const hardCall = calls.find((call) => call.href.endsWith('/api/delete'));
  assert.deepEqual(hardCall.body, { id: 'm3', hard: true });
  assert.equal(state.toast.message, dict['toast.deletedHard']);

  // Batch permanent delete has its own count confirmation.
  calls.length = 0;
  T.ui.set((prev) => ({ ...prev, items: [item('m3'), item('m4')], total: 2 }));
  pending = T.actions.deleteMessagesByIds(['m3', 'm4']);
  state = T.getState();
  assert.equal(state.dialog.title, dict['dialog.deleteHardBatchTitle']);
  assert.equal(state.dialog.body, T.t('dialog.deleteHardBatchBody', { count: 2 }));
  assert.equal(state.dialog.danger, true);
  T.actions.confirmDialog();
  assert.equal(await pending, true);
  assert.equal(T.getState().items.length, 0);
  assert.equal(T.getState().toast.message, T.t('toast.deletedHardMany', { count: 2 }));

  // Empty trash: one entry, explicit count + danger confirmation, then clear local state.
  calls.length = 0;
  T.ui.set(() => baseState(T, { folder: 'deleteditems', items: [item('m5'), item('m6')], total: 2, selectedId: 'm5', message: { id: 'm5' }, rowSelection: { m5: true } }));
  pending = T.actions.emptyTrash();
  state = T.getState();
  assert.equal(state.dialog.title, dict['dialog.emptyTrashTitle']);
  assert.equal(state.dialog.body, T.t('dialog.emptyTrashBody', { count: 2 }));
  assert.equal(state.dialog.danger, true);
  T.actions.cancelDialog();
  assert.equal(await pending, false);
  assert.equal(T.getState().items.length, 2);
  assert.equal(calls.length, 0);

  failEmpty = true;
  pending = T.actions.emptyTrash();
  T.actions.confirmDialog();
  assert.equal(await pending, false);
  state = T.getState();
  assert.equal(state.items.length, 2);
  assert.equal(state.toast.error, true);
  assert.equal(state.toast.message, T.t('toast.emptyTrashFailed', { message: dict['error.INTERNAL'] }));
  failEmpty = false;

  pending = T.actions.emptyTrash();
  T.actions.confirmDialog();
  assert.equal(await pending, true);
  state = T.getState();
  assert.equal(state.items.length, 0);
  assert.equal(state.total, 0);
  assert.equal(state.selectedId, '');
  assert.equal(state.message, null);
  assert.deepEqual(plain(state.rowSelection), {});
  assert.deepEqual(plain(calls.filter((call) => call.href.endsWith('/api/empty-trash')).at(-1).body), {});
  assert.equal(state.toast.message, T.t('toast.emptyTrashDone', { count: 2 }));

  // Restore an unread message from trash to inbox; inbox unread count rises by one.
  calls.length = 0;
  T.ui.set(() => baseState(T, { folder: 'deleteditems', unread: 0, items: [item('m7')], total: 1 }));
  assert.equal(await T.actions.restoreMessages(['m7']), true);
  state = T.getState();
  assert.equal(state.items.length, 0);
  assert.equal(state.unread, 1);
  assert.deepEqual(calls.find((call) => call.href.endsWith('/api/move')).body, { id: 'm7', to: 'inbox' });
  assert.equal(state.toast.message, T.t('toast.restored', { count: 1 }));

  const trashList = T.ListPane({ state: baseState(T, { folder: 'deleteditems', items: [item('m8')], total: 1 }) });
  assert.ok(findTreeNode(trashList, (node) => hasClass(node, 'list-empty-trash')));
});

test('manual read/unread and mark-all update items, unread counts and badge', async () => {
  const calls = [];
  const fetch = async (url, options = {}) => {
    const href = String(url);
    const body = typeof options.body === 'string' ? JSON.parse(options.body) : null;
    calls.push({ href, method: options.method || 'GET', body });
    if (href.endsWith('/api/read')) return json({ ok: true });
    if (href.includes('/api/status')) return json({ account: { id: 'a1', configured: true, email: 'me@example.com' }, connected: true, unreadCount: T.getState().items.filter((entry) => !entry.isRead).length, totalCount: T.getState().items.length, folderName: 'INBOX' });
    throw new Error(`unexpected request ${href}`);
  };
  const { plugin } = loadPlugin('en', { fetch });
  const T = plugin.__test;
  const dict = T.dictionaries.en;
  T.ui.set(() => baseState(T, { items: [item('m1'), item('m2', { isRead: true })], total: 2, unread: 1, selectedId: 'm1', message: { id: 'm1', isRead: false } }));

  // Reader exposes a mark-unread/read control.
  let tree = T.Reader({ state: { ...T.getState(), menus: { ...T.getState().menus, readerMore: true } } });
  const markButton = findTreeNode(tree, (node) => node.type === 'button' && hasClass(node, 'reader-mark-read'));
  assert.ok(markButton);
  assert.equal(JSON.stringify(markButton.children).includes(dict['message.markRead']), true);

  assert.equal(await T.actions.markMessagesRead(['m1'], true), true);
  let state = T.getState();
  assert.equal(state.items[0].isRead, true);
  assert.equal(state.message.isRead, true);
  assert.equal(state.unread, 0);
  assert.equal(calls.find((call) => call.href.endsWith('/api/read')).body.read, true);
  assert.equal(state.toast.message, dict['toast.markedRead']);

  assert.equal(await T.actions.markMessagesRead(['m2'], false), true);
  state = T.getState();
  assert.equal(state.items[1].isRead, false);
  assert.equal(state.unread, 1);
  assert.equal(calls.filter((call) => call.href.endsWith('/api/read')).at(-1).body.read, false);
  assert.equal(state.toast.message, dict['toast.markedUnread']);

  // Mark all loaded messages read sends one request per unread item; selection is consumed.
  calls.length = 0;
  T.ui.set((prev) => ({ ...prev, items: [item('m1'), item('m2', { isRead: true }), item('m3')], total: 3, unread: 2, rowSelection: { m1: true, m3: true } }));
  assert.equal(await T.actions.markAllMessagesRead(), true);
  state = T.getState();
  assert.equal(state.items.every((entry) => entry.isRead), true);
  assert.deepEqual(plain(state.rowSelection), {});
  assert.equal(calls.filter((call) => call.href.endsWith('/api/read')).length, 2);
  assert.equal(state.toast.message, T.t('toast.markedReadMany', { count: 2 }));

  // Partial failure keeps failed items unchanged and reports a count.
  calls.length = 0;
  T.ui.set((prev) => ({ ...prev, selectedId: '', items: [item('m1'), item('m2')], total: 2, unread: 2, message: null }));
  const partialPlugin = loadPlugin('en', { fetch: async (url, options = {}) => {
    const body = JSON.parse(options.body);
    if (body.id === 'm2') return json({ ok: false, error: { code: 'INTERNAL', message: 'no' } }, { ok: false, status: 500 });
    return json({ ok: true });
  } });
  const P = partialPlugin.plugin.__test;
  P.ui.set(() => baseState(P, { items: [item('m1'), item('m2')], total: 2, unread: 2 }));
  assert.equal(await P.actions.markMessagesRead(['m1', 'm2'], true), false);
  const partial = P.getState();
  assert.equal(partial.items[0].isRead, true);
  assert.equal(partial.items[1].isRead, false);
  assert.equal(partial.unread, 1);
  assert.equal(partial.toast.error, true);
});

test('reading a message clears the inbox badge and survives a stale list response', async () => {
  const calls = [];
  let staleList = true;
  const folders = [
    { path: 'INBOX', name: 'INBOX', key: 'inbox', protected: true, unreadCount: 1 },
    { path: 'Sent', name: 'Sent', key: 'sentitems', protected: true, unreadCount: 0 },
  ];
  const fetch = async (url, options = {}) => {
    const href = String(url);
    const body = typeof options.body === 'string' ? JSON.parse(options.body) : null;
    calls.push({ href, method: options.method || 'GET', body });
    if (href.includes('/api/message?id=')) return json({ id: 'm1', subject: 'Subject m1', bodyType: 'TEXT', body: 'Body', isRead: false, attachments: [] });
    if (href.endsWith('/api/read')) return json({ ok: true });
    if (href.includes('/api/status')) return json({ account: { id: 'a1', configured: true, email: 'me@example.com' }, connected: true, unreadCount: T.getState().unread, totalCount: 1, folderName: 'INBOX' });
    if (href.includes('/api/messages')) return json({ items: [item('m1', { isRead: !staleList })], total: 1, offset: 0, limit: 30, folder: 'inbox' });
    if (href.includes('/api/message/prefetch')) return json({ ok: true, cached: true, prefetched: false });
    throw new Error(`unexpected request ${href}`);
  };
  const { plugin } = loadPlugin('en', { fetch });
  const T = plugin.__test;
  T.ui.set(() => baseState(T, {
    items: [item('m1')],
    total: 1,
    unread: 1,
    folders: { ...T.getState().folders, loaded: true, supported: true, items: folders, delimiter: '/' },
  }));
  const inboxButton = (state) => findTreeNode(T.Folders({ state }), (node) => node.type === 'button' && hasClass(node, 'navitem') && JSON.stringify(node.children).includes('Inbox'));
  assert.ok(findTreeNode(inboxButton(T.getState()), (node) => hasClass(node, 'unreadbar')), 'inbox shows the unread badge before reading');

  await T.actions.selectMessage('m1');
  await tick(20);
  let state = T.getState();
  assert.equal(state.items[0].isRead, true);
  assert.equal(state.message.isRead, true, 'the reader also reflects the read flag');
  assert.equal(state.unread, 0);
  assert.equal(state.folders.items[0].unreadCount, 0, 'the inbox folder count follows the read');
  assert.equal(calls.filter((call) => call.href.endsWith('/api/read')).length, 1);
  assert.equal(findTreeNode(inboxButton(state), (node) => hasClass(node, 'unreadbar')), null, 'inbox badge disappears after reading');

  // A slower cached list response that still says unread must not revert the row.
  T.actions.backToList();
  await T.actions.loadList({ reset: true });
  state = T.getState();
  assert.equal(state.items[0].isRead, true, 'stale cached list keeps the locally confirmed read flag');

  // A forced refresh trusts the server; once it agrees the override is dropped.
  staleList = false;
  await T.actions.loadList({ reset: true, force: true });
  state = T.getState();
  assert.equal(state.items[0].isRead, true);
  assert.equal(state.unread, 0);
  T.actions.clearPrefetchSchedule();
});
test('move dialog lists real folders, excludes the current one and moves selected messages', async () => {
  const calls = [];
  const fetch = async (url, options = {}) => {
    const href = String(url);
    const body = typeof options.body === 'string' ? JSON.parse(options.body) : null;
    calls.push({ href, method: options.method || 'GET', body });
    if (href.endsWith('/api/move')) return json({ ok: true });
    if (href.includes('/api/status')) return json({ account: { id: 'a1', configured: true, email: 'me@example.com' }, connected: true, unreadCount: 1, totalCount: 1, folderName: 'INBOX' });
    if (href.includes('/api/folders')) return json({ ok: true, folders: [], delimiter: '/' });
    throw new Error(`unexpected request ${href}`);
  };
  const { plugin } = loadPlugin('en', { fetch });
  const T = plugin.__test;
  const dict = T.dictionaries.en;
  const folders = [
    { path: 'INBOX', name: 'INBOX', key: 'inbox', protected: true, unreadCount: 1 },
    { path: 'Sent', name: 'Sent', key: 'sentitems', protected: true, unreadCount: 0 },
    { path: 'Archive', name: 'Archive', protected: false, specialUse: '\\Archive', unreadCount: 0 },
    { path: 'Archive/2026', name: '2026', parent: 'Archive', protected: false, unreadCount: 0 },
    { path: 'Junk', name: 'Junk', protected: true, specialUse: '\\Junk', unreadCount: 0 },
  ];
  T.ui.set(() => baseState(T, { items: [item('m1')], total: 1, folders: { ...T.getState().folders, loaded: true, supported: true, items: folders, delimiter: '/' } }));
  const targets = T.moveTargetFolders(T.getState());
  assert.deepEqual(plain(targets.map((entry) => entry.value)), ['sentitems', 'Archive', 'Archive/2026', 'Junk']);
  assert.equal(targets.some((entry) => entry.value === 'inbox'), false, 'current folder is excluded');
  const ewsTargets = T.moveTargetFolders(baseState(T, { account: { kind: 'ews', configured: true, email: 'me@example.com' }, folder: 'inbox' }));
  assert.deepEqual(plain(ewsTargets.map((entry) => entry.value)), ['sentitems', 'drafts', 'deleteditems']);
  assert.equal(T.actions.openMoveDialog(['m1']), true);
  let tree = T.MoveDialog({ state: T.getState() });
  assert.ok(findTreeNode(tree, (node) => node.props?.role === 'dialog' && node.props['aria-modal'] === true));
  const archiveButton = findTreeNode(tree, (node) => node.type === 'button' && hasClass(node, 'move-target') && JSON.stringify(node.children).includes('"Archive"'));
  assert.ok(archiveButton);
  assert.equal(findTreeNode(tree, (node) => node.type === 'button' && hasClass(node, 'move-target') && JSON.stringify(node.children).includes(dict['move.hint'])), null);
  archiveButton.props.onClick();
  assert.equal(await tick(0), undefined);
  let state = T.getState();
  for (let index = 0; index < 50 && state.pending.move; index += 1) { await tick(5); state = T.getState(); }
  assert.equal(calls.filter((call) => call.href.endsWith('/api/move')).length, 1);
  assert.deepEqual(calls.find((call) => call.href.endsWith('/api/move')).body, { id: 'm1', to: 'Archive' });
  assert.equal(state.items.length, 0);
  assert.equal(state.moveDialog.open, false);
  assert.equal(state.toast.message, T.t('toast.moved', { count: 1 }));
  // Esc/backdrop close path is available through the shared close action.
  T.ui.set((prev) => ({ ...prev, moveDialog: { open: true, ids: ['m1'], busy: false, error: null } }));
  T.actions.closeMoveDialog();
  assert.equal(T.getState().moveDialog.open, false);
});

test('forgotten-attachment reminder checks only user-authored text, covers send and schedule, and allows sending anyway', async () => {
  const calls = [];
  const fetch = async (url, options = {}) => {
    const href = String(url);
    const body = typeof options.body === 'string' ? JSON.parse(options.body) : null;
    calls.push({ href, method: options.method || 'GET', body });
    if (href.endsWith('/api/drafts/save')) return json({ ok: true, draft: { id: 'draft-rem', accountId: 'a1', to: body.to || [], cc: [], bcc: [], subject: body.subject || '', text: body.text || '', html: body.html || '', attachments: [] } });
    if (href.endsWith('/api/drafts/send')) return json({ ok: true, accepted: 1, messageId: '<sent@example.com>', draftId: body.id });
    if (href.endsWith('/api/scheduled/schedule')) return json({ ok: true, entry: { id: 'sched-rem', sendAt: body.sendAt, status: 'scheduled' } });
    if (href.includes('/api/scheduled')) return json({ ok: true, entries: [] });
    if (href.includes('/api/drafts')) return json({ ok: true, drafts: [] });
    if (href.includes('/api/signature')) return json({ ok: true, signature: '' });
    if (href.includes('/api/settings')) return json({ ok: true, autoCollectContacts: true, unreadPollMinutes: 5 });
    throw new Error(`unexpected request ${href}`);
  };
  const { plugin } = loadPlugin('en', { fetch });
  const T = plugin.__test;
  const dict = T.dictionaries.en;
  T.actions.openComposer({ to: 'alice@example.com', subject: 'Report', text: 'Please find the attached report.', mode: 'text' });
  assert.equal(T.composerMentionsAttachmentWithoutFiles(), true);
  assert.equal(await T.actions.sendMessage(), false);
  let state = T.getState();
  assert.equal(state.composeReminder.open, true);
  assert.equal(state.composeReminder.action, 'send');
  assert.equal(calls.length, 0, 'nothing is saved or sent before the user answers the reminder');
  let tree = T.Composer({ state });
  const reminder = findTreeNode(tree, (node) => hasClass(node, 'compose-reminder'));
  assert.ok(reminder);
  assert.equal(reminder.props.role, 'alert');
  assert.ok(JSON.stringify(reminder).includes(dict['compose.attachmentReminder']));
  assert.ok(findTreeNode(reminder, (node) => node.type === 'button' && node.children.includes(dict['compose.reminderAdd'])));
  const goAdd = findTreeNode(reminder, (node) => node.type === 'button' && hasClass(node, 'reminder-add'));
  goAdd.props.onClick();
  assert.equal(T.getState().composeReminder.open, false);

  // Send anyway goes through the normal save/send path.
  assert.equal(await T.actions.sendMessage(), false);
  assert.equal(await T.actions.confirmComposerReminder(), true);
  await tick(0);
  state = T.getState();
  assert.equal(state.composeOpen, false);
  assert.ok(calls.some((call) => call.href.endsWith('/api/drafts/send')));

  // Existing attachment suppresses the reminder.
  calls.length = 0;
  T.actions.openComposer({ to: 'alice@example.com', subject: 'With file', text: '见附件', mode: 'text', attachments: [{ id: 'att-1', name: 'report.pdf', size: 100 }] });
  assert.equal(T.composerMentionsAttachmentWithoutFiles(), false);
  // Negative wording does not trigger it either.
  T.actions.discardComposerAndClose();
  T.actions.openComposer({ to: 'alice@example.com', subject: 'No file', text: '这封邮件没有附件，请查收。', mode: 'text' });
  assert.equal(T.composerMentionsAttachmentWithoutFiles(), false);
  T.actions.discardComposerAndClose();
  T.actions.openComposer({ to: 'alice@example.com', subject: 'No attachments', text: 'There are no attachments in this message.', mode: 'text' });
  assert.equal(T.composerMentionsAttachmentWithoutFiles(), false);
  // Quoted original text is not part of the user-authored body.
  T.actions.discardComposerAndClose();
  const message = { id: 'm1', subject: 'Quote', bodyType: 'text', body: 'See attachment', from: { name: 'Bob', email: 'bob@example.com' }, to: [], receivedAt: '2026-12-22T08:00:00.000Z' };
  T.actions.openComposer(T.buildReplyPrefill('reply', message));
  assert.equal(T.composerMentionsAttachmentWithoutFiles(), false);
  T.actions.discardComposerAndClose();

  // Scheduling also asks first, then succeeds when confirmed.
  T.actions.openComposer({ to: 'alice@example.com', subject: 'Later report', text: 'Attached is the report.', mode: 'text' });
  const future = T.localDateTimeValue(new Date(Date.now() + 2 * 60 * 60 * 1000));
  const iso = new Date(future).toISOString();
  calls.length = 0;
  assert.equal(await T.actions.performComposerSchedule(iso), false);
  state = T.getState();
  assert.equal(state.composeReminder.open, true);
  assert.equal(state.composeReminder.action, 'schedule');
  assert.equal(state.composeReminder.sendAt, iso);
  assert.equal(calls.length, 0);
  assert.equal(await T.actions.confirmComposerReminder(), true);
  state = T.getState();
  assert.equal(state.composeOpen, false);
  assert.ok(calls.some((call) => call.href.endsWith('/api/scheduled/schedule') && call.body.sendAt === iso));
});

test('signature: multi-signature defaults, picker switching and settings saving', async () => {
  const calls = [];
  let collection = {
    signatures: [{ id: 'sig1', name: '工作签名', html: '<p>--<br>Alice Example</p>', text: '--\nAlice Example' }],
    defaults: { compose: 'sig1', reply: '' },
  };
  const fetch = async (url, options = {}) => {
    const href = String(url);
    const method = options.method || 'GET';
    const body = typeof options.body === 'string' ? JSON.parse(options.body) : null;
    calls.push({ href, method, body });
    if (href.includes('/api/signatures?account=')) return json({ ok: true, accountId: 'a1', ...collection });
    if (href.includes('/api/signatures/save') && method === 'POST') {
      collection = { signatures: body.signatures, defaults: body.defaults };
      return json({ ok: true, accountId: 'a1', ...collection });
    }
    if (href.includes('/api/settings')) return json({ ok: true, autoCollectContacts: true, unreadPollMinutes: 5 });
    if (href.endsWith('/api/setup')) return json({ ok: true, account: { id: 'a1', configured: true, email: 'me@example.com' }, accounts: [] });
    if (href.includes('/api/status')) return json({ account: { id: 'a1', configured: true, email: 'me@example.com' }, connected: true, unreadCount: 0, totalCount: 0, folderName: 'INBOX' });
    if (href.includes('/api/folders')) return json({ ok: true, folders: [], delimiter: '/' });
    if (href.includes('/api/messages')) return json({ items: [], total: 0, offset: 0, limit: 30, folder: 'inbox' });
    throw new Error(`unexpected request ${method} ${href}`);
  };
  const { plugin } = loadPlugin('en', { fetch });
  const T = plugin.__test;
  const dict = T.dictionaries.en;
  T.ui.set(() => baseState(T));
  assert.equal(await T.actions.loadAccountSignature(), '--\nAlice Example');
  T.actions.openComposer({});
  let draft = T.getComposerDraft();
  assert.ok(draft.html.includes('compose-signature'));
  assert.ok(draft.html.includes('Alice Example'));
  assert.match(draft.html, /data-signature="1"[^>]*style="margin-top:32px"/);
  assert.equal(T.isComposerDirty(), false, 'auto signature alone is not an unsaved user edit');
  assert.ok(T.composerFields().html.includes('Alice Example'));
  let tree = T.Composer({ state: T.getState() });
  let signatureButton = findTreeNode(tree, (node) => node.type === 'button' && hasClass(node, 'fmt-signature'));
  assert.ok(signatureButton);
  signatureButton.props.onClick();
  assert.equal(T.getState().composeSignatureOpen, true);
  tree = T.Composer({ state: T.getState() });
  const signatureItem = findTreeNode(tree, (node) => node.type === 'button' && hasClass(node, 'compose-signature-item'));
  assert.ok(signatureItem);
  signatureItem.props.onClick();
  assert.equal(T.getState().toast.message, dict['compose.signatureAlready']);
  tree = T.Composer({ state: T.getState() });
  const noneButton = findTreeNode(tree, (node) => node.type === 'button' && hasClass(node, 'compose-signature-none'));
  assert.ok(noneButton);
  assert.equal(noneButton.props.disabled, false);
  noneButton.props.onClick();
  assert.equal(T.getComposerDraft().html.includes('Alice Example'), false);
  assert.equal(T.isComposerDirty(), true);
  assert.equal(T.actions.insertComposerSignature('sig1'), true);
  assert.ok(T.getComposerDraft().html.includes('Alice Example'));
  assert.equal(T.isComposerDirty(), false, 'returning to the pristine auto signature is clean again');
  assert.equal(await T.actions.requestCloseComposer(), true);
  assert.equal(calls.some((call) => call.href.endsWith('/api/drafts/save')), false);

  // Two blank lines separate the body and its auto signature.
  T.actions.openComposer({ html: '<p>Typed body</p>' });
  draft = T.getComposerDraft();
  assert.match(draft.html, /<p>Typed body<\/p><div class="compose-signature" data-signature="1" data-signature-id="sig1" style="margin-top:32px">/);
  assert.equal(draft.html.includes('<p><br></p><div class="compose-signature"'), false);
  T.actions.discardComposerAndClose();

  // Plain-text new mail uses the plain-text fallback.
  calls.length = 0;
  T.actions.openComposer({ mode: 'text' });
  draft = T.getComposerDraft();
  assert.equal(draft.text, '\n\n\n--\nAlice Example');
  assert.equal(T.isComposerDirty(), false);
  T.actions.discardComposerAndClose();

  // Reply has no reply default yet, so it stays manual. Manual insertion uses the compose default.
  const message = { id: 'm1', subject: 'Original', bodyType: 'text', body: 'Original body', from: { name: 'Bob', email: 'bob@example.com' }, to: [{ name: 'Me', email: 'me@example.com' }], receivedAt: '2026-12-22T08:00:00.000Z' };
  T.actions.openComposer(T.buildReplyPrefill('reply', message));
  assert.equal(T.getComposerDraft().html, '');
  assert.equal(T.getComposerQuote().kind, 'reply');
  assert.equal(T.actions.insertComposerSignature(), true);
  assert.ok(T.getComposerDraft().html.includes('Alice Example'));
  assert.ok(T.composerFields().html.includes('<blockquote>'));
  assert.equal(T.actions.insertComposerSignature(), false);
  T.actions.discardComposerAndClose();

  // Draft edits never add a signature automatically.
  T.actions.openComposer({ draftId: 'd1', to: 'alice@example.com', subject: 'Saved', html: '<p>Saved body</p>', mode: 'html' });
  assert.equal(T.getComposerDraft().html, '<p>Saved body</p>');
  T.actions.discardComposerAndClose();

  // The settings signature manager edits and saves the whole collection and defaults.
  T.actions.openSettings();
  await tick(0);
  T.actions.setSettingsTab('signature');
  await tick(0);
  let manager = T.getState().settings.signatureManager;
  assert.equal(manager.accountId, 'a1');
  assert.equal(manager.items.length, 1);
  assert.equal(manager.defaults.compose, 'sig1');
  T.actions.updateSignatureDraft({ html: '<p>Regards,<br>New Name</p>' });
  assert.equal(T.actions.setSignatureDefault('reply', 'sig1'), true);
  assert.equal(await T.actions.saveSignatureSettings(), true);
  manager = T.getState().settings.signatureManager;
  assert.equal(manager.saved, true);
  assert.equal(manager.items[0].text, 'Regards,\nNew Name');
  assert.equal(manager.defaults.reply, 'sig1');
  const saveCall = calls.find((call) => call.href.includes('/api/signatures/save') && call.method === 'POST');
  assert.ok(saveCall);
  assert.equal(saveCall.body.account, 'a1');
  assert.equal(saveCall.body.signatures[0].text, 'Regards,\nNew Name');
  assert.equal(saveCall.body.defaults.reply, 'sig1');
  const settingsTree = T.SettingsSignaturePanel({ state: T.getState() });
  assert.ok(findTreeNode(settingsTree, (node) => node.type === 'button' && hasClass(node, 'sig-item')));
  assert.ok(JSON.stringify(settingsTree).includes(dict['settings.signatureAllSaved']));
  const editorTree = T.SignatureSettingsEditor({ manager, selected: manager.items[0] });
  const colorButton = findTreeNode(editorTree, (node) => node.type === 'button' && hasClass(node, 'sig-color-btn'));
  assert.ok(colorButton);
  assert.equal(colorButton.props['aria-haspopup'], 'dialog');
  assert.equal(colorButton.props['aria-expanded'], 'false');
  const palette = findTreeNode(editorTree, (node) => hasClass(node, 'sig-color-popover'));
  assert.ok(palette);
  assert.equal(palette.props.role, 'dialog');
  assert.equal(palette.props.hidden, true);
  const swatches = findAllTreeNodes(editorTree, (node) => node.type === 'button' && hasClass(node, 'sig-color-swatch'));
  assert.equal(swatches.length, T.SIGNATURE_TEXT_COLORS.length);
  assert.equal(swatches[0].props['aria-pressed'], 'true');
  assert.equal(swatches[2].props['aria-label'], dict['settings.signatureColorChoice'].replace('{color}', dict['settings.signatureColorRed']));
  assert.equal(swatches[2].props.style.backgroundColor, '#d93025');
  const customColor = findTreeNode(editorTree, (node) => node.type === 'input' && node.props?.type === 'color');
  assert.ok(customColor);
  assert.equal(customColor.props.value, '#202124');
  assert.ok(findAllTreeNodes(editorTree, (node) => node.type === 'input' && node.props?.type === 'text' && node.props?.value === '#8d5a06').length === 0);
  assert.equal(T.normalizeSignatureTextColor('#D93025'), '#d93025');
  assert.equal(T.normalizeSignatureTextColor('red'), '');
  for (const option of T.SIGNATURE_TEXT_COLORS) {
    assert.ok(dict[option.labelKey], option.labelKey);
    assert.ok(T.dictionaries.zh[option.labelKey], option.labelKey);
  }
  T.actions.closeSettings();

  // A newly configured reply default now auto-inserts into replies and forwards.
  T.actions.openComposer(T.buildReplyPrefill('reply', message));
  assert.ok(T.getComposerDraft().html.includes('compose-signature'));
  assert.ok(T.getComposerDraft().html.includes('New Name'));
  T.actions.discardComposerAndClose();
});

test('signature color picker applies preset and custom colors without a hex prompt', () => {
  const commands = [];
  const refs = [];
  const documentStub = {
    execCommand(command, _ui, value) {
      commands.push({ command, value });
      return true;
    },
  };
  const { plugin } = loadPlugin('en', { document: documentStub, refs });
  const T = plugin.__test;
  const tree = T.SignatureSettingsEditor({
    manager: { saving: false, editorRevision: 0 },
    selected: { id: 'sig1', name: 'Work', html: '<p>Alice</p>', text: 'Alice' },
  });
  refs[0].current = { focus() {} };
  const swatches = findAllTreeNodes(tree, (node) => node.type === 'button' && hasClass(node, 'sig-color-swatch'));
  const red = swatches.find((node) => node.props.style.backgroundColor === '#d93025');
  assert.ok(red);
  red.props.onClick();
  assert.deepEqual(commands.pop(), { command: 'foreColor', value: '#d93025' });

  const customColor = findTreeNode(tree, (node) => node.type === 'input' && node.props?.type === 'color');
  assert.ok(customColor);
  customColor.props.onInput({ target: { value: '#123ABC' } });
  assert.deepEqual(commands.pop(), { command: 'foreColor', value: '#123abc' });
  assert.equal(commands.length, 0);
});

test('external images are blocked by default, preview shows a load button, and allow is scoped to the current message', () => {
  const { plugin } = loadPlugin('en');
  const T = plugin.__test;
  const dict = T.dictionaries.en;
  assert.equal(T.hasRemoteImageSources('<img src="https://tracker.example/p.gif">'), true);
  assert.equal(T.hasRemoteImageSources('<img src="//cdn.example/p.gif">'), true);
  assert.equal(T.hasRemoteImageSources('<img src="data:image/png;base64,AAAA">'), false);
  assert.equal(T.hasRemoteImageSources('<p>no images</p>'), false);
  const message = {
    id: 'm1',
    subject: 'Remote',
    bodyType: 'HTML',
    body: '<p>Hi</p><img src="https://tracker.example/p.gif">',
    from: { name: 'Alice', email: 'alice@example.com' },
    receivedAt: '2026-12-22T08:00:00.000Z',
    attachments: [],
    isStarred: false,
  };
  T.ui.set(() => baseState(T, { selectedId: 'm1', message, reading: true }));
  let tree = T.Reader({ state: T.getState() });
  let formatted = findTreeNode(tree, (node) => node.type === T.FormattedBody);
  assert.equal(formatted.props.allowRemoteImages, false);
  assert.equal(typeof formatted.props.onAllowRemoteImages, 'function');
  let body = T.FormattedBody({ ...formatted.props });
  let banner = findTreeNode(body, (node) => hasClass(node, 'mailbody-remote-banner'));
  assert.ok(banner);
  assert.ok(JSON.stringify(banner).includes(dict['reader.remoteImagesBlocked']));
  const loadButton = findTreeNode(banner, (node) => node.type === 'button' && hasClass(node, 'remote-images-load'));
  assert.ok(loadButton);
  loadButton.props.onClick();
  assert.equal(T.getState().externalImagesForId, 'm1');
  tree = T.Reader({ state: T.getState() });
  formatted = findTreeNode(tree, (node) => node.type === T.FormattedBody);
  assert.equal(formatted.props.allowRemoteImages, true);
  body = T.FormattedBody({ ...formatted.props });
  assert.equal(findTreeNode(body, (node) => hasClass(node, 'mailbody-remote-banner')), null);
  // Another message (or no reader reset) is blocked again.
  T.actions.backToList();
  assert.equal(T.getState().externalImagesForId, '');
  const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8');
  assert.ok(source.includes("node.setAttribute('data-dsh-remote-src', value.trim())"));
  assert.ok(source.includes("node.removeAttribute('src')"));
  assert.ok(source.includes("image.setAttribute('src', source)"));
});

test('folder tree renders nested custom folders with expand state, current-folder exclusion and per-folder unread counts', () => {
  const { plugin } = loadPlugin('en');
  const T = plugin.__test;
  const dict = T.dictionaries.en;
  const custom = [
    { path: 'Archive', name: 'Archive', protected: false, parent: undefined, unreadCount: 3 },
    { path: 'Archive/2026', name: '2026', protected: false, parent: 'Archive', unreadCount: 2 },
    { path: 'Archive/2026/Q1', name: 'Q1', protected: false, parent: 'Archive/2026', unreadCount: 1 },
    { path: 'Projects', name: 'Projects', protected: false, unreadCount: 0 },
  ];
  let rows = T.folderTreeRows(custom, {});
  assert.deepEqual(plain(rows.map((row) => [row.folder.path, row.depth, row.hasChildren, row.expanded])), [
    ['Archive', 0, true, true],
    ['Archive/2026', 1, true, true],
    ['Archive/2026/Q1', 2, false, true],
    ['Projects', 0, false, true],
  ]);
  rows = T.folderTreeRows(custom, { 'Archive/2026': false });
  assert.deepEqual(plain(rows.map((row) => row.folder.path)), ['Archive', 'Archive/2026', 'Projects']);
  assert.equal(rows[1].expanded, false);

  const items = [
    { path: 'INBOX', name: 'INBOX', key: 'inbox', protected: true, unreadCount: 4, totalCount: 10 },
    { path: 'Sent', name: 'Sent', key: 'sentitems', protected: true, unreadCount: 2, totalCount: 3 },
    { path: 'Drafts', name: 'Drafts', key: 'drafts', protected: true, unreadCount: 1, totalCount: 1 },
    { path: 'Trash', name: 'Trash', key: 'deleteditems', protected: true, unreadCount: 5, totalCount: 8 },
    ...custom,
  ];
  T.ui.set(() => baseState(T, { unread: 4, folder: 'inbox', folders: { ...T.getState().folders, loaded: true, supported: true, items, delimiter: '/', expanded: { 'Archive/2026': false } } }));
  let tree = T.Folders({ state: T.getState() });
  const navItems = findAllTreeNodes(tree, (node) => node.type === 'button' && hasClass(node, 'navitem'));
  const inbox = navItems.find((node) => JSON.stringify(node.children).includes(dict['folders.inbox']));
  assert.ok(findTreeNode(inbox, (node) => hasClass(node, 'unreadbar') && node.children.includes('4')));
  const sent = navItems.find((node) => JSON.stringify(node.children).includes(dict['folders.sent']));
  assert.ok(findTreeNode(sent, (node) => hasClass(node, 'unreadbar') && node.children.includes('2')), 'Sent shows its own unread count');
  const trash = navItems.find((node) => JSON.stringify(node.children).includes(dict['folders.deleted']));
  assert.ok(findTreeNode(trash, (node) => hasClass(node, 'unreadbar') && node.children.includes('5')));
  // Collapsed Archive/2026 hides Q1, Archive still shows its unread count.
  const treeText = JSON.stringify(tree);
  assert.equal(treeText.includes('"Q1"'), false);
  assert.ok(treeText.includes('"2026"'));
  const archive = navItems.find((node) => JSON.stringify(node.children).includes('"Archive"'));
  assert.ok(findTreeNode(archive, (node) => hasClass(node, 'unreadbar') && node.children.includes('3')));
  const expandButton = findTreeNode(tree, (node) => node.type === 'button' && hasClass(node, 'folder-expand') && node.props['aria-expanded'] === 'false');
  assert.ok(expandButton);
  expandButton.props.onClick();
  tree = T.Folders({ state: T.getState() });
  assert.ok(JSON.stringify(tree).includes('"Q1"'), 'expanding reveals the nested child');
  assert.equal(T.getState().folders.expanded['Archive/2026'], true);
});

test('audit view loads send records and approval history with metadata, status filters and retry', async () => {
  const calls = [];
  let fail = false;
  const fetch = async (url) => {
    const href = String(url);
    calls.push(href);
    if (href.includes('/api/send-audit')) {
      if (fail) return json({ ok: false, error: { code: 'INTERNAL', message: 'down' } }, { ok: false, status: 500 });
      return json({ ok: true, entries: [
        { id: 's1', startedAt: '2026-12-22T08:00:00.000Z', accountEmail: 'me@example.com', to: ['a@example.com'], cc: [], bcc: [], subject: 'Sent report', attachments: [{ name: 'a.pdf' }], source: 'draft', status: 'sent', error: '' },
        { id: 's2', startedAt: '2026-12-22T09:00:00.000Z', accountEmail: 'me@example.com', to: ['b@example.com'], cc: [], bcc: [], subject: 'Failed report', attachments: [], source: 'scheduled', status: 'failed', error: 'SMTP down' },
      ] });
    }
    if (href.includes('/api/approval-audit')) return json({ ok: true, entries: [
      { id: 'a1', at: '2026-12-22T08:30:00.000Z', toolName: 'mail_send', outcome: 'allowed-once', allowed: true, summary: 'Send email to a@example.com' },
      { id: 'a2', at: '2026-12-22T08:40:00.000Z', toolName: 'mail_schedule', outcome: 'denied', allowed: false, summary: 'Cancel scheduled email' },
    ] });
    throw new Error(`unexpected request ${href}`);
  };
  const { plugin } = loadPlugin('en', { fetch });
  const T = plugin.__test;
  const dict = T.dictionaries.en;
  T.ui.set(() => baseState(T));
  T.actions.openAuditView();
  await tick(0);
  let state = T.getState();
  assert.equal(state.view, 'audit');
  assert.equal(state.audit.loading, false);
  assert.equal(state.audit.entries.length, 2);
  assert.equal(state.audit.approvals.length, 2);
  let tree = T.AuditView({ state });
  const text = JSON.stringify(tree);
  assert.ok(text.includes(dict['audit.title']));
  assert.ok(text.includes('Sent report'));
  assert.ok(text.includes('Failed report'));
  assert.ok(text.includes(dict['audit.sourceDraft']));
  assert.ok(text.includes(dict['audit.sourceScheduled']));
  assert.ok(text.includes(dict['audit.statusSent']));
  assert.ok(text.includes(dict['audit.statusFailed']));
  assert.ok(text.includes(dict['audit.approvalSection'].split('{')[0]));
  assert.ok(text.includes('mail_send') && text.includes('mail_schedule'));
  assert.ok(text.includes(dict['audit.approvalAllowed']) && text.includes(dict['audit.approvalDenied']));
  assert.ok(text.includes(dict['audit.note']));
  const auditRows = findAllTreeNodes(tree, (node) => node.type === 'article' && hasClass(node, 'audit-row'));
  assert.equal(auditRows.length, 4);
  assert.ok(auditRows.some((row) => hasClass(row, 'failed')));
  // Topbar refresh route and toolbar entry both reach AuditView.
  assert.equal(T.actions.openAuditView(), undefined);
  assert.ok(T.Folders({ state: T.getState() }).props?.className === 'folders');
  assert.ok(JSON.stringify(T.Folders({ state: T.getState() })).includes(dict['audit.nav']));

  // Loading failure shows error + retry; retry clears it.
  fail = true;
  calls.length = 0;
  assert.equal(await T.actions.loadAudit(), false);
  state = T.getState();
  assert.ok(state.audit.error);
  tree = T.AuditView({ state });
  const retry = findTreeNode(tree, (node) => node.type === 'button' && node.children.includes(dict['list.retry']));
  assert.ok(retry);
  fail = false;
  retry.props.onClick();
  await tick(0);
  assert.equal(T.getState().audit.error, null);
  assert.equal(T.getState().audit.entries.length, 2);
});

test('mail folder helpers and new CSS stay scoped with the required P0/P1 controls', () => {
  const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../public/mail-react.css', import.meta.url), 'utf8');
  assert.equal((source.match(/dangerouslySetInnerHTML/g) || []).length, 1);
  assert.match(source, /dangerouslySetInnerHTML:\s*\{\s*__html:\s*sanitizeHtml\(message\.body\)\s*\}/);
  assert.ok(source.includes('data-dsh-remote-src'));
  assert.ok(source.includes('loadExternalImages'));
  assert.ok(source.includes('function deleteMessagesByIds'));
  assert.ok(source.includes('function emptyTrash'));
  assert.ok(source.includes('function undoDelete'));
  assert.ok(source.includes('function moveMessagesTo'));
  assert.ok(source.includes('function markMessagesRead'));
  assert.ok(source.includes('function folderTreeRows'));
  assert.ok(source.includes("api('signatures/save', {"));
  assert.ok(source.includes('composeReminder'));
  assert.ok(source.includes('function AuditView'));
  for (const needle of ['.row-check{', '.bulkbar', '.undo-bar', '.folder-tree-row{', '.mailbody-remote-banner{', '.compose-reminder{', '.move-target{', '.auditview{', '.sig-layout{', '.settings-nav{', '.compose-signature-menu{']) {
    assert.ok(css.includes(needle), `stylesheet missing ${needle}`);
  }
  assert.ok(css.includes('@media(max-width:720px)'));
  // No native selects or prompts in the new UI code paths.
  assert.doesNotMatch(source, /window\.(?:alert|confirm|prompt)\b/);
  assert.doesNotMatch(source, /h\(\s*['"]select['"]/);
  assert.doesNotMatch(css, /position:\s*fixed/i);
});

test('signature manager switches mailbox scope without changing the active mailbox', async () => {
  const calls = [];
  const collections = {
    a1: { signatures: [{ id: 'sig_a', name: 'A signature', html: '<p>A</p>', text: 'A' }], defaults: { compose: 'sig_a', reply: '' } },
    b1: { signatures: [{ id: 'sig_b', name: 'B signature', html: '<p>B</p>', text: 'B' }], defaults: { compose: 'sig_b', reply: 'sig_b' } },
  };
  const fetch = async (url, options = {}) => {
    const href = String(url);
    const method = options.method || 'GET';
    const body = typeof options.body === 'string' ? JSON.parse(options.body) : null;
    calls.push({ href, method, body });
    if (href.includes('/api/settings')) return json({ ok: true, autoCollectContacts: true, unreadPollMinutes: 5 });
    const match = href.match(/\/api\/signatures\?account=([^&]+)/);
    if (match) return json({ ok: true, accountId: decodeURIComponent(match[1]), ...collections[decodeURIComponent(match[1])] });
    if (href.includes('/api/signatures/save') && method === 'POST') {
      collections[body.account] = { signatures: body.signatures, defaults: body.defaults };
      return json({ ok: true, accountId: body.account, ...collections[body.account] });
    }
    throw new Error(`unexpected ${method} ${href}`);
  };
  const { plugin } = loadPlugin('en', { fetch });
  const T = plugin.__test;
  T.ui.set(() => baseState(T, {
    accounts: [
      { id: 'a1', configured: true, email: 'a@example.com', providerLabel: 'Gmail' },
      { id: 'b1', configured: true, email: 'b@example.com', providerLabel: 'Gmail' },
    ],
    activeId: 'a1',
    account: { id: 'a1', configured: true, email: 'a@example.com' },
  }));
  await T.actions.loadAccountSignatures();
  assert.equal(T.actions.defaultSignature(await T.actions.loadAccountSignatures(), 'compose').name, 'A signature');
  T.actions.openSettings();
  await tick(0);
  T.actions.setSettingsTab('signature');
  await tick(0);
  assert.equal(T.getState().settings.signatureManager.accountId, 'a1');
  assert.equal(await T.actions.changeSignatureAccount('b1'), true);
  let state = T.getState();
  assert.equal(state.activeId, 'a1', 'changing signature scope must not switch the active mailbox');
  assert.equal(state.settings.signatureManager.accountId, 'b1');
  assert.equal(state.settings.signatureManager.items[0].name, 'B signature');
  assert.equal(T.actions.defaultSignature(await T.actions.loadAccountSignatures(), 'compose').name, 'A signature');
  T.actions.updateSignatureDraft({ html: '<p>B updated</p>' });
  assert.equal(await T.actions.saveSignatureSettings(), true);
  const save = calls.find((call) => call.href.includes('/api/signatures/save'));
  assert.equal(save.body.account, 'b1');
  assert.equal(save.body.signatures[0].text, 'B updated');
  state = T.getState();
  assert.equal(state.activeId, 'a1');
  assert.equal(T.actions.defaultSignature(await T.actions.loadAccountSignatures(), 'compose').name, 'A signature');
  T.actions.closeSettings();
});
