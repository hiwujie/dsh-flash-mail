// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin
// Modified 2026-12-22: P5a coverage for custom folder navigation and in-app folder management.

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

function hostJson(value) {
  return JSON.parse(JSON.stringify(value));
}

function folderList() {
  return [
    { path: 'INBOX', name: 'INBOX', delimiter: '/', specialUse: 'inbox', protected: true },
    { path: 'Sent', name: 'Sent', delimiter: '/', specialUse: 'sent', protected: true },
    { path: 'Drafts', name: 'Drafts', delimiter: '/', specialUse: 'drafts', protected: true },
    { path: 'Deleted', name: 'Deleted', delimiter: '/', specialUse: 'deleted', protected: true },
    { path: 'Work', name: 'Work', delimiter: '/', specialUse: '', protected: false },
    { path: 'Work/2026', name: '2026', delimiter: '/', specialUse: '', protected: false },
  ];
}

function imapAccount() {
  return { id: 'acc-1', configured: true, kind: 'imap', provider: 'custom', email: 'me@example.com' };
}

function setFolderState(ui, patch = {}) {
  ui.set((prev) => ({
    ...prev,
    account: imapAccount(),
    activeId: 'acc-1',
    status: { account: imapAccount(), connected: true },
    view: 'mail',
    folder: 'inbox',
    selectedId: '',
    message: null,
    items: [],
    total: 0,
    loading: false,
    ...patch,
  }));
}

test('folder helpers validate names, filter custom folders and localize folder copy', () => {
  const { plugin } = loadPlugin('en');
  const T = plugin.__test;
  const dict = T.dictionaries.en;

  assert.equal(T.isEwsAccount({ kind: 'ews' }), true);
  assert.equal(T.isEwsAccount({ provider: 'exchange' }), true);
  assert.equal(T.isEwsAccount({ kind: 'imap' }), false);
  assert.equal(T.isEwsAccount({}), false);
  assert.equal(T.isBuiltinFolder('inbox'), true);
  assert.equal(T.isBuiltinFolder('Work'), false);
  assert.equal(T.isInboxFolder({ path: 'INBOX' }), true);
  assert.equal(T.isInboxFolder({ path: 'Work', specialUse: 'inbox' }), true);
  assert.equal(T.isInboxFolder({ path: 'Work' }), false);

  const custom = T.customFolderListFrom(folderList());
  assert.deepEqual(Array.from(custom).map((folder) => folder.path), ['Work', 'Work/2026']);
  assert.deepEqual(Array.from(T.customFolderListFrom([{ path: 'INBOX', protected: false }])), []);
  assert.deepEqual(Array.from(T.customFolderListFrom(null)), []);

  assert.equal(T.folderDisplayName({ name: 'Work', path: 'Work' }), 'Work');
  assert.equal(T.folderDisplayName({ path: 'Work/2026' }), 'Work/2026');
  assert.equal(T.folderDisplayName(null, 'fallback'), 'fallback');

  assert.equal(T.folderNameProblem('', '/'), dict['folders.needName']);
  assert.equal(T.folderNameProblem('   ', '/'), dict['folders.needName']);
  assert.equal(T.folderNameProblem('Work', '/'), '');
  assert.equal(T.folderNameProblem('x'.repeat(100), '/'), '');
  assert.equal(T.folderNameProblem('x'.repeat(101), '/'), dict['folders.nameTooLong']);
  assert.equal(T.folderNameProblem('Work/2026', '/'), dict['folders.invalidName']);
  assert.equal(T.folderNameProblem('Work.2026', '.'), dict['folders.invalidName']);
  assert.equal(T.folderNameProblem('Work/2026', '.'), '');
  assert.equal(T.folderNameProblem(`Bad${String.fromCharCode(1)}Name`, '/'), dict['folders.invalidName']);

  assert.equal(T.activeFolderExistsIn('inbox', []), true);
  assert.equal(T.activeFolderExistsIn('Work', [{ path: 'Work' }]), true);
  assert.equal(T.activeFolderExistsIn('Gone', [{ path: 'Work' }]), false);

  const zh = loadPlugin('zh').plugin.__test;
  const en = T;
  assert.equal(en.t('folders.manage'), 'Manage folders');
  assert.equal(zh.t('folders.manage'), '管理文件夹');
  assert.equal(en.t('folders.renameBody', { name: 'Work' }), 'Rename “Work” to:');
  assert.equal(zh.t('folders.renameBody', { name: 'Work' }), '将「Work」重命名为：');
  assert.equal(en.t('folders.deleteBody', { name: 'Work' }), 'Delete the folder “Work”? Its messages will be deleted too.');
  assert.equal(zh.t('folders.deletedNotice', { name: 'Work' }), '已删除文件夹：Work');
  assert.equal(en.t('folders.loadFailed', { message: 'boom' }), 'Could not load folders: boom');
  const keysEn = Object.keys(en.dictionaries.en).filter((key) => key.startsWith('folders.')).sort();
  const keysZh = Object.keys(zh.dictionaries.zh).filter((key) => key.startsWith('folders.')).sort();
  assert.deepEqual(keysEn, keysZh);
  for (const key of keysEn) assert.ok(zh.dictionaries.zh[key], `missing Chinese copy for ${key}`);
});

test('custom folders load from the API, render under the built-in entries and switch the message list', async () => {
  const calls = [];
  const fetch = async (url, options = {}) => {
    const parsed = new URL(String(url));
    const method = options.method || 'GET';
    calls.push({ pathname: parsed.pathname, query: parsed.searchParams, method });
    if (parsed.pathname.endsWith('/api/folders')) return json({ ok: true, folders: folderList(), delimiter: '/' });
    if (parsed.pathname.endsWith('/api/messages')) return json({ ok: true, items: [], total: 0 });
    throw new Error(`unexpected request ${method} ${parsed.pathname}`);
  };
  const { plugin } = loadPlugin('en', { fetch });
  const T = plugin.__test;
  const { actions, ui } = T;
  const dict = T.dictionaries.en;
  setFolderState(ui);

  assert.equal(await actions.loadFolders(), true);
  let state = ui.getSnapshot();
  assert.equal(state.folders.loaded, true);
  assert.equal(state.folders.loading, false);
  assert.equal(state.folders.error, null);
  assert.equal(state.folders.supported, true);
  assert.equal(state.folders.delimiter, '/');
  assert.equal(state.folders.items.length, 6);
  const folderCall = calls.find((call) => call.pathname.endsWith('/api/folders'));
  assert.ok(folderCall);
  assert.equal(folderCall.method, 'GET');

  const foldersTree = T.Folders({ state });
  const customButtons = findAllTreeNodes(
    foldersTree,
    (node) => node.type === 'button' && String(node.props?.className || '').includes('navitem custom'),
  );
  assert.deepEqual(
    customButtons.map((button) => button.props.title),
    ['Work', 'Work/2026'],
  );
  assert.ok(customButtons.every((button) => JSON.stringify(button.children).includes('"folder-name"')));
  assert.ok(JSON.stringify(foldersTree).includes(dict['folders.custom']));
  assert.ok(JSON.stringify(foldersTree).includes(dict['folders.manage']));
  assert.equal(
    findAllTreeNodes(foldersTree, (node) => node.type === 'button' && String(node.props?.className || '').includes('navitem custom')).length,
    2,
  );
  for (const builtin of ['inbox', 'sentitems', 'drafts', 'deleteditems']) {
    assert.ok(
      findAllTreeNodes(foldersTree, (node) => node.type === 'button' && node.props?.onClick && JSON.stringify(node.children).includes(JSON.stringify(dict[`folders.${builtin === 'sentitems' ? 'sent' : builtin === 'deleteditems' ? 'deleted' : builtin}`]))).length >= 1,
    );
  }
  const manageButton = findTreeNode(foldersTree, (node) => node.type === 'button' && String(node.props?.className || '').includes('manage-folders'));
  assert.ok(manageButton);
  assert.equal(manageButton.props.title, dict['folders.manage']);
  assert.equal(manageButton.props['aria-label'], dict['folders.manage']);

  // Clicking a custom folder switches state.folder to its path and reloads the list for it.
  const workButton = customButtons[0];
  workButton.props.onClick();
  await tick(20);
  state = ui.getSnapshot();
  assert.equal(state.folder, 'Work');
  assert.equal(state.view, 'mail');
  const messageCall = calls.filter((call) => call.pathname.endsWith('/api/messages')).at(-1);
  assert.ok(messageCall);
  assert.equal(messageCall.query.get('folder'), 'Work');

  const activeFoldersTree = T.Folders({ state });
  const activeWork = findTreeNode(
    activeFoldersTree,
    (node) => node.type === 'button' && String(node.props?.className || '').includes('navitem custom') && node.props.title === 'Work',
  );
  assert.ok(activeWork);
  assert.match(String(activeWork.props.className), /\bon\b/);
  assert.equal(activeWork.props['aria-current'], 'page');

  const listTree = T.ListPane({ state });
  const listFolder = findTreeNode(listTree, (node) => String(node.props?.className || '') === 'list-folder');
  assert.ok(listFolder);
  assert.equal(listFolder.props.title, 'Work');
  assert.ok(JSON.stringify(listFolder).includes('Work'));
});

test('folder loading fails soft, and EWS lists read-only Inbox child folders', async () => {
  // IMAP: a failed folders request hides the section without breaking mail or toasting.
  let fail = true;
  const calls = [];
  const fetch = async (url, options = {}) => {
    const parsed = new URL(String(url));
    calls.push({ pathname: parsed.pathname, method: options.method || 'GET' });
    if (parsed.pathname.endsWith('/api/folders')) {
      if (fail) return json({ ok: false, error: { code: 'INTERNAL', message: 'boom' } }, { ok: false, status: 500 });
      return json({ ok: true, folders: folderList(), delimiter: '/' });
    }
    if (parsed.pathname.endsWith('/api/messages')) return json({ ok: true, items: [], total: 0 });
    throw new Error(`unexpected request ${parsed.pathname}`);
  };
  const { plugin } = loadPlugin('en', { fetch });
  const T = plugin.__test;
  const { actions, ui } = T;
  const dict = T.dictionaries.en;
  setFolderState(ui);

  assert.equal(await actions.loadFolders(), false);
  let state = ui.getSnapshot();
  assert.equal(state.folders.loaded, true);
  assert.equal(state.folders.loading, false);
  assert.equal(state.folders.supported, true);
  assert.equal(state.folders.items.length, 0);
  assert.ok(state.folders.error);
  assert.equal(state.toast.message, '');
  assert.equal(state.toast.show, false);

  const failedTree = T.Folders({ state });
  assert.equal(JSON.stringify(failedTree).includes(dict['folders.custom']), false);
  assert.equal(findAllTreeNodes(failedTree, (node) => String(node.props?.className || '').includes('navitem custom')).length, 0);
  assert.ok(findTreeNode(failedTree, (node) => String(node.props?.className || '').includes('manage-folders')));
  const panel = plugin.MailPanel();
  assert.equal(panel.props.className, 'dsh-flash-mail-root');

  // The manager surfaces the load error inline and offers a retry.
  actions.openFolderManager();
  await tick(20);
  state = ui.getSnapshot();
  assert.equal(state.folders.managing, true);
  const managerTree = T.FolderManager({ state });
  assert.ok(JSON.stringify(managerTree).includes(T.t('folders.loadFailed', { message: dict['error.INTERNAL'] })));
  assert.ok(findTreeNode(managerTree, (node) => node.type === 'button' && JSON.stringify(node.children).includes(dict['list.retry'])));
  actions.closeFolderManager();
  assert.equal(ui.getSnapshot().folders.managing, false);

  // EWS: discovered Inbox child folders load read-only (no folder manager).
  const ewsCalls = [];
  const ewsFetch = async (url, options = {}) => {
    const parsed = new URL(String(url));
    ewsCalls.push({ pathname: parsed.pathname, method: options.method || 'GET' });
    if (parsed.pathname.endsWith('/api/folders')) {
      return json({
        ok: true,
        folders: [{ path: 'ewsfolder:QUJD', key: 'ewsfolder:QUJD', name: 'Inbox Child', unreadCount: 2, totalCount: 5 }],
        delimiter: '/',
      });
    }
    if (parsed.pathname.endsWith('/api/messages')) return json({ ok: true, items: [], total: 0 });
    throw new Error(`unexpected request ${url}`);
  };
  const ews = loadPlugin('en', { fetch: ewsFetch });
  const ewsT = ews.plugin.__test;
  ewsT.ui.set((prev) => ({
    ...prev,
    account: { id: 'acc-ews', configured: true, kind: 'ews', provider: 'exchange', email: 'me@example.com' },
    activeId: 'acc-ews',
    view: 'mail',
    folder: 'inbox',
    folders: ewsT.createFoldersState(),
  }));
  assert.equal(await ewsT.actions.loadFolders(), true);
  const ewsState = ewsT.ui.getSnapshot();
  assert.equal(ewsCalls.filter((entry) => entry.pathname.endsWith('/api/folders')).length, 1);
  assert.equal(ewsState.folders.loaded, true);
  assert.equal(ewsState.folders.supported, true);
  assert.equal(ewsState.folders.items.length, 1);
  const ewsTree = ewsT.Folders({ state: ewsState });
  assert.ok(JSON.stringify(ewsTree).includes(ewsT.dictionaries.en['folders.custom']));
  assert.ok(findTreeNode(ewsTree, (node) => String(node.props?.title || '') === 'ewsfolder:QUJD'));
  assert.equal(findTreeNode(ewsTree, (node) => String(node.props?.className || '').includes('manage-folders')), null);
  const ewsTargets = ewsT.moveTargetFolders(ewsState);
  assert.ok(ewsTargets.some((target) => target.value === 'ewsfolder:QUJD'));
  assert.ok(ewsTargets.some((target) => target.value === 'sentitems'));
  assert.ok(!ewsTargets.some((target) => target.value === 'inbox'), 'the current folder is excluded');
  ewsT.actions.openFolderManager();
  assert.equal(ewsT.ui.getSnapshot().folders.managing, false);

  // A server-side MAIL_UNSUPPORTED (e.g. exchange-like account not flagged as EWS) also hides the section.
  fail = false;
  const unsupportedFetch = async (url) => {
    const parsed = new URL(String(url));
    if (parsed.pathname.endsWith('/api/folders')) {
      return json({ ok: false, error: { code: 'MAIL_UNSUPPORTED', message: 'unsupported' } }, { ok: false, status: 400 });
    }
    if (parsed.pathname.endsWith('/api/messages')) return json({ ok: true, items: [], total: 0 });
    throw new Error(`unexpected request ${parsed.pathname}`);
  };
  const unsupported = loadPlugin('en', { fetch: unsupportedFetch });
  const uT = unsupported.plugin.__test;
  setFolderState(uT.ui);
  assert.equal(await uT.actions.loadFolders(), false);
  const uState = uT.ui.getSnapshot();
  assert.equal(uState.folders.supported, false);
  assert.equal(uState.folders.items.length, 0);
  assert.equal(uState.folders.error, null);
  const uTree = uT.Folders({ state: uState });
  assert.equal(findTreeNode(uTree, (node) => String(node.props?.className || '').includes('manage-folders')), null);
});

test('a vanished active custom folder falls back to inbox on folder refresh, and account reset clears folders', async () => {
  const calls = [];
  const fetch = async (url, options = {}) => {
    const parsed = new URL(String(url));
    calls.push({ pathname: parsed.pathname, query: parsed.searchParams, method: options.method || 'GET' });
    if (parsed.pathname.endsWith('/api/folders')) {
      return json({ ok: true, folders: [{ path: 'INBOX', name: 'INBOX', protected: true, specialUse: 'inbox' }, { path: 'Work', name: 'Work', protected: false }], delimiter: '/' });
    }
    if (parsed.pathname.endsWith('/api/messages')) return json({ ok: true, items: [], total: 0 });
    throw new Error(`unexpected request ${parsed.pathname}`);
  };
  const { plugin } = loadPlugin('en', { fetch });
  const T = plugin.__test;
  const { actions, ui } = T;

  // The current folder is missing from the freshly loaded list.
  setFolderState(ui, {
    folder: 'Gone',
    selectedId: 'm-1',
    message: { id: 'm-1', subject: 'Old', bodyType: 'text', body: 'x' },
    reading: true,
  });
  assert.equal(await actions.loadFolders(), true);
  await tick(20);
  let state = ui.getSnapshot();
  assert.equal(state.folder, 'inbox');
  assert.equal(state.selectedId, '');
  assert.equal(state.message, null);
  assert.equal(state.readerLoading, false);
  const messageCall = calls.filter((call) => call.pathname.endsWith('/api/messages')).at(-1);
  assert.ok(messageCall);
  assert.equal(messageCall.query.get('folder'), 'inbox');

  // An existing custom folder stays selected on refresh.
  setFolderState(ui, { folder: 'Work' });
  await actions.loadFolders();
  await tick(20);
  assert.equal(ui.getSnapshot().folder, 'Work');

  // Switching accounts resets the folder store and manager state.
  ui.set((prev) => ({ ...prev, folders: { ...prev.folders, managing: true, busy: 'create', newName: 'Temp' } }));
  actions.resetMailboxView();
  state = ui.getSnapshot();
  assert.equal(state.folder, 'inbox');
  assert.equal(state.folders.items.length, 0);
  assert.equal(state.folders.managing, false);
  assert.equal(state.folders.busy, '');
});

test('the manager lists protected and custom folders, validates names and creates folders with busy states and errors', async () => {
  const calls = [];
  const folders = [
    { path: 'INBOX', name: 'INBOX', delimiter: '/', specialUse: 'inbox', protected: true },
    { path: 'Sent', name: 'Sent', delimiter: '/', specialUse: 'sent', protected: true },
    { path: 'Work', name: 'Work', delimiter: '/', specialUse: '', protected: false },
  ];
  let createGate = null;
  let releaseCreate = null;
  let failCreate = false;
  const fetch = async (url, options = {}) => {
    const parsed = new URL(String(url));
    const method = options.method || 'GET';
    let body = null;
    if (typeof options.body === 'string') body = JSON.parse(options.body);
    calls.push({ pathname: parsed.pathname, method, body });
    if (parsed.pathname.endsWith('/api/folders')) return json({ ok: true, folders: folders.slice(), delimiter: '/' });
    if (parsed.pathname.endsWith('/api/messages')) return json({ ok: true, items: [], total: 0 });
    if (parsed.pathname.endsWith('/api/folders/create')) {
      if (createGate) await createGate;
      if (failCreate) return json({ ok: false, error: { code: 'MAIL_INVALID', message: 'already exists' } }, { ok: false, status: 400 });
      const folder = { path: body.name, name: body.name, delimiter: '/', specialUse: '', protected: false };
      folders.push(folder);
      return json({ ok: true, folder });
    }
    throw new Error(`unexpected request ${method} ${parsed.pathname}`);
  };
  const { plugin } = loadPlugin('en', { fetch });
  const T = plugin.__test;
  const { actions, ui } = T;
  const dict = T.dictionaries.en;
  setFolderState(ui);
  await actions.loadFolders();
  actions.openFolderManager();
  await tick(20);
  assert.equal(ui.getSnapshot().folders.managing, true);

  let tree = T.FolderManager({ state: ui.getSnapshot() });
  assert.ok(tree.props.className.includes('folder-scrim'));
  const rows = findAllTreeNodes(
    tree,
    (node) => node.type === 'div' && String(node.props?.className || '').split(' ').includes('folder-row'),
  );
  assert.equal(rows.length, 3);
  const inboxRow = rows.find((row) => row.props.className.includes('protected'));
  assert.ok(inboxRow);
  assert.ok(JSON.stringify(inboxRow).includes(dict['folders.protected']));
  const inboxButtons = findAllTreeNodes(inboxRow, (node) => node.type === 'button');
  assert.equal(
    inboxButtons.filter((button) => /rename|empty|delete/i.test(String(button.props?.['aria-label'] || ''))).length,
    0,
  );
  const workButtons = findAllTreeNodes(
    rows.find((row) => !row.props.className.includes('protected')),
    (node) => node.type === 'button',
  );
  assert.equal(workButtons.length, 3);
  assert.ok(workButtons.some((button) => button.props['aria-label'] === `${dict['folders.rename']}: Work`));
  assert.ok(workButtons.some((button) => button.props['aria-label'] === `${dict['folders.empty']}: Work`));
  assert.ok(workButtons.some((button) => button.props['aria-label'] === `${dict['folders.delete']}: Work`));
  assert.ok(findTreeNode(tree, (node) => node.type === 'form' && String(node.props?.className || '').includes('folder-add')));
  const nameInput = findTreeNode(tree, (node) => node.type === 'input' && node.props?.['aria-label'] === dict['folders.namePlaceholder']);
  assert.ok(nameInput);
  assert.equal(nameInput.props.value, '');
  const createButton = findTreeNode(tree, (node) => node.type === 'button' && node.props?.type === 'submit');
  assert.equal(createButton.props.disabled, true);
  assert.equal(findTreeNode(tree, (node) => node.type === 'select'), null);

  // Loading state inside the manager.
  const loadingTree = T.FolderManager({
    state: { ...ui.getSnapshot(), folders: { ...T.createFoldersState(), loading: true } },
  });
  assert.ok(JSON.stringify(loadingTree).includes(dict['folders.loading']));

  // Local validation: empty, too long, delimiter and control characters never call the API.
  for (const [value, expected] of [
    ['', dict['folders.needName']],
    ['   ', dict['folders.needName']],
    ['x'.repeat(101), dict['folders.nameTooLong']],
    ['Bad/Name', dict['folders.invalidName']],
    [`Bad${String.fromCharCode(1)}Name`, dict['folders.invalidName']],
  ]) {
    actions.setFolderManagerNewName(value);
    assert.equal(await actions.createFolder(), false);
    assert.equal(ui.getSnapshot().folders.formError, expected);
    assert.equal(calls.some((call) => call.pathname.endsWith('/api/folders/create')), false);
  }

  // Busy state while the create request is in flight disables the form and row actions.
  actions.setFolderManagerNewName('Projects');
  createGate = new Promise((resolve) => {
    releaseCreate = resolve;
  });
  const pending = actions.createFolder();
  await tick(5);
  let state = ui.getSnapshot();
  assert.equal(state.folders.busy, 'create');
  tree = T.FolderManager({ state });
  const busyCreate = findTreeNode(tree, (node) => node.type === 'button' && node.props?.type === 'submit');
  assert.equal(busyCreate.props.disabled, true);
  assert.ok(JSON.stringify(busyCreate).includes(dict['folders.creating']));
  assert.ok(findTreeNode(tree, (node) => node.type === 'input' && node.props?.disabled === true));
  const busyRowButtons = findAllTreeNodes(
    tree,
    (node) => node.type === 'button' && /^(rename|empty|delete): /i.test(String(node.props?.['aria-label'] || '')),
  );
  assert.ok(busyRowButtons.length > 0);
  assert.ok(busyRowButtons.every((button) => button.props.disabled === true));
  releaseCreate();
  createGate = null;
  assert.equal(await pending, true);
  await tick(20);
  state = ui.getSnapshot();
  assert.equal(state.folders.busy, '');
  assert.equal(state.folders.newName, '');
  assert.equal(state.folders.formError, '');
  assert.equal(state.toast.message, T.t('folders.created', { name: 'Projects' }));
  const createCall = calls.find((call) => call.pathname.endsWith('/api/folders/create'));
  assert.deepEqual(createCall.body, { name: 'Projects' });
  assert.ok(state.folders.items.some((folder) => folder.path === 'Projects'));
  assert.ok(calls.filter((call) => call.pathname.endsWith('/api/folders')).length >= 2);
  assert.ok(calls.some((call) => call.pathname.endsWith('/api/messages')));

  // A server error is shown inline and toasted, and the draft name is kept for correction.
  failCreate = true;
  actions.setFolderManagerNewName('Duplicate');
  assert.equal(await actions.createFolder(), false);
  state = ui.getSnapshot();
  assert.equal(state.folders.busy, '');
  assert.equal(state.folders.newName, 'Duplicate');
  assert.equal(state.folders.formError, dict['error.MAIL_INVALID']);
  assert.equal(state.toast.message, T.t('folders.createFailed', { message: dict['error.MAIL_INVALID'] }));
  assert.equal(state.toast.error, true);

  actions.closeFolderManager();
  assert.equal(ui.getSnapshot().folders.managing, false);
});

test('renaming a folder follows the active folder, validates the dialog and falls back when the new path vanishes', async () => {
  const calls = [];
  let folders = folderList();
  let failRename = false;
  let hideRenamedPath = '';
  const fetch = async (url, options = {}) => {
    const parsed = new URL(String(url));
    const method = options.method || 'GET';
    let body = null;
    if (typeof options.body === 'string') body = JSON.parse(options.body);
    calls.push({ pathname: parsed.pathname, method, body, query: parsed.searchParams });
    if (parsed.pathname.endsWith('/api/folders')) {
      return json({ ok: true, folders: folders.filter((folder) => folder.path !== hideRenamedPath), delimiter: '/' });
    }
    if (parsed.pathname.endsWith('/api/messages')) return json({ ok: true, items: [], total: 0 });
    if (parsed.pathname.endsWith('/api/folders/rename')) {
      if (failRename) return json({ ok: false, error: { code: 'MAIL_INVALID', message: 'rename refused' } }, { ok: false, status: 400 });
      const current = folders.find((folder) => folder.path === body.path);
      const lastSlash = String(body.path).lastIndexOf('/');
      const newPath = lastSlash >= 0 ? `${String(body.path).slice(0, lastSlash)}/${body.newName}` : body.newName;
      const folder = { ...(current || {}), path: newPath, name: body.newName, protected: false };
      folders = folders.map((item) => (item.path === body.path ? folder : item));
      return json({ ok: true, folder });
    }
    throw new Error(`unexpected request ${method} ${parsed.pathname}`);
  };
  const { plugin } = loadPlugin('en', { fetch });
  const T = plugin.__test;
  const { actions, ui } = T;
  const dict = T.dictionaries.en;
  setFolderState(ui, {
    folder: 'Work',
    selectedId: 'm-1',
    message: { id: 'm-1', subject: 'Hello', bodyType: 'text', body: 'x' },
    reading: true,
  });
  await actions.loadFolders();
  actions.openFolderManager();
  await tick(20);
  const workFolder = ui.getSnapshot().folders.items.find((folder) => folder.path === 'Work');
  assert.ok(workFolder);

  // Protected folders are rejected locally without any dialog or API call.
  const inbox = ui.getSnapshot().folders.items.find((folder) => folder.path === 'INBOX');
  assert.equal(await actions.renameFolder(inbox), false);
  assert.equal(ui.getSnapshot().dialog, null);
  assert.equal(calls.some((call) => call.pathname.endsWith('/api/folders/rename')), false);

  // The rename dialog validates the new name inline before calling the API.
  const pending = actions.renameFolder(workFolder);
  let state = ui.getSnapshot();
  assert.ok(state.dialog);
  assert.equal(state.dialog.title, dict['folders.renameTitle']);
  assert.equal(state.dialog.body, T.t('folders.renameBody', { name: 'Work' }));
  assert.equal(state.dialog.input, 'Work');
  ui.set((prev) => ({ ...prev, dialog: { ...prev.dialog, input: 'Bad/Name' } }));
  actions.confirmDialog();
  state = ui.getSnapshot();
  assert.ok(state.dialog);
  assert.equal(state.dialog.error, dict['folders.invalidName']);
  assert.equal(calls.some((call) => call.pathname.endsWith('/api/folders/rename')), false);

  ui.set((prev) => ({ ...prev, dialog: { ...prev.dialog, input: 'Job' } }));
  actions.confirmDialog();
  assert.equal(await pending, true);
  await tick(20);
  state = ui.getSnapshot();
  assert.equal(state.folder, 'Job');
  assert.equal(state.selectedId, '');
  assert.equal(state.message, null);
  assert.equal(state.reading, false);
  assert.equal(state.folders.busy, '');
  assert.equal(state.toast.message, T.t('folders.renamed', { name: 'Job' }));
  const renameCall = calls.find((call) => call.pathname.endsWith('/api/folders/rename'));
  assert.deepEqual(renameCall.body, { path: 'Work', newName: 'Job' });
  const messageFolder = calls.filter((call) => call.pathname.endsWith('/api/messages')).at(-1).query.get('folder');
  assert.equal(messageFolder, 'Job');
  assert.ok(state.folders.items.some((folder) => folder.path === 'Job'));
  assert.equal(state.folders.items.some((folder) => folder.path === 'Work'), false);
  actions.closeFolderManager();

  // Server errors are surfaced inline and toasted; the active folder stays put.
  failRename = true;
  const jobFolder = ui.getSnapshot().folders.items.find((folder) => folder.path === 'Job');
  const failed = actions.renameFolder(jobFolder);
  ui.set((prev) => ({ ...prev, dialog: { ...prev.dialog, input: 'Renamed' } }));
  actions.confirmDialog();
  assert.equal(await failed, false);
  state = ui.getSnapshot();
  assert.equal(state.folder, 'Job');
  assert.equal(state.folders.busy, '');
  assert.equal(state.folders.formError, dict['error.MAIL_INVALID']);
  assert.equal(state.toast.message, T.t('folders.renameFailed', { message: dict['error.MAIL_INVALID'] }));
  assert.equal(state.toast.error, true);
  failRename = false;

  // If the renamed path is missing from the refreshed folder list, fall back to inbox.
  hideRenamedPath = 'Next';
  setFolderState(ui, { folder: 'Job' });
  ui.set((prev) => ({ ...prev, folders: { ...prev.folders, items: folders.slice() } }));
  await actions.loadFolders();
  const currentJob = ui.getSnapshot().folders.items.find((folder) => folder.path === 'Job');
  const losing = actions.renameFolder(currentJob);
  ui.set((prev) => ({ ...prev, dialog: { ...prev.dialog, input: 'Next' } }));
  actions.confirmDialog();
  assert.equal(await losing, true);
  await tick(20);
  state = ui.getSnapshot();
  assert.equal(state.folder, 'inbox');
  assert.equal(state.selectedId, '');
  assert.ok(calls.filter((call) => call.pathname.endsWith('/api/messages')).length > 0);
});

test('deleting and emptying folders confirms in-app, protects system folders and refreshes the list', async () => {
  const calls = [];
  let folders = [
    { path: 'INBOX', name: 'INBOX', delimiter: '/', specialUse: 'inbox', protected: true },
    { path: 'Work', name: 'Work', delimiter: '/', specialUse: '', protected: false },
    { path: 'Archive', name: 'Archive', delimiter: '/', specialUse: '', protected: false },
  ];
  let failEmpty = false;
  const fetch = async (url, options = {}) => {
    const parsed = new URL(String(url));
    const method = options.method || 'GET';
    let body = null;
    if (typeof options.body === 'string') body = JSON.parse(options.body);
    calls.push({ pathname: parsed.pathname, method, body, query: parsed.searchParams });
    if (parsed.pathname.endsWith('/api/folders')) return json({ ok: true, folders: folders.slice(), delimiter: '/' });
    if (parsed.pathname.endsWith('/api/messages')) return json({ ok: true, items: [], total: 0 });
    if (parsed.pathname.endsWith('/api/folders/delete')) {
      folders = folders.filter((folder) => folder.path !== body.path);
      return json({ ok: true, removed: true });
    }
    if (parsed.pathname.endsWith('/api/folders/empty')) {
      if (failEmpty) return json({ ok: false, error: { code: 'MAIL_INVALID', message: 'empty refused' } }, { ok: false, status: 400 });
      return json({ ok: true, emptied: 3 });
    }
    throw new Error(`unexpected request ${method} ${parsed.pathname}`);
  };
  const { plugin } = loadPlugin('en', { fetch });
  const T = plugin.__test;
  const { actions, ui } = T;
  const dict = T.dictionaries.en;
  setFolderState(ui, {
    folder: 'Work',
    selectedId: 'm-1',
    message: { id: 'm-1', subject: 'Hello', bodyType: 'text', body: 'x' },
    reading: true,
  });
  await actions.loadFolders();
  actions.openFolderManager();
  await tick(20);
  const workFolder = ui.getSnapshot().folders.items.find((folder) => folder.path === 'Work');
  const inboxFolder = ui.getSnapshot().folders.items.find((folder) => folder.path === 'INBOX');

  // Protected folders can never be deleted or emptied, even if called directly.
  assert.equal(await actions.deleteFolder(inboxFolder), false);
  assert.equal(await actions.emptyFolder(inboxFolder), false);
  assert.equal(calls.some((call) => call.pathname.endsWith('/api/folders/delete')), false);
  assert.equal(calls.some((call) => call.pathname.endsWith('/api/folders/empty')), false);

  // Cancelling the delete confirmation leaves the folder and the API untouched.
  const cancelled = actions.deleteFolder(workFolder);
  let state = ui.getSnapshot();
  assert.equal(state.dialog.title, dict['folders.deleteTitle']);
  assert.equal(state.dialog.body, T.t('folders.deleteBody', { name: 'Work' }));
  assert.equal(state.dialog.danger, true);
  assert.equal(state.dialog.confirm, dict['folders.delete']);
  actions.cancelDialog();
  assert.equal(await cancelled, false);
  assert.equal(calls.some((call) => call.pathname.endsWith('/api/folders/delete')), false);

  // Confirming deletes the active folder and falls back to inbox immediately.
  const deleting = actions.deleteFolder(workFolder);
  state = ui.getSnapshot();
  assert.ok(state.dialog);
  actions.confirmDialog();
  assert.equal(await deleting, true);
  await tick(20);
  state = ui.getSnapshot();
  const deleteCall = calls.find((call) => call.pathname.endsWith('/api/folders/delete'));
  assert.deepEqual(deleteCall.body, { path: 'Work' });
  assert.equal(state.folder, 'inbox');
  assert.equal(state.selectedId, '');
  assert.equal(state.message, null);
  assert.equal(state.folders.busy, '');
  assert.equal(state.toast.message, T.t('folders.deletedNotice', { name: 'Work' }));
  assert.equal(state.folders.items.some((folder) => folder.path === 'Work'), false);
  assert.equal(calls.filter((call) => call.pathname.endsWith('/api/messages')).at(-1).query.get('folder'), 'inbox');
  assert.equal(state.folders.managing, true);

  // Emptying a non-active folder confirms, calls the API and refreshes the list without changing folder.
  const archiveFolder = state.folders.items.find((folder) => folder.path === 'Archive');
  assert.ok(archiveFolder);
  const cancelledEmpty = actions.emptyFolder(archiveFolder);
  state = ui.getSnapshot();
  assert.equal(state.dialog.title, dict['folders.emptyTitle']);
  assert.equal(state.dialog.body, T.t('folders.emptyBody', { name: 'Archive' }));
  assert.equal(state.dialog.danger, true);
  actions.cancelDialog();
  assert.equal(await cancelledEmpty, false);
  assert.equal(calls.some((call) => call.pathname.endsWith('/api/folders/empty')), false);

  // Emptying the active folder clears the open reader selection and reloads its list.
  setFolderState(ui, {
    folder: 'Archive',
    selectedId: 'm-2',
    message: { id: 'm-2', subject: 'Old', bodyType: 'text', body: 'x' },
    reading: true,
  });
  ui.set((prev) => ({ ...prev, folders: { ...prev.folders, items: state.folders.items.slice() } }));
  const emptying = actions.emptyFolder(ui.getSnapshot().folders.items.find((folder) => folder.path === 'Archive'));
  state = ui.getSnapshot();
  assert.ok(state.dialog);
  actions.confirmDialog();
  assert.equal(await emptying, true);
  await tick(20);
  state = ui.getSnapshot();
  const emptyCall = calls.find((call) => call.pathname.endsWith('/api/folders/empty'));
  assert.deepEqual(emptyCall.body, { path: 'Archive' });
  assert.equal(state.folder, 'Archive');
  assert.equal(state.selectedId, '');
  assert.equal(state.message, null);
  assert.equal(state.folders.busy, '');
  assert.equal(state.toast.message, T.t('folders.emptied', { name: 'Archive' }));
  assert.equal(calls.filter((call) => call.pathname.endsWith('/api/messages')).at(-1).query.get('folder'), 'Archive');

  // Server errors leave the folder in place, clear busy and show the error inline + toast.
  failEmpty = true;
  const archiveAgain = ui.getSnapshot().folders.items.find((folder) => folder.path === 'Archive');
  const failed = actions.emptyFolder(archiveAgain);
  state = ui.getSnapshot();
  actions.confirmDialog();
  assert.equal(await failed, false);
  state = ui.getSnapshot();
  assert.equal(state.folders.busy, '');
  assert.equal(state.folders.formError, dict['error.MAIL_INVALID']);
  assert.equal(state.toast.message, T.t('folders.emptyFailed', { message: dict['error.MAIL_INVALID'] }));
  assert.equal(state.toast.error, true);
  assert.equal(state.folders.items.some((folder) => folder.path === 'Archive'), true);
});

test('folder manager markup, wiring and security invariants stay within the client rules', () => {
  const en = loadPlugin('en');
  const zh = loadPlugin('zh');
  const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8');
  for (const needle of [
    "api('folders')",
    "api('folders/create'",
    "api('folders/rename'",
    "api('folders/delete'",
    "api('folders/empty'",
    'function FolderManager',
    'function loadFolders',
    'function createFolder',
    'function renameFolder',
    'function deleteFolder',
    'function emptyFolder',
    "folders: createFoldersState()",
    'switchFolder(path)',
  ]) {
    assert.ok(source.includes(needle), `client.js is missing ${needle}`);
  }
  assert.equal((source.match(/dangerouslySetInnerHTML/g) || []).length, 1);
  assert.match(source, /dangerouslySetInnerHTML:\s*\{\s*__html:\s*sanitizeHtml\(message\.body\)\s*\}/);
  assert.doesNotMatch(source, /window\.(?:alert|confirm|prompt)\b/);
  assert.doesNotMatch(source, /\b(?:alert|confirm|prompt)\s*\(/);
  assert.doesNotMatch(source, /\bh\(\s*['"]select['"]/);
  assert.doesNotMatch(source, /createElement\(\s*['"]select['"]/);
  assert.doesNotMatch(source, /position:\s*['"]fixed['"]/);
  assert.doesNotMatch(source, /\bh\(\s*['"]iframe['"]/);
  assert.doesNotMatch(source, /postMessage/);
  assert.doesNotMatch(source, /shell\.bottom/);

  const dicts = en.plugin.__test.dictionaries;
  assert.deepEqual(Object.keys(dicts.en).sort(), Object.keys(dicts.zh).sort());
  assert.equal(en.plugin.__test.t('folders.manage'), 'Manage folders');
  assert.equal(zh.plugin.__test.t('folders.manage'), '管理文件夹');
  assert.equal(en.plugin.__test.t('folders.createFailed', { message: 'x' }), 'Could not create folder: x');
  assert.equal(zh.plugin.__test.t('folders.createFailed', { message: 'x' }), '新建文件夹失败：x');

  // FolderManager markup: accessible dialog, no native selects, no action buttons for protected folders.
  const state = {
    ...en.plugin.__test.getState(),
    folders: {
      ...en.plugin.__test.createFoldersState(),
      loaded: true,
      items: folderList(),
      managing: true,
    },
  };
  const tree = en.plugin.__test.FolderManager({ state });
  const dialog = findTreeNode(tree, (node) => node.type === 'section' && node.props?.role === 'dialog');
  assert.ok(dialog);
  assert.equal(dialog.props['aria-modal'], true);
  assert.equal(dialog.props['aria-labelledby'], 'dsh-flash-mail-folder-manager-title');
  assert.equal(findTreeNode(tree, (node) => node.type === 'select'), null);
  assert.equal(findTreeNode(tree, (node) => node.type === 'button' && node.props?.title === en.plugin.__test.dictionaries.en['dialog.close']) !== null, true);
});
