// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin
// Modified 2026-12-22: manual receive split button, real folder labels and custom-folder tags.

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
  const active = activeLanguage;
  const sandbox = {
    URL,
    URLSearchParams,
    console,
    setTimeout,
    clearTimeout,
    fetch: options.fetch,
    location: { origin: 'http://localhost', search: '' },
    window: { __ModuleLoader__: { load(module) { loaded = module; } } },
  };
  vm.runInNewContext(readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8'), sandbox);
  assert.ok(loaded);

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

  const dictionaries = {};
  const ctx = {
    effect: (callback) => callback(),
    locale: {
      getSnapshot: () => ({ active }),
      bind: (ns) => (key, params) => {
        const template = dictionaries[ns]?.[active]?.[key];
        if (template === undefined) return key;
        return interpolate(template, params);
      },
      register: (ns, messages) => {
        dictionaries[ns] = messages;
        return () => {
          delete dictionaries[ns];
        };
      },
      subscribe: () => () => {},
    },
    slots: {
      inject: (name, callback) => callback(),
      register: () => () => {},
    },
  };
  plugin.apply(ctx);
  return { plugin, dictionaries };
}

function json(payload, { ok = true, status = 200 } = {}) {
  return { ok, status, json: async () => payload };
}

function tick(ms = 10) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function walkTree(node, visit) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const child of node) walkTree(child, visit);
    return;
  }
  visit(node);
  if (Array.isArray(node.children)) {
    for (const child of node.children) walkTree(child, visit);
  }
}

function findTreeNode(tree, predicate) {
  let found = null;
  walkTree(tree, (node) => {
    if (!found && predicate(node)) found = node;
  });
  return found;
}

function findAllTreeNodes(tree, predicate) {
  const found = [];
  walkTree(tree, (node) => {
    if (predicate(node)) found.push(node);
  });
  return found;
}

function hasClass(node, name) {
  return String(node?.props?.className || '').split(' ').includes(name);
}

function textOf(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join(' ');
  if (typeof node === 'object') return textOf(node.children);
  return '';
}

function account(id, email, options = {}) {
  return {
    id,
    configured: options.configured !== false,
    kind: options.kind || 'imap',
    provider: options.kind === 'ews' ? 'exchange' : 'custom',
    email,
    displayName: options.displayName || email.split('@')[0],
    providerLabel: options.providerLabel || 'Custom',
  };
}

function setMailState(ui, patch = {}) {
  const primary = account('acc-1', 'me@example.com', { displayName: 'Me' });
  const secondary = account('acc-2', 'other@example.com', { displayName: 'Other' });
  ui.set((prev) => ({
    ...prev,
    account: primary,
    accounts: [primary, secondary],
    activeId: 'acc-1',
    accountLoaded: true,
    connecting: false,
    connected: false,
    statusError: null,
    status: { account: primary, connected: false, unreadCount: 5, totalCount: 10, syncedAt: '2026-12-22T00:00:00.000Z' },
    unread: 5,
    view: 'mail',
    folder: 'inbox',
    filter: 'all',
    query: '',
    searchText: '',
    items: [{ id: 'old', subject: 'Old', isRead: true }],
    total: 1,
    hasMore: false,
    loading: false,
    loadingMore: false,
    listError: null,
    unconfiguredNotice: false,
    selectedId: '',
    message: null,
    readerLoading: false,
    readerError: null,
    readerPlaceholder: null,
    reading: false,
    attachmentStates: {},
    starring: {},
    pending: { refresh: false, receive: false, delete: false, send: false, save: false, schedule: false },
    menus: { account: false, provider: false, receive: false, readerMore: false },
    toast: { message: '', error: false, show: false },
    ...patch,
  }));
}

function createApiMock(handlers = {}) {
  const calls = [];
  const fetch = async (url, options = {}) => {
    const href = String(url);
    const parsed = new URL(href);
    const method = options.method || 'GET';
    let body = null;
    if (typeof options.body === 'string') {
      try {
        body = JSON.parse(options.body);
      } catch {
        body = options.body;
      }
    }
    calls.push({ href, pathname: parsed.pathname, query: parsed.searchParams, method, body });
    let handler = null;
    if (parsed.pathname.endsWith('/api/receive')) handler = handlers.receive;
    else if (parsed.pathname.endsWith('/api/messages')) handler = handlers.messages;
    else if (parsed.pathname.endsWith('/api/status')) handler = handlers.status;
    else if (parsed.pathname.endsWith('/api/folders')) handler = handlers.folders;
    else if (parsed.pathname.endsWith('/api/settings')) handler = handlers.settings;
    if (handler) return handler({ query: parsed.searchParams, method, body, calls });
    if (parsed.pathname.endsWith('/api/messages')) return json({ ok: true, items: [], total: 0 });
    if (parsed.pathname.endsWith('/api/folders')) return json({ ok: true, folders: [], delimiter: '/' });
    if (parsed.pathname.endsWith('/api/settings')) return json({ ok: true, autoCollectContacts: true, unreadPollMinutes: 5 });
    throw new Error(`unexpected request ${method} ${parsed.pathname}`);
  };
  return { fetch, calls };
}

function folderList() {
  return [
    { path: 'INBOX', name: 'Inbox Server', delimiter: '/', specialUse: '\\Inbox', protected: true },
    { path: 'Sent', name: 'Sent Items', delimiter: '/', specialUse: '\\Sent', protected: true },
    { path: 'Drafts', name: '草稿箱', delimiter: '/', specialUse: '\\Drafts', protected: true },
    { path: 'Trash', name: 'Bin', delimiter: '/', specialUse: '\\Trash', protected: true },
    { path: 'DraftsCopy', name: '草稿箱', delimiter: '/', specialUse: '', protected: false },
    { path: 'DraftsAlt', name: '草稿', delimiter: '/', specialUse: '', protected: false },
  ];
}

test('built-in folder labels use the real server names and duplicate custom names get a tag', () => {
  const zh = loadPlugin('zh').plugin.__test;
  const en = loadPlugin('en').plugin.__test;
  const items = folderList();

  assert.equal(zh.builtinFolderLabel('inbox', items), zh.t('folders.inbox'));
  assert.equal(zh.builtinFolderLabel('sentitems', items), 'Sent Items');
  assert.equal(zh.builtinFolderLabel('drafts', items), '草稿箱');
  assert.equal(zh.builtinFolderLabel('deleteditems', items), 'Bin');
  assert.equal(zh.builtinFolderLabel('drafts', [{ specialUse: '\\drafts', name: 'DraftsBox' }]), 'DraftsBox');
  assert.equal(zh.builtinFolderLabel('drafts', [{ specialUse: '\\Drafts', name: '  Box  ' }]), 'Box');
  assert.equal(zh.builtinFolderLabel('drafts', [{ specialUse: '\\Drafts', name: '   ' }]), zh.t('folders.drafts'));
  assert.equal(zh.builtinFolderLabel('drafts', []), zh.t('folders.drafts'));
  assert.equal(en.builtinFolderLabel('sentitems', []), en.t('folders.sent'));
  assert.equal(en.builtinFolderLabel('deleteditems', []), en.t('folders.deleted'));
  assert.equal(en.builtinFolderLabel('starred', items), '');

  const { fetch } = createApiMock();
  const { plugin } = loadPlugin('zh', { fetch });
  const T = plugin.__test;
  const { ui } = T;
  setMailState(ui, {});
  ui.set((prev) => ({ ...prev, folders: { ...prev.folders, loaded: true, supported: true, items } }));

  let folders = T.Folders({ state: ui.getSnapshot() });
  const navButtons = findAllTreeNodes(folders, (node) => node.type === 'button' && hasClass(node, 'navitem'));
  assert.ok(navButtons.length >= 6);
  assert.ok(textOf(navButtons[0]).includes(T.t('folders.inbox')));
  assert.equal(textOf(navButtons[0]).includes('Inbox Server'), false);
  assert.ok(textOf(navButtons[1]).includes('Sent Items'));
  assert.ok(textOf(navButtons[2]).includes('草稿箱'));
  assert.notEqual(textOf(navButtons[2]).trim(), T.t('folders.drafts'));
  assert.ok(textOf(navButtons[3]).includes('Bin'));

  const customCopy = findTreeNode(folders, (node) => node.type === 'button' && node.props?.title === 'DraftsCopy');
  assert.ok(customCopy);
  assert.ok(textOf(customCopy).includes('草稿箱'));
  assert.ok(findTreeNode(customCopy, (node) => hasClass(node, 'folder-tag')));
  assert.ok(textOf(findTreeNode(customCopy, (node) => hasClass(node, 'folder-tag'))).includes(T.t('folders.customTag')));
  const customAlt = findTreeNode(folders, (node) => node.type === 'button' && node.props?.title === 'DraftsAlt');
  assert.ok(customAlt);
  assert.ok(textOf(customAlt).includes('草稿'));
  assert.equal(findTreeNode(customAlt, (node) => hasClass(node, 'folder-tag')), null, 'a non-duplicate custom folder gets no tag');
  assert.equal(textOf(folders).includes('自定义'), true);

  // EWS lists only discovered read-only Inbox child folders: no folder manager,
  // and localized built-in labels come from the built-ins themselves.
  setMailState(ui, { account: account('acc-1', 'me@example.com', { kind: 'ews' }), accounts: [account('acc-1', 'me@example.com', { kind: 'ews' })] });
  ui.set((prev) => ({
    ...prev,
    folders: {
      ...prev.folders,
      loaded: true,
      supported: true,
      items: [{ path: 'ewsfolder:QUJD', key: 'ewsfolder:QUJD', name: 'Inbox Child', unreadCount: 1, totalCount: 2 }],
    },
  }));
  folders = T.Folders({ state: ui.getSnapshot() });
  const ewsNav = findAllTreeNodes(folders, (node) => node.type === 'button' && hasClass(node, 'navitem'));
  assert.ok(textOf(ewsNav[2]).includes(T.t('folders.drafts')));
  assert.ok(textOf(folders).includes('Inbox Child'));
  assert.equal(findTreeNode(folders, (node) => hasClass(node, 'manage-folders')), null);

  // Unsupported folder lists keep localized built-in labels and no custom section.
  ui.set((prev) => ({ ...prev, folders: { ...prev.folders, loaded: true, supported: false, items } }));
  folders = T.Folders({ state: ui.getSnapshot() });
  assert.equal(textOf(folders).includes('草稿箱'), false);
  assert.equal(findTreeNode(folders, (node) => hasClass(node, 'folder-tag')), null);

  setMailState(ui, {});
  const unsupportedNav = findAllTreeNodes(folders, (node) => node.type === 'button' && hasClass(node, 'navitem'));
  assert.ok(textOf(unsupportedNav[2]).includes(T.t('folders.drafts')));
  assert.equal(textOf(folders).includes('草稿箱'), false);
});

test('mail view renders the Receive split button instead of refresh, with an accessible menu and busy state', () => {
  const { fetch } = createApiMock();
  const { plugin } = loadPlugin('en', { fetch });
  const T = plugin.__test;
  const dict = T.dictionaries.en;
  const { ui } = T;
  const primary = account('acc-1', 'me@example.com');
  const secondary = account('acc-2', 'other@example.com');
  const disabled = account('acc-3', 'off@example.com', { configured: false });
  setMailState(ui, { accounts: [primary, secondary, disabled] });

  let tree = T.Topbar({ state: ui.getSnapshot() });
  let split = findTreeNode(tree, (node) => node.type === 'div' && hasClass(node, 'receive-split'));
  assert.ok(split);
  let main = findTreeNode(split, (node) => node.type === 'button' && hasClass(node, 'receive-main'));
  let toggle = findTreeNode(split, (node) => node.type === 'button' && hasClass(node, 'receive-toggle'));
  assert.ok(main);
  assert.ok(toggle);
  assert.ok(hasClass(main, 'btn'));
  assert.equal(hasClass(main, 'primary'), false, 'Receive is a secondary sync action');
  assert.equal(main.props.title, dict['receive.currentTitle']);
  assert.equal(main.props['aria-label'], dict['receive.currentTitle']);
  assert.equal(textOf(main).includes(dict['receive.button']), true);
  assert.equal(findTreeNode(main, (node) => node.type && node.type.name === 'Icon' && node.props?.name === 'inbox') !== null, true);
  assert.equal(toggle.props['aria-haspopup'], 'menu');
  assert.equal(toggle.props['aria-expanded'], 'false');
  assert.equal(toggle.props.title, dict['receive.menu']);
  assert.equal(toggle.props['aria-label'], dict['receive.menu']);
  assert.equal(findTreeNode(toggle, (node) => node.type && node.type.name === 'Icon' && node.props?.name === 'chevron') !== null, true);
  assert.equal(findTreeNode(tree, (node) => node.type === 'button' && node.props?.title === dict['topbar.refresh']), null);
  assert.equal(findTreeNode(tree, (node) => node.type && node.type.name === 'Icon' && node.props?.name === 'refresh'), null);
  assert.equal(findTreeNode(split, (node) => hasClass(node, 'receive-menu')), null);

  // Open menu: two accessible menuitem buttons with the configured account count.
  ui.set((prev) => ({ ...prev, menus: { ...prev.menus, receive: true } }));
  tree = T.Topbar({ state: ui.getSnapshot() });
  split = findTreeNode(tree, (node) => node.type === 'div' && hasClass(node, 'receive-split'));
  toggle = findTreeNode(split, (node) => node.type === 'button' && hasClass(node, 'receive-toggle'));
  assert.equal(toggle.props['aria-expanded'], 'true');
  const menu = findTreeNode(split, (node) => node.type === 'div' && hasClass(node, 'receive-menu'));
  assert.ok(menu);
  assert.equal(menu.props.role, 'menu');
  assert.equal(menu.props['aria-label'], dict['receive.menu']);
  const menuItems = findAllTreeNodes(menu, (node) => node.type === 'button' && hasClass(node, 'menuitem'));
  assert.equal(menuItems.length, 2);
  assert.equal(menuItems[0].props.role, 'menuitem');
  assert.equal(menuItems[1].props.role, 'menuitem');
  assert.ok(textOf(menuItems[0]).includes(dict['receive.current']));
  assert.ok(textOf(menuItems[1]).includes(T.t('receive.all', { count: 2 })));
  assert.equal(menuItems[0].props.disabled, false);
  assert.equal(menuItems[1].props.disabled, false);

  // Busy state disables both split buttons and the menu items, and shows a spinner.
  ui.set((prev) => ({ ...prev, pending: { ...prev.pending, receive: true }, menus: { ...prev.menus, receive: true } }));
  tree = T.Topbar({ state: ui.getSnapshot() });
  split = findTreeNode(tree, (node) => node.type === 'div' && hasClass(node, 'receive-split'));
  main = findTreeNode(split, (node) => node.type === 'button' && hasClass(node, 'receive-main'));
  toggle = findTreeNode(split, (node) => node.type === 'button' && hasClass(node, 'receive-toggle'));
  assert.equal(main.props.disabled, true);
  assert.equal(toggle.props.disabled, true);
  assert.ok(findTreeNode(main, (node) => node.type === 'i' && hasClass(node, 'spin')));
  const menuItemsBusy = findAllTreeNodes(split, (node) => node.type === 'button' && hasClass(node, 'menuitem'));
  assert.equal(menuItemsBusy.length, 2);
  assert.equal(menuItemsBusy.every((item) => item.props.disabled === true), true);
  const busy = findTreeNode(split, (node) => hasClass(node, 'receive-busy'));
  assert.ok(busy);
  assert.ok(textOf(busy).includes(dict['receive.busy']));

  // Other views keep the generic refresh icon and never render the Receive split.
  const refreshLabels = {
    drafts: dict['drafts.refresh'],
    scheduled: dict['scheduled.refresh'],
    calendar: dict['calendar.refresh'],
    contacts: dict['contacts.refresh'],
  };
  for (const [view, label] of Object.entries(refreshLabels)) {
    setMailState(ui, { view });
    tree = T.Topbar({ state: ui.getSnapshot() });
    assert.equal(findTreeNode(tree, (node) => node.type === 'div' && hasClass(node, 'receive-split')), null, `${view} must not show Receive`);
    const refresh = findTreeNode(tree, (node) => node.type === 'button' && node.props?.title === label);
    assert.ok(refresh, `${view} should keep its refresh button`);
  }
});

test('receiveMail(current) is single-flight, applies the active status, badge and forced list reload, and toasts', async () => {
  let receiveDeferred = null;
  let receiveResponse = null;
  const primary = account('acc-1', 'me@example.com', { displayName: 'Me' });
  const secondary = account('acc-2', 'other@example.com', { displayName: 'Other' });
  const { fetch, calls } = createApiMock({
    receive: async ({ body }) => {
      if (receiveDeferred) return receiveDeferred.promise;
      return receiveResponse(body);
    },
    messages: () => json({
      ok: true,
      items: [{ id: 'fresh', subject: 'Fresh message', isRead: false }],
      total: 1,
    }),
  });
  const { plugin } = loadPlugin('en', { fetch });
  const T = plugin.__test;
  const dict = T.dictionaries.en;
  const { ui, actions, badgeStore } = T;
  badgeStore.set(5);
  setMailState(ui, { accounts: [primary, secondary] });

  let resolveReceive;
  receiveDeferred = { promise: new Promise((resolve) => { resolveReceive = resolve; }) };
  // Clicking the primary button closes the receive menu and starts the request.
  ui.set((prev) => ({ ...prev, menus: { ...prev.menus, receive: true } }));
  let tree = T.Topbar({ state: ui.getSnapshot() });
  let main = findTreeNode(tree, (node) => node.type === 'button' && hasClass(node, 'receive-main'));
  main.props.onClick();
  let state = ui.getSnapshot();
  assert.equal(state.pending.receive, true);
  assert.equal(state.menus.receive, false);
  assert.equal(await actions.receiveMail('current'), false, 'a receive in flight must be single-flight');
  const receiveCalls = calls.filter((call) => call.pathname.endsWith('/api/receive'));
  assert.equal(receiveCalls.length, 1);
  assert.equal(receiveCalls[0].method, 'POST');
  assert.deepEqual(receiveCalls[0].body, { scope: 'current' });

  // Busy UI while the request is pending.
  tree = T.Topbar({ state: ui.getSnapshot() });
  main = findTreeNode(tree, (node) => node.type === 'button' && hasClass(node, 'receive-main'));
  assert.equal(main.props.disabled, true);
  assert.ok(findTreeNode(main, (node) => node.type === 'i' && hasClass(node, 'spin')));

  resolveReceive(json({
    ok: true,
    scope: 'current',
    checkedAt: '2026-12-22T02:00:00.000Z',
    results: [{
      accountId: 'acc-1',
      email: 'me@example.com',
      displayName: 'Me',
      connected: true,
      unreadCount: 2,
      totalCount: 9,
      syncedAt: '2026-12-22T02:00:00.000Z',
    }],
  }));
  await tick(20);
  state = ui.getSnapshot();
  assert.equal(state.pending.receive, false);
  assert.equal(state.connected, true);
  assert.equal(state.statusError, null);
  assert.equal(state.unread, 2);
  assert.equal(state.status.unreadCount, 2);
  assert.equal(state.status.totalCount, 9);
  assert.equal(state.status.syncedAt, '2026-12-22T02:00:00.000Z');
  assert.equal(state.syncedAt, '2026-12-22T02:00:00.000Z');
  assert.equal(state.account.id, 'acc-1');
  assert.equal(state.account.email, 'me@example.com');
  assert.equal(state.account.configured, true);
  assert.equal(state.activeId, 'acc-1');
  assert.equal(state.folder, 'inbox');
  assert.equal(badgeStore.getSnapshot(), 2);
  assert.equal(state.items.length, 1);
  assert.equal(state.items[0].id, 'fresh');
  const listCall = calls.find((call) => call.pathname.endsWith('/api/messages'));
  assert.ok(listCall, 'the current list must be force-reloaded');
  assert.equal(listCall.query.get('folder'), 'inbox');
  assert.equal(listCall.query.get('refresh'), '1');
  assert.equal(calls.some((call) => call.pathname.endsWith('/api/status')), false, 'receive must not call /api/status again');
  assert.equal(state.toast.message, T.t('receive.currentDone', { unread: 2 }));
  assert.equal(state.toast.error, false);
  receiveDeferred = null;

  // Request failure clears busy, keeps the previous status and does not reload the list or call status.
  const statusBefore = ui.getSnapshot().status;
  const itemsBefore = ui.getSnapshot().items;
  const messagesBefore = calls.filter((call) => call.pathname.endsWith('/api/messages')).length;
  receiveResponse = () => json({ ok: false, error: { code: 'INTERNAL', message: 'boom' } }, { ok: false, status: 500 });
  assert.equal(await actions.receiveMail('current'), false);
  state = ui.getSnapshot();
  assert.equal(state.pending.receive, false);
  assert.equal(state.connected, true);
  assert.equal(state.status, statusBefore);
  assert.equal(state.items, itemsBefore);
  assert.equal(calls.filter((call) => call.pathname.endsWith('/api/messages')).length, messagesBefore);
  assert.equal(calls.some((call) => call.pathname.endsWith('/api/status')), false);
  assert.equal(state.toast.message, T.t('receive.failed', { message: dict['error.INTERNAL'] }));
  assert.equal(state.toast.error, true);
});

test('the receive-all menu item posts scope all, sums unread counts and keeps the active account', async () => {
  const primary = account('acc-1', 'me@example.com', { displayName: 'Me' });
  const secondary = account('acc-2', 'other@example.com', { displayName: 'Other' });
  let receiveResponse = () => json({
    ok: true,
    scope: 'all',
    checkedAt: '2026-12-22T02:00:00.000Z',
    results: [
      { accountId: 'acc-1', email: 'me@example.com', displayName: 'Me', connected: true, unreadCount: 4, totalCount: 10, syncedAt: '2026-12-22T02:00:00.000Z' },
      { accountId: 'acc-2', email: 'other@example.com', displayName: 'Other', connected: true, unreadCount: 3, totalCount: 7, syncedAt: '2026-12-22T02:00:00.000Z' },
    ],
  });
  const { fetch, calls } = createApiMock({
    receive: ({ body }) => receiveResponse(body),
    messages: () => json({ ok: true, items: [{ id: 'fresh', subject: 'Fresh', isRead: false }], total: 1 }),
  });
  const { plugin } = loadPlugin('en', { fetch });
  const T = plugin.__test;
  const dict = T.dictionaries.en;
  const { ui, actions, badgeStore } = T;
  badgeStore.set(5);
  setMailState(ui, { accounts: [primary, secondary], menus: { account: false, provider: false, receive: true, readerMore: false } });

  let tree = T.Topbar({ state: ui.getSnapshot() });
  const menuItems = findAllTreeNodes(tree, (node) => node.type === 'button' && hasClass(node, 'menuitem'));
  assert.ok(menuItems.length >= 2);
  const allItem = menuItems.find((item) => textOf(item).includes(T.t('receive.all', { count: 2 })));
  assert.ok(allItem);
  allItem.props.onClick();
  assert.equal(ui.getSnapshot().menus.receive, false, 'clicking a menu item closes the menu');
  await tick(20);
  let state = ui.getSnapshot();
  const receiveCall = calls.filter((call) => call.pathname.endsWith('/api/receive')).at(-1);
  assert.deepEqual(receiveCall.body, { scope: 'all' });
  assert.equal(state.pending.receive, false);
  assert.equal(state.activeId, 'acc-1');
  assert.equal(state.account.id, 'acc-1');
  assert.equal(state.unread, 4);
  assert.equal(badgeStore.getSnapshot(), 4);
  assert.equal(state.connected, true);
  assert.equal(state.status.unreadCount, 4);
  assert.equal(state.status.totalCount, 10);
  assert.equal(state.toast.message, T.t('receive.allDone', { count: 2, unread: 7 }));
  assert.equal(state.toast.error, false);
  const listCall = calls.find((call) => call.pathname.endsWith('/api/messages'));
  assert.ok(listCall);
  assert.equal(listCall.query.get('refresh'), '1');
  assert.equal(calls.some((call) => call.pathname.endsWith('/api/status')), false);

  // Partial failure with a disconnected active account: no unread/list change, error toast.
  receiveResponse = () => json({
    ok: true,
    scope: 'all',
    checkedAt: '2026-12-22T02:00:00.000Z',
    results: [
      { accountId: 'acc-1', email: 'me@example.com', displayName: 'Me', connected: false, error: 'IMAP connection refused' },
      { accountId: 'acc-2', email: 'other@example.com', displayName: 'Other', connected: true, unreadCount: 3, totalCount: 7, syncedAt: '2026-12-22T02:00:00.000Z' },
    ],
  });
  const listCallsBefore = calls.filter((call) => call.pathname.endsWith('/api/messages')).length;
  setMailState(ui, { accounts: [primary, secondary], connected: true, unread: 6, status: { account: primary, connected: true, unreadCount: 6, totalCount: 12, syncedAt: '2026-12-22T01:00:00.000Z' } });
  badgeStore.set(6);
  assert.equal(await actions.receiveMail('all'), true);
  state = ui.getSnapshot();
  assert.equal(state.pending.receive, false);
  assert.equal(state.connected, false);
  assert.equal(state.statusError.message, 'IMAP connection refused');
  assert.equal(state.unread, 6);
  assert.equal(badgeStore.getSnapshot(), 6);
  assert.equal(state.status.connected, false);
  assert.equal(state.toast.message, T.t('receive.partial', { count: 2, failed: 1 }));
  assert.equal(state.toast.error, true);
  assert.equal(calls.filter((call) => call.pathname.endsWith('/api/messages')).length, listCallsBefore, 'a disconnected active result must not reload the list');
  assert.equal(state.folder, 'inbox');
  assert.equal(state.activeId, 'acc-1');

  // Partial failure with a connected active account still applies the active status and reloads.
  receiveResponse = () => json({
    ok: true,
    scope: 'all',
    checkedAt: '2026-12-22T03:00:00.000Z',
    results: [
      { accountId: 'acc-1', email: 'me@example.com', displayName: 'Me', connected: true, unreadCount: 8, totalCount: 13, syncedAt: '2026-12-22T03:00:00.000Z' },
      { accountId: 'acc-2', email: 'other@example.com', displayName: 'Other', connected: false, error: 'login failed' },
    ],
  });
  badgeStore.set(6);
  const listCallsBeforeConnected = calls.filter((call) => call.pathname.endsWith('/api/messages')).length;
  assert.equal(await actions.receiveMail('all'), true);
  state = ui.getSnapshot();
  assert.equal(state.connected, true);
  assert.equal(state.statusError, null);
  assert.equal(state.unread, 8);
  assert.equal(badgeStore.getSnapshot(), 8);
  assert.equal(state.toast.message, T.t('receive.partial', { count: 2, failed: 1 }));
  assert.equal(state.toast.error, true);
  assert.equal(calls.filter((call) => call.pathname.endsWith('/api/messages')).length, listCallsBeforeConnected + 1);

  // Empty results: receive.none, no list reload, busy cleared.
  receiveResponse = () => json({ ok: true, scope: 'current', checkedAt: '2026-12-22T03:00:00.000Z', results: [] });
  const listCallsBeforeEmpty = calls.filter((call) => call.pathname.endsWith('/api/messages')).length;
  setMailState(ui, { accounts: [] });
  assert.equal(await actions.receiveMail('current'), true);
  state = ui.getSnapshot();
  assert.equal(state.pending.receive, false);
  assert.equal(state.toast.message, dict['receive.none']);
  assert.equal(state.toast.error, false);
  assert.equal(calls.filter((call) => call.pathname.endsWith('/api/messages')).length, listCallsBeforeEmpty);
});

test('a failed receive keeps the previous status and receive menu state is wired through the shared store', async () => {
  const primary = account('acc-1', 'me@example.com');
  const { fetch, calls } = createApiMock({
    receive: () => json({ ok: false, error: { code: 'INTERNAL', message: 'boom' } }, { ok: false, status: 500 }),
  });
  const { plugin } = loadPlugin('en', { fetch });
  const T = plugin.__test;
  const dict = T.dictionaries.en;
  const { ui, actions, badgeStore } = T;
  setMailState(ui, { accounts: [primary] });
  badgeStore.set(5);
  const statusBefore = ui.getSnapshot().status;
  assert.equal(await actions.receiveMail('current'), false);
  const state = ui.getSnapshot();
  assert.equal(state.pending.receive, false);
  assert.equal(state.connected, false);
  assert.equal(state.unread, 5);
  assert.equal(badgeStore.getSnapshot(), 5);
  assert.equal(state.status, statusBefore);
  assert.equal(state.toast.message, T.t('receive.failed', { message: dict['error.INTERNAL'] }));
  assert.equal(state.toast.error, true);
  assert.equal(calls.filter((call) => call.pathname.endsWith('/api/receive')).length, 1);

  // Menu open state is in the module-level store and closes through the shared helpers.
  actions.toggleMenu('receive');
  assert.deepEqual(JSON.parse(JSON.stringify(ui.getSnapshot().menus)), { account: false, provider: false, receive: true, readerMore: false });
  actions.toggleMenu('account');
  assert.deepEqual(JSON.parse(JSON.stringify(ui.getSnapshot().menus)), { account: true, provider: false, receive: false, readerMore: false });
  actions.toggleMenu('receive');
  assert.deepEqual(JSON.parse(JSON.stringify(ui.getSnapshot().menus)), { account: false, provider: false, receive: true, readerMore: false });
  actions.closeMenus();
  assert.deepEqual(JSON.parse(JSON.stringify(ui.getSnapshot().menus)), { account: false, provider: false, receive: false, readerMore: false });
});

test('receive and folder-tag copy is in both dictionaries and the wiring/CSS keeps the client rules', () => {
  const en = loadPlugin('en').plugin.__test;
  const zh = loadPlugin('zh').plugin.__test;
  const enDict = en.dictionaries.en;
  const zhDict = zh.dictionaries.zh;
  assert.deepEqual(Object.keys(enDict).sort(), Object.keys(zhDict).sort());
  for (const key of [
    'folders.customTag',
    'receive.button',
    'receive.menu',
    'receive.current',
    'receive.all',
    'receive.currentTitle',
    'receive.currentDone',
    'receive.allDone',
    'receive.partial',
    'receive.failed',
    'receive.none',
    'receive.busy',
  ]) {
    assert.ok(enDict[key], `missing English ${key}`);
    assert.ok(zhDict[key], `missing Chinese ${key}`);
    assert.equal(Object.hasOwn(zhDict, key), true);
  }
  assert.equal(en.t('folders.customTag'), 'Custom');
  assert.equal(zh.t('folders.customTag'), '自定义');
  assert.equal(en.t('receive.button'), 'Receive');
  assert.equal(zh.t('receive.button'), '收信');
  assert.equal(en.t('receive.all', { count: 3 }), 'Receive all mailboxes (3)');
  assert.equal(zh.t('receive.all', { count: 3 }), '收取全部邮箱（3 个）');
  assert.equal(en.t('receive.currentDone', { unread: 4 }), 'Received: 4 unread');
  assert.equal(en.t('receive.allDone', { count: 2, unread: 7 }), 'Received 2 mailboxes: 7 unread');
  assert.equal(en.t('receive.partial', { count: 2, failed: 1 }), 'Checked 2 mailboxes; 1 failed');
  assert.equal(zh.t('receive.failed', { message: 'x' }), '收信失败：x');
  assert.equal(en.t('receive.none'), 'No configured mailbox to receive');

  const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8');
  for (const needle of [
    'function builtinFolderLabel',
    "drafts: '\\\\drafts'",
    'function receiveMail',
    "api('receive'",
    'loadList({ reset: true, force: true, keepItems: true })',
    'receive-split',
    'receive-main',
    'receive-toggle',
    'receive-menu',
    'folder-tag',
    'receive: false',
    "target.closest('.accountswitch, .picker, .receive-split, .reader-more')",
    'current.menus.receive',
  ]) {
    assert.ok(source.includes(needle), `client.js is missing ${needle}`);
  }
  const receiveStart = source.indexOf('async function receiveMail');
  const receiveEnd = source.indexOf('\n    function refreshCurrentView', receiveStart);
  const receiveSource = source.slice(receiveStart, receiveEnd > receiveStart ? receiveEnd : undefined);
  assert.equal(receiveSource.includes("api('status')"), false);
  assert.equal(receiveSource.includes('loadStatus('), false);
  assert.ok(receiveSource.includes('applyAccountStatus'));
  assert.ok(receiveSource.includes('badgeStore') || receiveSource.includes('applyAccountStatus'));
  assert.equal((source.match(/dangerouslySetInnerHTML/g) || []).length, 1);
  assert.doesNotMatch(source, /window\.(?:alert|confirm|prompt)\b/);
  assert.doesNotMatch(source, /\bh\(\s*['"]select['"]/);
  assert.doesNotMatch(source, /createElement\(\s*['"]select['"]/);
  assert.doesNotMatch(source, /position:\s*['"]fixed['"]/);

  const css = readFileSync(new URL('../public/mail-react.css', import.meta.url), 'utf8');
  for (const needle of [
    '.receive-split',
    '.receive-main',
    '.receive-toggle',
    '.receive-menu',
    '.receive-busy',
    '.folder-tag',
    'right:0',
    'var(--dsw-alias-bg-layer-2)',
    'var(--dsw-alias-border-l2)',
    'var(--dsw-alias-label-tertiary)',
  ]) {
    assert.ok(css.includes(needle), `CSS is missing ${needle}`);
  }
  assert.equal(css.includes('position:fixed'), false);
  assert.equal(css.includes(':root'), false);
  assert.equal(css.includes('[data-theme'), false);
  assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b/);
  assert.doesNotMatch(css, /font-size:(?:9|10|15|17|18)px/);
  let depth = 0;
  for (const char of css) {
    if (char === '{') depth += 1;
    else if (char === '}') depth -= 1;
    assert.ok(depth >= 0, 'CSS braces must stay balanced');
  }
  assert.equal(depth, 0, 'CSS braces must stay balanced');
});

test('silent mailbox refresh keeps the current list visible until fresh items arrive', async () => {
  let resolveMessages;
  const { fetch, calls } = createApiMock({
    messages: () => new Promise((resolve) => {
      resolveMessages = resolve;
    }),
  });
  const { plugin } = loadPlugin('en', { fetch });
  const T = plugin.__test;
  const { ui, actions } = T;
  setMailState(ui, {
    booted: true,
    setup: { ...ui.getSnapshot().setup, open: false },
    items: [{ id: 'old', subject: 'Old', isRead: true }],
    total: 1,
    hasMore: false,
    loading: false,
    status: { account: account('acc-1', 'me@example.com'), connected: true, unreadCount: 5, totalCount: 10 },
  });

  const refreshPromise = actions.loadList({ reset: true, force: true, keepItems: true });
  await tick(5);
  let state = ui.getSnapshot();
  assert.deepEqual(state.items.map((item) => item.id), ['old']);
  assert.equal(state.loading, false, 'the list must not show skeleton rows during a background refresh');
  assert.equal(calls.find((call) => call.pathname.endsWith('/api/messages')).query.get('refresh'), '1');

  resolveMessages(json({ ok: true, items: [{ id: 'new', subject: 'New', isRead: false }], total: 1 }));
  assert.equal(await refreshPromise, true);
  state = ui.getSnapshot();
  assert.deepEqual(state.items.map((item) => item.id), ['new']);
  assert.equal(state.loading, false);
  assert.equal(state.loadingMore, false);
});

test('silent refresh failure keeps the previous list and does not show an error-only empty state', async () => {
  const { fetch } = createApiMock({
    messages: () => {
      throw new Error('imap temporarily unavailable');
    },
  });
  const { plugin } = loadPlugin('en', { fetch });
  const T = plugin.__test;
  const { ui, actions } = T;
  setMailState(ui, {
    items: [{ id: 'old', subject: 'Old', isRead: true }],
    total: 1,
    hasMore: false,
    loading: false,
  });

  assert.equal(await actions.loadList({ reset: true, force: true, keepItems: true }), false);
  const state = ui.getSnapshot();
  assert.deepEqual(state.items.map((item) => item.id), ['old']);
  assert.equal(state.loading, false);
  assert.equal(state.listError, null);
});

test('panel remount status check refreshes changed inbox in the background without clearing it', async () => {
  let resolveMessages;
  const { fetch, calls } = createApiMock({
    status: () => json({
      ok: true,
      account: account('acc-1', 'me@example.com'),
      connected: true,
      unreadCount: 4,
      totalCount: 11,
      syncedAt: '2026-12-22T01:00:00.000Z',
    }),
    messages: () => new Promise((resolve) => {
      resolveMessages = resolve;
    }),
  });
  const { plugin } = loadPlugin('en', { fetch });
  const T = plugin.__test;
  const { ui, actions } = T;
  setMailState(ui, {
    booted: true,
    setup: { ...ui.getSnapshot().setup, open: false },
    items: [
      { id: 'old-1', subject: 'Old 1', isRead: true },
      { id: 'old-2', subject: 'Old 2', isRead: true },
    ],
    total: 2,
    hasMore: false,
    loading: false,
    status: { account: account('acc-1', 'me@example.com'), connected: true, unreadCount: 5, totalCount: 10 },
    unread: 5,
  });

  actions.scheduleRefreshCheck();
  await tick(20);
  let state = ui.getSnapshot();
  assert.deepEqual(state.items.map((item) => item.id), ['old-1', 'old-2']);
  assert.equal(state.loading, false);
  assert.equal(state.unread, 4);
  const messageCall = calls.find((call) => call.pathname.endsWith('/api/messages'));
  assert.ok(messageCall);
  assert.equal(messageCall.query.get('folder'), 'inbox');
  assert.equal(messageCall.query.get('refresh'), '1');

  resolveMessages(json({ ok: true, items: [{ id: 'new-1', subject: 'New', isRead: false }], total: 1 }));
  await tick(30);
  state = ui.getSnapshot();
  assert.deepEqual(state.items.map((item) => item.id), ['new-1']);
  assert.equal(state.loading, false);
});

test('ordinary reset loads still show skeleton rows for folder/filter switches', async () => {
  const { fetch } = createApiMock({
    messages: () => new Promise(() => {}),
  });
  const { plugin } = loadPlugin('en', { fetch });
  const T = plugin.__test;
  const { ui, actions } = T;
  setMailState(ui, {
    items: [{ id: 'old', subject: 'Old', isRead: true }],
    total: 1,
    loading: false,
  });
  void actions.loadList({ reset: true });
  await tick(5);
  const state = ui.getSnapshot();
  assert.equal(state.items.length, 0);
  assert.equal(state.loading, true);
});
