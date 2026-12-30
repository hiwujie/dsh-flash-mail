// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

function interpolate(template, params) {
  if (!params) return template;
  return String(template).replace(/\{(\w+)\}/g, (match, name) => (name in params ? String(params[name]) : match));
}

function loadPlugin(activeLanguage, fetch) {
  let loaded;
  const sandbox = {
    URL,
    URLSearchParams,
    setTimeout,
    clearTimeout,
    console,
    fetch,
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
  };
  const plugin = loaded.factory(() => fakeReact);
  const dictionaries = {};
  plugin.apply({
    effect: (callback) => callback(),
    locale: {
      getSnapshot: () => ({ active: activeLanguage }),
      bind: (ns) => (key, params) => {
        const template = dictionaries[ns]?.[activeLanguage]?.[key];
        return template === undefined ? key : interpolate(template, params);
      },
      register: (ns, messages) => {
        dictionaries[ns] = messages;
        return () => delete dictionaries[ns];
      },
      subscribe: () => () => {},
    },
    slots: { inject: (_name, callback) => callback(), register: () => () => {} },
  });
  return { plugin, dictionaries };
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function findNode(node, predicate) {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findNode(child, predicate);
      if (found) return found;
    }
    return null;
  }
  if (!node || typeof node !== 'object') return null;
  if (predicate(node)) return node;
  return findNode(node.children || [], predicate);
}

function searchFetch(calls) {
  return async (url, options = {}) => {
    const href = String(url);
    calls.push({ href, method: options.method || 'GET' });
    if (href.includes('/api/contacts?')) {
      return {
        ok: true,
        json: async () => ({
          ok: true,
          contacts: [
            { name: '王倩琼', email: 'wangqianqiong@example.com' },
            { name: '王竺君', email: 'wangzhujun@example.com' },
          ],
          total: 2,
          offset: 0,
          limit: 5,
          hasMore: false,
        }),
      };
    }
    if (href.includes('/api/messages?')) {
      return {
        ok: true,
        json: async () => ({ ok: true, items: [], total: 0, offset: 0, limit: 30 }),
      };
    }
    throw new Error(`unexpected request ${href}`);
  };
}

test('search menu shows categorized searches and contact address suggestions', async () => {
  const calls = [];
  const { plugin } = loadPlugin('zh', searchFetch(calls));
  const { actions, ui } = plugin.__test;

  actions.onSearchInput('wang');
  await wait(240);
  let state = ui.getSnapshot();
  assert.equal(state.searchMenu.open, true);
  assert.equal(state.searchMenu.contacts.length, 2);
  const options = actions.searchMenuOptions(state);
  assert.deepEqual(
    Array.from(options, (option) => `${option.kind}:${option.field}`),
    [
      'category:from',
      'address:from',
      'address:from',
      'category:to',
      'address:to',
      'address:to',
      'category:subject',
      'category:text',
      'category:attachmentName',
    ],
  );
  const contactCall = calls.find((call) => call.href.includes('/api/contacts?'));
  assert.ok(contactCall.href.includes('q=wang'));
  assert.ok(contactCall.href.includes('limit=5'));

  const address = options.find((option) => option.kind === 'address' && option.field === 'from');
  actions.applySearchOption(address);
  await wait(20);
  state = ui.getSnapshot();
  assert.equal(state.searchField, 'from');
  assert.equal(state.query, 'wangqianqiong@example.com');
  assert.equal(state.searchMenu.open, false);
  const addressList = calls.filter((call) => call.href.includes('/api/messages?')).at(-1);
  assert.ok(addressList.href.includes('from=wangqianqiong%40example.com'));
  assert.equal(addressList.href.includes('q='), false);

  actions.runMailSearch('subject', 'Fw');
  await wait(20);
  const subjectList = calls.filter((call) => call.href.includes('/api/messages?')).at(-1);
  assert.ok(subjectList.href.includes('subject=Fw'));
  assert.equal(ui.getSnapshot().searchField, 'subject');

  actions.clearMailSearch();
  await wait(20);
  state = ui.getSnapshot();
  assert.equal(state.searchField, '');
  assert.equal(state.query, '');
  const cleared = calls.filter((call) => call.href.includes('/api/messages?')).at(-1);
  for (const key of ['q=', 'from=', 'to=', 'subject=', 'text=', 'attachmentName=']) {
    assert.equal(cleared.href.includes(key), false, `${key} is absent after clearing`);
  }
});

test('search menu supports keyboard selection and hides unsupported EWS categories', async () => {
  const calls = [];
  const { plugin } = loadPlugin('en', searchFetch(calls));
  const { actions, ui } = plugin.__test;

  actions.onSearchInput('wang');
  await wait(240);
  actions.setSearchMenuActive(1);
  let prevented = false;
  actions.onSearchKeyDown({
    key: 'Enter',
    isComposing: false,
    preventDefault: () => {
      prevented = true;
    },
    stopPropagation: () => {},
  });
  await wait(20);
  assert.equal(prevented, true);
  let state = ui.getSnapshot();
  assert.equal(state.searchField, 'from');
  assert.equal(state.query, 'wangqianqiong@example.com');
  assert.equal(state.searchMenu.open, false);

  ui.set((snapshot) => ({ ...snapshot, account: { kind: 'ews' } }));
  const ewsOptions = actions.searchMenuOptions(ui.getSnapshot());
  assert.deepEqual(
    Array.from(ewsOptions, (option) => `${option.kind}:${option.field}`),
    ['category:from', 'category:subject'],
  );
});

test('search input shows a clear button only while it has text', async () => {
  const calls = [];
  const { plugin } = loadPlugin('zh', searchFetch(calls));
  const { actions, ui } = plugin.__test;

  actions.onSearchInput('wang');
  await wait(240);
  let tree = plugin.__test.Topbar({ state: ui.getSnapshot() });
  const clear = findNode(tree, (node) => node.props?.className === 'search-clear');
  assert.ok(clear, 'non-empty search shows the clear button');
  clear.props.onClick();
  await wait(20);
  let state = ui.getSnapshot();
  assert.equal(state.searchText, '');
  assert.equal(state.query, '');
  assert.equal(state.searchField, '');
  assert.equal(state.searchMenu.open, false);

  tree = plugin.__test.Topbar({ state });
  assert.equal(findNode(tree, (node) => node.props?.className === 'search-clear'), null);
  const shortcut = findNode(tree, (node) => node.type === 'kbd' && node.children?.[0] === '/');
  assert.ok(shortcut, 'empty search shows the slash shortcut hint');
  const lastList = calls.filter((call) => call.href.includes('/api/messages?')).at(-1);
  assert.equal(lastList.href.includes('q='), false);
});

test('empty search renders the slash keycap inside the placeholder hint', () => {
  const calls = [];
  const { plugin, dictionaries } = loadPlugin('zh', searchFetch(calls));
  const { ui } = plugin.__test;
  const dict = dictionaries['dsh-flash-mail'].zh;
  const tree = plugin.__test.Topbar({ state: ui.getSnapshot() });
  const hint = findNode(tree, (node) => node.props?.className === 'search-hint');
  assert.ok(hint, 'empty search renders the inline hint overlay');
  assert.equal(hint.props['aria-hidden'], 'true');
  const kbd = findNode(hint, (node) => node.type === 'kbd');
  assert.equal(kbd.children?.[0], '/');
  assert.equal(kbd.props.title, dict['topbar.searchShortcut']);
  assert.deepEqual(hint.children, [dict['topbar.searchHintBefore'], kbd, dict['topbar.searchHintAfter']]);
  const input = findNode(tree, (node) => node.type === 'input' && node.props?.role === 'combobox');
  assert.equal(input.props.placeholder, dict['topbar.search']);
  assert.equal(findNode(tree, (node) => node.props?.className === 'search-clear'), null);

  ui.set((snapshot) => ({ ...snapshot, searchText: 'wang' }));
  const typed = plugin.__test.Topbar({ state: ui.getSnapshot() });
  assert.equal(findNode(typed, (node) => node.props?.className === 'search-hint'), null);
  assert.ok(findNode(typed, (node) => node.props?.className === 'search-clear'));
});
