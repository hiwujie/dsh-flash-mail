// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin
// Modified 2026-12-22: connection dot, Starred virtual folder and star toggle coverage.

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

function account(kind = 'imap') {
  return {
    id: 'acc-1',
    configured: true,
    kind,
    provider: kind === 'ews' ? 'exchange' : 'custom',
    email: 'me@example.com',
    displayName: 'Me',
    providerLabel: kind === 'ews' ? 'Exchange' : 'Custom',
  };
}

function setMailState(ui, patch = {}) {
  ui.set((prev) => ({
    ...prev,
    account: account('imap'),
    accounts: [account('imap')],
    activeId: 'acc-1',
    accountLoaded: true,
    connecting: false,
    connected: true,
    statusError: null,
    status: { account: account('imap'), connected: true, unreadCount: 0, totalCount: 0 },
    view: 'mail',
    folder: 'inbox',
    filter: 'all',
    query: '',
    searchText: '',
    items: [],
    total: 0,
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
    pending: { refresh: false, delete: false, send: false, save: false, schedule: false },
    dialog: null,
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
    if (parsed.pathname.endsWith('/api/messages')) handler = handlers.messages;
    else if (parsed.pathname.endsWith('/api/star')) handler = handlers.star;
    else if (parsed.pathname.endsWith('/api/status')) handler = handlers.status;
    else if (parsed.pathname.endsWith('/api/folders')) handler = handlers.folders;
    else if (parsed.pathname.endsWith('/api/message')) handler = handlers.message;
    else if (parsed.pathname.endsWith('/api/settings')) handler = handlers.settings;
    if (handler) return handler({ query: parsed.searchParams, method, body, calls });
    if (parsed.pathname.endsWith('/api/messages')) return json({ ok: true, items: [], total: 0 });
    if (parsed.pathname.endsWith('/api/folders')) return json({ ok: true, folders: [], delimiter: '/' });
    if (parsed.pathname.endsWith('/api/settings')) return json({ ok: true, autoCollectContacts: true, unreadPollMinutes: 5 });
    throw new Error(`unexpected request ${method} ${parsed.pathname}`);
  };
  return { fetch, calls };
}

function messageRow(id, overrides = {}) {
  return {
    id,
    subject: `Subject ${id}`,
    from: { name: 'Alice', email: 'alice@example.com' },
    preview: 'Preview',
    receivedAt: new Date(2026, 11, 22, 9, 0).toISOString(),
    isRead: true,
    hasAttachments: false,
    isStarred: false,
    ...overrides,
  };
}

function fullMessage(id, overrides = {}) {
  return {
    id,
    subject: `Subject ${id}`,
    from: { name: 'Alice', email: 'alice@example.com' },
    to: [{ name: 'Me', email: 'me@example.com' }],
    receivedAt: new Date(2026, 11, 22, 9, 0).toISOString(),
    bodyType: 'text',
    body: 'Hello',
    isRead: true,
    isStarred: false,
    ...overrides,
  };
}

function renderRow(T, state, id) {
  const item = (state.items || []).find((entry) => entry.id === id);
  return T.MessageRow({
    item,
    selected: state.selectedId === id,
    starredSupported: !T.isEwsAccount(state.account),
    starBusy: Boolean(state.starring && state.starring[id]),
  });
}

test('connectionStatus and the topbar dot expose connected, disconnected and unknown states', () => {
  const { plugin } = loadPlugin('en');
  const T = plugin.__test;
  const { ui } = T;
  const dict = T.dictionaries.en;

  const cases = [
    [{ account: { configured: true, kind: 'imap' }, accountLoaded: true, connecting: false, connected: true, statusError: null }, 'connected', 'connection.connected'],
    [{ account: { configured: true, kind: 'imap' }, accountLoaded: true, connecting: false, connected: false, statusError: { code: 'INTERNAL' } }, 'disconnected', 'connection.disconnected'],
    [{ account: { configured: true, kind: 'imap' }, accountLoaded: true, connecting: false, connected: false, statusError: null }, 'disconnected', 'connection.disconnected'],
    [{ account: { configured: true, kind: 'imap' }, accountLoaded: true, connecting: true, connected: false, statusError: null }, 'unknown', 'connection.unknown'],
    [{ account: { configured: true, kind: 'imap' }, accountLoaded: false, connecting: false, connected: false, statusError: null }, 'unknown', 'connection.unknown'],
    [{ account: { configured: false }, accountLoaded: true, connecting: false, connected: false, statusError: null }, 'unknown', 'connection.notConfigured'],
    [{ account: { configured: false }, accountLoaded: false, connecting: false, connected: false, statusError: null }, 'unknown', 'connection.unknown'],
  ];
  for (const [state, kind, labelKey] of cases) {
    const result = T.connectionStatus(state);
    assert.equal(result.kind, kind);
    assert.equal(result.labelKey, labelKey);
  }

  setMailState(ui, { connected: true });
  let tree = T.Topbar({ state: ui.getSnapshot() });
  let dot = findTreeNode(tree, (node) => hasClass(node, 'connection-dot'));
  assert.ok(dot);
  assert.ok(hasClass(dot, 'connected'));
  assert.equal(dot.props.role, 'img');
  assert.equal(dot.props.title, dict['connection.connected']);
  assert.equal(dot.props['aria-label'], dict['connection.connected']);
  const accountButton = findTreeNode(tree, (node) => node.type === 'button' && hasClass(node, 'accountbutton'));
  assert.ok(accountButton);
  assert.ok(JSON.stringify(accountButton).includes('me@example.com'));
  assert.ok(JSON.stringify(accountButton).includes('Custom'));
  const dotIndex = accountButton.children.findIndex((child) => child === dot);
  const markIndex = accountButton.children.findIndex((child) => hasClass(child, 'switchmark'));
  assert.ok(dotIndex >= 0 && markIndex > dotIndex, 'the dot sits at the far-left of the account switch button');

  // The topbar brand keeps only its icon (no 邮件 title), and the project star control is gone.
  const brand = findTreeNode(tree, (node) => node.type === 'div' && node.props?.className === 'brand');
  assert.ok(brand);
  assert.ok(findTreeNode(brand, (node) => hasClass(node, 'brandmark')));
  assert.equal(findAllTreeNodes(brand, (node) => node.type === 'p').length, 0);
  assert.equal(findAllTreeNodes(brand, (node) => node.type === 'h1').length, 0);
  assert.equal(JSON.stringify(brand).includes('IMAP'), false);
  assert.equal(findAllTreeNodes(tree, (node) => node.type === 'button' && node.props?.title === dict['star.button']).length, 0);
  assert.equal(findAllTreeNodes(tree, (node) => node.type === 'button' && hasClass(node, 'iconbtn') && hasClass(node, 'star')).length, 0);

  setMailState(ui, { connected: false, statusError: { code: 'INTERNAL', message: 'down' } });
  tree = T.Topbar({ state: ui.getSnapshot() });
  dot = findTreeNode(tree, (node) => hasClass(node, 'connection-dot'));
  assert.ok(hasClass(dot, 'disconnected'));
  assert.equal(dot.props.title, dict['connection.disconnected']);

  setMailState(ui, { connected: false, connecting: true });
  dot = findTreeNode(T.Topbar({ state: ui.getSnapshot() }), (node) => hasClass(node, 'connection-dot'));
  assert.ok(hasClass(dot, 'unknown'));
  assert.equal(dot.props.title, dict['connection.unknown']);

  setMailState(ui, { account: { ...account('imap'), configured: false }, connected: false });
  dot = findTreeNode(T.Topbar({ state: ui.getSnapshot() }), (node) => hasClass(node, 'connection-dot'));
  assert.ok(hasClass(dot, 'unknown'));
  assert.equal(dot.props.title, dict['connection.notConfigured']);
});

test('the Starred virtual entry is IMAP-only and loads folder=starred without custom-folder fallback', async () => {
  const starItem = messageRow('s1', { subject: 'Starred one', isStarred: true });
  const lastMessages = [];
  const { fetch, calls } = createApiMock({
    messages: ({ query }) => {
      lastMessages.push(query);
      return json({ ok: true, items: [starItem], total: 1 });
    },
  });
  const { plugin } = loadPlugin('en', { fetch });
  const T = plugin.__test;
  const dict = T.dictionaries.en;
  const { actions, ui } = T;
  setMailState(ui, {});

  assert.equal(T.isStarredFolder('starred'), true);
  assert.equal(T.isStarredFolder('inbox'), false);
  assert.equal(T.isBuiltinFolder('starred'), true);
  assert.equal(T.activeFolderExistsIn('starred', []), true);
  assert.equal(T.activeFolderExistsIn('Work', []), false);

  let folders = T.Folders({ state: ui.getSnapshot() });
  assert.equal(findTreeNode(folders, (node) => hasClass(node, 'accountbox')), null);
  assert.equal(JSON.stringify(folders).includes(dict['folders.connected']), false);
  assert.equal(JSON.stringify(folders).includes(dict['folders.protocol']), false);
  const starredNav = findTreeNode(folders, (node) => node.type === 'button' && hasClass(node, 'star-folder'));
  assert.ok(starredNav);
  assert.ok(JSON.stringify(starredNav).includes(dict['starred.nav']));

  starredNav.props.onClick();
  await tick(20);
  let state = ui.getSnapshot();
  assert.equal(state.view, 'mail');
  assert.equal(state.folder, 'starred');
  const loadCall = calls.find((call) => call.pathname.endsWith('/api/messages'));
  assert.ok(loadCall);
  assert.equal(loadCall.query.get('folder'), 'starred');
  assert.equal(state.items.length, 1);
  assert.equal(state.items[0].isStarred, true);
  assert.equal(state.folder, 'starred', 'the virtual folder is not replaced by the inbox fallback');

  folders = T.Folders({ state });
  const activeNav = findTreeNode(folders, (node) => node.type === 'button' && hasClass(node, 'star-folder'));
  assert.ok(hasClass(activeNav, 'on'));
  assert.equal(activeNav.props['aria-current'], 'page');

  const list = T.ListPane({ state });
  const folderLabel = findTreeNode(list, (node) => hasClass(node, 'list-folder'));
  assert.ok(folderLabel);
  assert.equal(folderLabel.props.title, 'starred');
  assert.ok(JSON.stringify(folderLabel).includes(dict['starred.nav']));
  const rowElements = findAllTreeNodes(list, (node) => node.type === T.MessageRow);
  assert.equal(rowElements.length, 1);
  const rowTree = T.MessageRow({ ...rowElements[0].props });
  assert.ok(findTreeNode(rowTree, (node) => hasClass(node, 'row-star')));

  // Existing list filters keep working inside the virtual folder.
  actions.switchFilter('attach');
  await tick(20);
  const filteredCall = lastMessages.at(-1);
  assert.equal(filteredCall.get('folder'), 'starred');
  assert.equal(filteredCall.get('filter'), 'attach');

  // Search text is forwarded to the virtual folder as well.
  ui.set((prev) => ({ ...prev, filter: 'all', query: 'star', searchText: 'star' }));
  await actions.loadList({ reset: true });
  const searchCall = lastMessages.at(-1);
  assert.equal(searchCall.get('folder'), 'starred');
  assert.equal(searchCall.get('q'), 'star');
  assert.equal(searchCall.get('filter'), 'all');

  // Empty starred view copy.
  ui.set((prev) => ({ ...prev, items: [], total: 0, loading: false, listError: null, query: '' }));
  const emptyList = T.ListPane({ state: ui.getSnapshot() });
  const emptyElement = findTreeNode(emptyList, (node) => node.type === T.EmptyState);
  assert.ok(emptyElement);
  assert.equal(emptyElement.props.starred, true);
  const emptyTree = T.EmptyState({ ...emptyElement.props });
  assert.ok(JSON.stringify(emptyTree).includes(dict['starred.emptyTitle']));
  assert.ok(JSON.stringify(emptyTree).includes(dict['starred.emptyHint']));

  // EWS gets no virtual Starred entry.
  setMailState(ui, { account: account('ews'), accounts: [account('ews')] });
  folders = T.Folders({ state: ui.getSnapshot() });
  assert.equal(findTreeNode(folders, (node) => node.type === 'button' && hasClass(node, 'star-folder')), null);
});

test('the message row star button toggles optimistically, is busy/disabled, stops row opening and reverts on failure', async () => {
  let deferred = null;
  let starResponse = null;
  const { fetch, calls } = createApiMock({
    star: async ({ body }) => {
      if (deferred) return deferred.promise;
      return starResponse(body);
    },
  });
  const { plugin } = loadPlugin('en', { fetch });
  const T = plugin.__test;
  const dict = T.dictionaries.en;
  const { ui } = T;
  const item1 = messageRow('m1', { isStarred: false });
  const item2 = messageRow('m2', { isStarred: true });
  setMailState(ui, { items: [item1, item2], total: 2 });

  let starButton1 = findTreeNode(renderRow(T, ui.getSnapshot(), 'm1'), (node) => node.type === 'button' && hasClass(node, 'row-star'));
  let starButton2 = findTreeNode(renderRow(T, ui.getSnapshot(), 'm2'), (node) => node.type === 'button' && hasClass(node, 'row-star'));
  let starButtons = [starButton1, starButton2];
  assert.equal(starButtons.length, 2);
  assert.equal(starButtons[0].props['aria-pressed'], 'false');
  assert.equal(starButtons[0].props['aria-label'], dict['starred.star']);
  assert.equal(starButtons[0].props.title, dict['starred.star']);
  assert.equal(starButtons[1].props['aria-pressed'], 'true');
  assert.equal(starButtons[1].props['aria-label'], dict['starred.unstar']);

  // Deferred response lets us observe the optimistic and busy states.
  let resolveStar;
  deferred = { promise: new Promise((resolve) => { resolveStar = resolve; }) };
  let stopped = 0;
  starButtons[0].props.onClick({ stopPropagation() { stopped += 1; } });
  assert.equal(stopped, 1);
  let state = ui.getSnapshot();
  assert.equal(state.items[0].isStarred, true, 'the row updates optimistically');
  assert.equal(state.starring.m1, true);
  assert.equal(state.selectedId, '', 'clicking the star must not open the row');
  assert.equal(calls.some((call) => call.pathname.endsWith('/api/message')), false);
  assert.equal(calls.some((call) => call.pathname.endsWith('/api/messages')), false);

  starButton1 = findTreeNode(renderRow(T, ui.getSnapshot(), 'm1'), (node) => node.type === 'button' && hasClass(node, 'row-star'));
  assert.equal(starButton1.props.disabled, true);
  assert.ok(hasClass(starButton1, 'busy'));
  assert.ok(hasClass(starButton1, 'on'));

  resolveStar(json({ ok: true, starred: true }));
  await tick(20);
  state = ui.getSnapshot();
  assert.equal(state.items[0].isStarred, true);
  assert.equal(state.starring.m1, undefined);
  assert.equal(state.selectedId, '');
  assert.equal(state.toast.message, dict['starred.added']);
  let starCall = calls.filter((call) => call.pathname.endsWith('/api/star')).at(-1);
  assert.equal(starCall.method, 'POST');
  assert.deepEqual(starCall.body, { id: 'm1', starred: true });
  assert.equal(calls.some((call) => call.pathname.endsWith('/api/messages')), false, 'regular folders update in place');
  deferred = null;

  // Failure reverts the optimistic state and reports the localized error.
  starResponse = () => json({ ok: false, error: { code: 'INTERNAL', message: 'boom' } }, { ok: false, status: 500 });
  starButton2 = findTreeNode(renderRow(T, ui.getSnapshot(), 'm2'), (node) => node.type === 'button' && hasClass(node, 'row-star'));
  const keydownStopped = { value: 0 };
  starButton2.props.onKeyDown({ stopPropagation() { keydownStopped.value += 1; } });
  assert.equal(keydownStopped.value, 1);
  starButton2.props.onClick({ stopPropagation() {} });
  assert.equal(ui.getSnapshot().items[1].isStarred, false);
  await tick(20);
  state = ui.getSnapshot();
  assert.equal(state.items[1].isStarred, true);
  assert.equal(state.starring.m2, undefined);
  assert.equal(state.toast.message, T.t('starred.failed', { message: dict['error.INTERNAL'] }));
  assert.equal(state.toast.error, true);
  starCall = calls.filter((call) => call.pathname.endsWith('/api/star')).at(-1);
  assert.deepEqual(starCall.body, { id: 'm2', starred: false });
  assert.equal(state.items[0].isStarred, true, 'other rows keep their state');
});

test('the reader star toggles via /api/star and refreshes the virtual Starred list on unstar', async () => {
  const messagesCalls = [];
  let starredMessages = [messageRow('s1', { isStarred: true })];
  let starResponse = () => json({ ok: true, starred: false });
  const { fetch, calls } = createApiMock({
    messages: ({ query }) => {
      messagesCalls.push(query);
      return json({ ok: true, items: starredMessages, total: starredMessages.length });
    },
    star: ({ body }) => {
      if (body && body.starred === false) starredMessages = [];
      return starResponse(body);
    },
    message: () => json(fullMessage('s1', { isStarred: true })),
  });
  const { plugin } = loadPlugin('en', { fetch });
  const T = plugin.__test;
  const dict = T.dictionaries.en;
  const { ui, actions } = T;
  setMailState(ui, {
    folder: 'starred',
    items: [messageRow('s1', { isStarred: true })],
    total: 1,
    selectedId: 's1',
    message: fullMessage('s1', { isStarred: true }),
    readerLoading: false,
  });

  let tree = T.Reader({ state: ui.getSnapshot() });
  let starBtn = findTreeNode(tree, (node) => node.type === 'button' && hasClass(node, 'reader-star'));
  assert.ok(starBtn);
  assert.ok(hasClass(starBtn, 'on'));
  assert.equal(starBtn.props['aria-pressed'], 'true');
  assert.equal(starBtn.props['aria-label'], dict['starred.unstar']);
  assert.equal(starBtn.props.title, dict['starred.unstar']);

  // Busy state disables the reader star.
  ui.set((prev) => ({ ...prev, starring: { s1: true } }));
  starBtn = findTreeNode(T.Reader({ state: ui.getSnapshot() }), (node) => node.type === 'button' && hasClass(node, 'reader-star'));
  assert.equal(starBtn.props.disabled, true);
  ui.set((prev) => ({ ...prev, starring: {} }));

  starBtn = findTreeNode(T.Reader({ state: ui.getSnapshot() }), (node) => node.type === 'button' && hasClass(node, 'reader-star'));
  starBtn.props.onClick();
  // Optimistic update before the POST resolves.
  assert.equal(ui.getSnapshot().message.isStarred, false);
  assert.equal(ui.getSnapshot().starring.s1, true);
  await tick(20);
  let state = ui.getSnapshot();
  let starCall = calls.filter((call) => call.pathname.endsWith('/api/star')).at(-1);
  assert.equal(starCall.method, 'POST');
  assert.deepEqual(starCall.body, { id: 's1', starred: false });
  assert.equal(state.message.isStarred, false);
  assert.equal(state.starring.s1, undefined);
  assert.equal(state.toast.message, dict['starred.removed']);
  // In the virtual folder the list is refreshed, so the row leaves Starred.
  assert.ok(messagesCalls.length >= 1);
  assert.equal(messagesCalls.at(-1).get('folder'), 'starred');
  assert.equal(state.items.length, 0);
  assert.equal(state.folder, 'starred');
  assert.equal(state.message.id, 's1', 'the open reader keeps showing the message');

  // Regular folders update list + reader in place without another list load.
  setMailState(ui, {
    folder: 'inbox',
    items: [messageRow('s1', { isStarred: true })],
    total: 1,
    selectedId: 's1',
    message: fullMessage('s1', { isStarred: true }),
  });
  const listCallsBefore = messagesCalls.length;
  starResponse = () => json({ ok: true, starred: false });
  tree = T.Reader({ state: ui.getSnapshot() });
  starBtn = findTreeNode(tree, (node) => node.type === 'button' && hasClass(node, 'reader-star'));
  starBtn.props.onClick();
  await tick(20);
  state = ui.getSnapshot();
  assert.equal(state.message.isStarred, false);
  assert.equal(state.items[0].isStarred, false);
  assert.equal(messagesCalls.length, listCallsBefore, 'regular folders do not reload the list');
  assert.equal(state.toast.message, dict['starred.removed']);

  // Reader failure reverts the optimistic star and toasts the error.
  setMailState(ui, {
    folder: 'inbox',
    items: [messageRow('s1', { isStarred: false })],
    total: 1,
    selectedId: 's1',
    message: fullMessage('s1', { isStarred: false }),
  });
  starResponse = () => json({ ok: false, error: { code: 'INTERNAL', message: 'boom' } }, { ok: false, status: 500 });
  starBtn = findTreeNode(T.Reader({ state: ui.getSnapshot() }), (node) => node.type === 'button' && hasClass(node, 'reader-star'));
  starBtn.props.onClick();
  assert.equal(ui.getSnapshot().message.isStarred, true);
  await tick(20);
  state = ui.getSnapshot();
  assert.equal(state.message.isStarred, false);
  assert.equal(state.items[0].isStarred, false);
  assert.equal(state.toast.message, T.t('starred.failed', { message: dict['error.INTERNAL'] }));
  assert.equal(state.toast.error, true);
});

test('EWS hides the Starred entry and all star controls and never calls /api/star', async () => {
  const { fetch, calls } = createApiMock({ message: () => json(fullMessage('m1', { isStarred: false })) });
  const { plugin } = loadPlugin('en', { fetch });
  const T = plugin.__test;
  const { ui, actions } = T;
  const ews = account('ews');
  setMailState(ui, {
    account: ews,
    accounts: [ews],
    items: [messageRow('m1', { isStarred: false })],
    total: 1,
    selectedId: 'm1',
    message: fullMessage('m1', { isStarred: false }),
  });

  const folders = T.Folders({ state: ui.getSnapshot() });
  assert.equal(findTreeNode(folders, (node) => node.type === 'button' && hasClass(node, 'star-folder')), null);
  const list = T.ListPane({ state: ui.getSnapshot() });
  const rowElements = findAllTreeNodes(list, (node) => node.type === T.MessageRow);
  assert.equal(rowElements.length, 1);
  assert.equal(rowElements[0].props.starredSupported, false);
  const rowTree = T.MessageRow({ ...rowElements[0].props });
  assert.equal(findAllTreeNodes(rowTree, (node) => node.type === 'button' && hasClass(node, 'row-star')).length, 0);
  const reader = T.Reader({ state: ui.getSnapshot() });
  assert.equal(findAllTreeNodes(reader, (node) => node.type === 'button' && hasClass(node, 'reader-star')).length, 0);
  assert.equal(await actions.setMessageStarred('m1', true), false);
  assert.equal(await actions.setMessageStarred('m1', false), false);
  assert.equal(calls.some((call) => call.pathname.endsWith('/api/star')), false);
  assert.equal(ui.getSnapshot().items[0].isStarred, false);
  assert.equal(ui.getSnapshot().message.isStarred, false);
});

test('star and connection copy exists in both dictionaries and CSS follows Host tokens and typography', () => {
  const en = loadPlugin('en').plugin.__test;
  const zh = loadPlugin('zh').plugin.__test;
  const enDict = en.dictionaries.en;
  const zhDict = zh.dictionaries.zh;
  assert.deepEqual(Object.keys(enDict).sort(), Object.keys(zhDict).sort());
  for (const key of [
    'connection.connected',
    'connection.disconnected',
    'connection.unknown',
    'connection.notConfigured',
    'starred.nav',
    'starred.star',
    'starred.unstar',
    'starred.added',
    'starred.removed',
    'starred.failed',
    'starred.emptyTitle',
    'starred.emptyHint',
  ]) {
    assert.ok(enDict[key], `missing English ${key}`);
    assert.ok(zhDict[key], `missing Chinese ${key}`);
  }
  assert.equal(en.t('starred.nav'), 'Starred');
  assert.equal(zh.t('starred.nav'), '星标邮件');
  assert.equal(en.t('starred.star'), 'Star');
  assert.equal(zh.t('starred.star'), '加星标');
  assert.equal(en.t('starred.failed', { message: 'x' }), 'Could not update star: x');
  assert.equal(en.t('connection.connected'), 'Connected');
  assert.equal(zh.t('connection.connected'), '已连接');
  assert.equal('protocol.imapLabel' in enDict, false);
  assert.equal('protocol.ewsLabel' in enDict, false);

  const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8');
  for (const needle of [
    "const STARRED_FOLDER = 'starred'",
    'function isStarredFolder',
    'function connectionStatus',
    'function setMessageStarred',
    "api('star', { method: 'POST', body: JSON.stringify({ id: messageId, starred: next }) })",
    'star-folder',
    'row-star',
    'reader-star',
    'connection-dot',
    'folder: state.folder',
  ]) {
    assert.ok(source.includes(needle), `client.js is missing ${needle}`);
  }
  // Project-star dialog, GitHub URL, theme override and accountbox references are gone.
  for (const needle of [
    'GITHUB_URL',
    'showStarDialog',
    'accountLine',
    'accountbox',
    'themeStore',
    'registerThemeWatch',
    'detectHostTheme',
    'data-theme',
    'openUrl',
    "t('star.",
  ]) {
    assert.equal(source.includes(needle), false, `client.js still contains ${needle}`);
  }
  assert.equal((source.match(/dangerouslySetInnerHTML/g) || []).length, 1);
  assert.match(source, /dangerouslySetInnerHTML:\s*\{\s*__html:\s*sanitizeHtml\(message\.body\)\s*\}/);
  assert.doesNotMatch(source, /window\.(?:alert|confirm|prompt)\b/);
  assert.doesNotMatch(source, /\bh\(\s*['"]select['"]/);
  assert.doesNotMatch(source, /createElement\(\s*['"]select['"]/);
  assert.doesNotMatch(source, /position:\s*['"]fixed['"]/);
  assert.doesNotMatch(source, /\bh\(\s*['"]iframe['"]/);
  assert.doesNotMatch(source, /postMessage/);
  assert.doesNotMatch(source, /shell\.bottom/);

  const css = readFileSync(new URL('../public/mail-react.css', import.meta.url), 'utf8');
  assert.equal(css.includes('[data-theme'), false);
  assert.equal(css.includes('position:fixed'), false);
  assert.equal(css.includes(':root'), false);
  assert.equal(/--(?:bg|surface|subtle|hover|ink|secondary|muted|line|blue|blue-soft|blue-line|green|green-soft|amber|amber-soft|red|red-soft|shadow|scrim|sel|primary-ink):/.test(css), false);
  assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b/);
  assert.doesNotMatch(css, /font-size:(?:9|10|15|17|18)px/);
  assert.equal(/PingFang|Microsoft YaHei|ui-monospace|SFMono/.test(css), false);
  for (const needle of [
    'font-family:var(--dsw-font-family)',
    'font-family:var(--dsw-font-mono)',
    'var(--dsw-alias-bg-base)',
    'var(--dsw-alias-bg-layer-1)',
    'var(--dsw-alias-label-primary)',
    'var(--dsw-alias-state-business-primary)',
    'var(--dsw-alias-state-success-primary)',
    'var(--dsw-alias-state-error-primary)',
    'var(--dsw-alias-state-warn-primary)',
    'color-mix(in srgb, var(--dsw-alias-',
    '.connection-dot.connected',
    '.connection-dot.disconnected',
    '.connection-dot.unknown',
    '.row-star',
    '.reader-star',
  ]) {
    assert.ok(css.includes(needle), `CSS is missing ${needle}`);
  }
  assert.equal(css.includes('.accountbox'), false);
  assert.equal(css.includes('.iconbtn.star svg'), false);
  assert.equal(css.includes('.brand p'), false);
  assert.match(css, /\.connection-dot\{[^}]*pointer-events:none/);
  // Scoped selectors only.
  assert.ok(css.split('\n').filter((line) => line.includes('{') && !line.startsWith('@') && !line.startsWith('/*') && line.trim() && !line.trim().startsWith('.dsh-flash-mail-root')).length === 0);
});

test('mail folders stay in the scroll area and utility views live in the pinned tool dock', () => {
  const { plugin } = loadPlugin('en');
  const T = plugin.__test;
  const { ui } = T;
  const dict = T.dictionaries.en;
  setMailState(ui, { view: 'calendar' });
  const tree = T.Folders({ state: ui.getSnapshot() });
  const scroll = findTreeNode(tree, (node) => hasClass(node, 'folder-scroll'));
  const dock = findTreeNode(tree, (node) => hasClass(node, 'utility-dock'));
  assert.ok(scroll);
  assert.ok(dock);
  assert.equal(dock.props.role, 'group');
  assert.equal(dock.props['aria-label'], dict['folders.tools']);
  assert.equal(findTreeNode(dock, (node) => node.type === 'button' && hasClass(node, 'navitem')), null);
  assert.equal(findAllTreeNodes(scroll, (node) => node.type === 'button' && hasClass(node, 'utility-tile')).length, 0);
  const tiles = findAllTreeNodes(dock, (node) => node.type === 'button' && hasClass(node, 'utility-tile'));
  assert.equal(tiles.length, 5);
  assert.deepEqual(tiles.map((tile) => tile.props.title), [
    dict['drafts.nav'],
    dict['scheduled.nav'],
    dict['calendar.nav'],
    dict['contacts.title'],
    dict['audit.nav'],
  ]);
  for (const tile of tiles) {
    assert.ok(tile.children.some((child) => hasClass(child, 'utility-icon')));
    assert.ok(tile.children.some((child) => hasClass(child, 'utility-label')));
  }
  const calendarTile = tiles.find((tile) => tile.props.title === dict['calendar.nav']);
  assert.ok(hasClass(calendarTile, 'on'));
  assert.equal(calendarTile.props['aria-current'], 'page');
  const contactsTile = tiles.find((tile) => tile.props.title === dict['contacts.title']);
  assert.equal(hasClass(contactsTile, 'on'), false);
  assert.equal(contactsTile.props['aria-current'], undefined);
  const starredNav = findTreeNode(scroll, (node) => node.type === 'button' && hasClass(node, 'star-folder'));
  assert.ok(starredNav);
});

test('reader actions footer no longer repeats connection or protocol status', () => {
  const { plugin } = loadPlugin('en');
  const T = plugin.__test;
  const { ui } = T;
  setMailState(ui, {
    selectedId: 'm1',
    message: fullMessage('m1'),
    readerLoading: false,
  });
  const reader = T.Reader({ state: ui.getSnapshot() });
  assert.equal(findTreeNode(reader, (node) => node.props?.className === 'readerfoot'), null, 'reader footer is replaced by header actions and top attachments');
  const header = findTreeNode(reader, (node) => node.props?.className === 'readerhead');
  assert.ok(header);
  const serialized = JSON.stringify(header);
  assert.equal(serialized.includes('IMAP connected'), false);
  assert.equal(serialized.includes('Body via IMAP'), false);
  assert.equal(findAllTreeNodes(header, (node) => hasClass(node, 'pill')).length, 0);
  assert.equal(findAllTreeNodes(header, (node) => hasClass(node, 'hint')).length, 0);
  assert.ok(findAllTreeNodes(header, (node) => node.type === 'button' && ['reader-forward', 'reader-reply', 'reader-reply-all'].some((cls) => hasClass(node, cls))).length >= 3);
});

test('scoped stylesheet braces stay balanced so all responsive and assistant rules apply', () => {
  const css = readFileSync(new URL('../public/mail-react.css', import.meta.url), 'utf8');
  let depth = 0;
  for (const ch of css) {
    if (ch === '{') depth += 1;
    else if (ch === '}') depth -= 1;
    assert.ok(depth >= 0, 'CSS has an unmatched closing brace');
  }
  assert.equal(depth, 0, 'CSS has an unclosed block that would nest later rules');
  const tabletStart = css.indexOf('@media(max-width:1180px){');
  const smallStart = css.indexOf('@media(max-width:1024px){', tabletStart + 1);
  assert.ok(tabletStart >= 0 && smallStart > tabletStart);
  const tabletBlock = css.slice(tabletStart, smallStart);
  assert.match(tabletBlock, /\.workspace\{grid-template-columns:168px 300px minmax\(0,1fr\)\}\}\s*$/);
  assert.ok(css.includes('.dsh-flash-mail-root .assistant-pane{flex:0 0 380px'));
  assert.ok(css.includes('.dsh-flash-mail-root .utility-dock{'));
});

test('the account add button sits right of the account tab and opens the add-mailbox dialog', () => {
  const { plugin } = loadPlugin('en');
  const T = plugin.__test;
  const { ui } = T;
  const dict = T.dictionaries.en;
  setMailState(ui, { menus: { account: false, provider: false } });
  const tree = T.Topbar({ state: ui.getSnapshot() });
  const controls = findTreeNode(tree, (node) => hasClass(node, 'account-controls'));
  assert.ok(controls);
  const buttons = controls.children.filter((child) => child && child.type === 'button');
  assert.equal(buttons.length, 2);
  assert.ok(hasClass(buttons[0], 'accountbutton'));
  assert.ok(hasClass(buttons[1], 'account-add'));
  const add = buttons[1];
  assert.equal(add.props.title, dict['account.add']);
  assert.equal(add.props['aria-label'], dict['account.add']);
  assert.equal(add.props['aria-haspopup'], undefined);
  const plusIcon = findTreeNode(add, (node) => node.props?.name === 'plus');
  assert.ok(plusIcon);

  add.props.onClick();
  const state = ui.getSnapshot();
  assert.equal(state.setup.open, true);
  assert.equal(state.setup.mode, 'add');
});

test('the AI toggle carries accent icon and label styling in the scoped stylesheet', () => {
  const { plugin } = loadPlugin('en');
  const T = plugin.__test;
  const { ui } = T;
  const dict = T.dictionaries.en;
  setMailState(ui, { chatOpen: false });
  let tree = T.Topbar({ state: ui.getSnapshot() });
  let ai = findTreeNode(tree, (node) => node.type === 'button' && hasClass(node, 'ai-toggle'));
  assert.ok(ai);
  assert.equal(ai.props.title, dict['chat.open']);
  assert.ok(findTreeNode(ai, (node) => node.props?.name === 'sparkles'));
  setMailState(ui, { chatOpen: true });
  tree = T.Topbar({ state: ui.getSnapshot() });
  ai = findTreeNode(tree, (node) => node.type === 'button' && hasClass(node, 'ai-toggle'));
  assert.ok(hasClass(ai, 'on'));
  assert.equal(ai.props['aria-pressed'], 'true');

  const css = readFileSync(new URL('../public/mail-react.css', import.meta.url), 'utf8');
  assert.match(css, /\.dsh-flash-mail-root \.btn\.ai-toggle\{[^}]*color:var\(--dsw-alias-state-business-primary\)/);
  assert.match(css, /\.dsh-flash-mail-root \.btn\.ai-toggle svg\{[^}]*color:var\(--dsw-alias-state-business-primary\)/);
  assert.match(css, /\.dsh-flash-mail-root \.account-add\{[^}]*width:34px/);
  assert.match(css, /\.dsh-flash-mail-root \.account-controls\{[^}]*display:flex/);
});
