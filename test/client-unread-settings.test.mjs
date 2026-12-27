// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin
// Modified 2026-12-22: settings UI coverage for the unread badge polling interval.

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

function createSettingsFetch(initial = {}) {
  const state = {
    autoCollectContacts: true,
    unreadPollMinutes: 5,
    ...initial,
  };
  const calls = [];
  const fetch = async (url, options = {}) => {
    const href = String(url);
    const method = options.method || 'GET';
    let body = null;
    if (typeof options.body === 'string') body = JSON.parse(options.body);
    calls.push({ href, method, body });
    if (!href.includes('/api/settings')) throw new Error(`unexpected request ${href}`);
    if (method === 'POST') {
      if (state.failPost) {
        return { ok: false, status: 400, json: async () => ({ ok: false, error: { code: 'MAIL_INVALID', message: 'bad settings' } }) };
      }
      if (body && 'unreadPollMinutes' in body) state.unreadPollMinutes = body.unreadPollMinutes;
      if (body && 'autoCollectContacts' in body) state.autoCollectContacts = body.autoCollectContacts;
      return { ok: true, status: 200, json: async () => ({ ok: true, autoCollectContacts: state.autoCollectContacts, unreadPollMinutes: state.unreadPollMinutes }) };
    }
    if (state.failGet) throw new Error('settings offline');
    return { ok: true, status: 200, json: async () => ({ ok: true, autoCollectContacts: state.autoCollectContacts, unreadPollMinutes: state.unreadPollMinutes }) };
  };
  return { fetch, calls, state };
}

test('the settings dialog exposes a validated, saved unread polling interval in minutes', async () => {
  const { fetch, calls, state: server } = createSettingsFetch({ unreadPollMinutes: 7 });
  const { plugin } = loadPlugin('en', { fetch });
  const T = plugin.__test;
  const { actions, ui } = T;
  const dict = T.dictionaries.en;

  await actions.loadSettings();
  let state = ui.getSnapshot();
  assert.equal(state.settings.loaded, true);
  assert.equal(state.settings.unreadPollMinutes, 7);
  assert.equal(state.settings.unreadPollInput, '7');
  assert.equal(T.unreadPollStore.getSnapshot(), 7);

  actions.setSettingsTab('other');
  state = ui.getSnapshot();
  assert.equal(state.settings.tab, 'other');
  let tree = T.SettingsPanel({ state });
  const input = findTreeNode(tree, (node) => node.type === 'input' && node.props?.type === 'number');
  assert.ok(input, 'the numeric interval input is rendered');
  assert.equal(input.props.min, 0);
  assert.equal(input.props.max, 1440);
  assert.equal(input.props.step, 1);
  assert.equal(input.props.value, '7');
  assert.equal(input.props['aria-labelledby'], 'dsh-flash-mail-unread-poll-label');
  assert.equal(input.props['aria-describedby'], 'dsh-flash-mail-unread-poll-hint');
  assert.equal(findTreeNode(tree, (node) => node.type === 'select'), null);
  assert.ok(JSON.stringify(tree).includes(dict['settings.unreadPollLabel']));
  assert.ok(JSON.stringify(tree).includes(dict['settings.unreadPollHint']));
  const saveButton = findTreeNode(tree, (node) => node.type === 'button' && node.props?.type === 'submit');
  assert.ok(saveButton);
  assert.ok(JSON.stringify(saveButton).includes(dict['settings.unreadPollSave']));
  const form = findTreeNode(tree, (node) => node.type === 'form');
  assert.ok(form);
  assert.equal(typeof form.props.onSubmit, 'function');

  // Invalid values are rejected locally without POSTing.
  for (const invalid of ['', 'abc', '1.5', '-1', '1441']) {
    actions.setUnreadPollInput(invalid);
    assert.equal(await actions.saveUnreadPollSettings(), false, `input ${JSON.stringify(invalid)} should be rejected`);
    state = ui.getSnapshot();
    assert.equal(state.settings.unreadPollError, dict['settings.unreadPollInvalid']);
    assert.equal(state.settings.saving, false);
  }
  assert.equal(calls.some((call) => call.method === 'POST'), false);
  tree = T.SettingsPanel({ state });
  const alert = findTreeNode(tree, (node) => node.props?.role === 'alert' && node.type === 'p');
  assert.ok(alert);
  assert.equal(JSON.stringify(alert).includes(dict['settings.unreadPollInvalid']), true);
  assert.equal(
    findTreeNode(tree, (node) => node.type === 'input' && node.props?.type === 'number').props['aria-invalid'],
    'true',
  );

  // A valid integer posts only unreadPollMinutes and updates both state and the shared store.
  actions.setUnreadPollInput('15');
  assert.equal(await actions.saveUnreadPollSettings(), true);
  const post = calls.filter((call) => call.method === 'POST').at(-1);
  assert.deepEqual(post.body, { unreadPollMinutes: 15 });
  assert.equal(server.unreadPollMinutes, 15);
  state = ui.getSnapshot();
  assert.equal(state.settings.unreadPollMinutes, 15);
  assert.equal(state.settings.unreadPollInput, '15');
  assert.equal(state.settings.saved, true);
  assert.equal(state.settings.saving, false);
  assert.equal(state.settings.saveError, null);
  assert.equal(state.settings.unreadPollError, '');
  assert.equal(T.unreadPollStore.getSnapshot(), 15);
  tree = T.SettingsPanel({ state });
  assert.ok(JSON.stringify(tree).includes(dict['settings.saved']));
  assert.equal(findTreeNode(tree, (node) => node.type === 'input' && node.props?.type === 'number').props.value, '15');

  // Closing settings discards unsaved edits and keeps the saved value for reopen.
  actions.setUnreadPollInput('99');
  assert.equal(ui.getSnapshot().settings.unreadPollInput, '99');
  actions.closeSettings();
  state = ui.getSnapshot();
  assert.equal(state.settings.open, false);
  assert.equal(state.settings.unreadPollInput, '15');
  assert.equal(state.settings.unreadPollError, '');
  await actions.loadSettings();
  assert.equal(ui.getSnapshot().settings.unreadPollInput, '15');
  actions.openSettings();
  await new Promise((resolve) => setImmediate(resolve));
  state = ui.getSnapshot();
  assert.equal(state.settings.open, true);
  assert.equal(state.settings.unreadPollMinutes, 15);
  assert.equal(state.settings.unreadPollInput, '15');
  actions.closeSettings();
});

test('loading settings and toggling auto-collect keep the polling interval in sync', async () => {
  const { fetch, calls, state: server } = createSettingsFetch({ unreadPollMinutes: 6 });
  const { plugin } = loadPlugin('en', { fetch });
  const T = plugin.__test;
  const { actions, ui } = T;

  // The shared settings fetch caches the interval, and a second call reuses it.
  assert.equal(await actions.loadUnreadPollSettings(), 6);
  assert.equal(T.unreadPollStore.getSnapshot(), 6);
  assert.equal(ui.getSnapshot().settings.unreadPollMinutes, 6);
  assert.equal(ui.getSnapshot().settings.unreadPollInput, '6');
  assert.equal(await actions.loadUnreadPollSettings(), 6);
  assert.equal(calls.filter((call) => call.method === 'GET').length, 1);

  await actions.loadSettings();
  assert.equal(ui.getSnapshot().settings.unreadPollInput, '6');

  // The auto-collect response also carries unreadPollMinutes; the store follows it.
  server.unreadPollMinutes = 9;
  await actions.toggleAutoCollect(false);
  let state = ui.getSnapshot();
  assert.equal(state.settings.autoCollectContacts, false);
  assert.equal(state.settings.unreadPollMinutes, 9);
  assert.equal(state.settings.unreadPollInput, '9');
  assert.equal(state.settings.saving, false);
  assert.equal(state.settings.saved, true);
  assert.equal(T.unreadPollStore.getSnapshot(), 9);
  const togglePost = calls.filter((call) => call.method === 'POST').at(-1);
  assert.deepEqual(togglePost.body, { autoCollectContacts: false });

  await actions.loadSettings();
  state = ui.getSnapshot();
  assert.equal(state.settings.autoCollectContacts, false);
  assert.equal(state.settings.unreadPollMinutes, 9);
  assert.equal(state.settings.unreadPollInput, '9');
});

test('a failed settings load keeps the 5-minute default and a failed save keeps the input', async () => {
  // Failed initial load: default 5 remains and the shared store can retry later.
  {
    const { fetch, calls, state: server } = createSettingsFetch();
    server.failGet = true;
    const { plugin } = loadPlugin('en', { fetch });
    const T = plugin.__test;
    assert.equal(await T.actions.loadUnreadPollSettings(), 5);
    assert.equal(T.unreadPollStore.getSnapshot(), 5);
    assert.equal(await T.actions.loadUnreadPollSettings(), 5);
    assert.equal(calls.filter((call) => call.method === 'GET').length, 2, 'a failed load is retried');
    await T.actions.loadSettings();
    assert.equal(T.ui.getSnapshot().settings.loaded, false);
    assert.equal(T.ui.getSnapshot().settings.loadError?.message, 'settings offline');
    assert.equal(T.ui.getSnapshot().settings.unreadPollInput, '5');
    assert.equal(T.unreadPollStore.getSnapshot(), 5);
  }

  // Failed save: validation passed, POST failed, input stays and the interval store is unchanged.
  {
    const { fetch, calls, state: server } = createSettingsFetch({ unreadPollMinutes: 5 });
    const { plugin } = loadPlugin('en', { fetch });
    const T = plugin.__test;
    const { actions, ui } = T;
    await actions.loadSettings();
    actions.setUnreadPollInput('8');
    server.failPost = true;
    assert.equal(await actions.saveUnreadPollSettings(), false);
    const state = ui.getSnapshot();
    assert.equal(state.settings.saving, false);
    assert.equal(state.settings.saved, false);
    assert.ok(state.settings.saveError);
    assert.equal(state.settings.unreadPollInput, '8');
    assert.equal(state.settings.unreadPollMinutes, 5);
    assert.equal(T.unreadPollStore.getSnapshot(), 5);
    assert.equal(calls.filter((call) => call.method === 'POST').length, 1);
    actions.setSettingsTab('other');
    const tree = T.SettingsPanel({ state: ui.getSnapshot() });
    assert.ok(JSON.stringify(tree).includes(T.t('settings.saveFailed', { message: T.localizeError(state.settings.saveError) })));
    assert.equal(findTreeNode(tree, (node) => node.type === 'input' && node.props?.type === 'number').props.value, '8');

    server.failPost = false;
    assert.equal(await actions.saveUnreadPollSettings(), true);
    assert.equal(ui.getSnapshot().settings.unreadPollMinutes, 8);
    assert.equal(T.unreadPollStore.getSnapshot(), 8);
    assert.equal(ui.getSnapshot().settings.saved, true);
  }
});

test('unread polling settings copy exists in both embedded dictionaries and the markup stays in-app', () => {
  const en = loadPlugin('en').plugin.__test;
  const zh = loadPlugin('zh').plugin.__test;
  const enDict = en.dictionaries.en;
  const zhDict = zh.dictionaries.zh;
  assert.deepEqual(Object.keys(enDict).sort(), Object.keys(zhDict).sort());
  for (const key of ['settings.unreadPollLabel', 'settings.unreadPollHint', 'settings.unreadPollSave', 'settings.unreadPollInvalid']) {
    assert.ok(enDict[key], `missing English ${key}`);
    assert.ok(zhDict[key], `missing Chinese ${key}`);
  }
  assert.equal(en.t('settings.unreadPollLabel'), 'Unread badge check interval (minutes)');
  assert.equal(zh.t('settings.unreadPollLabel'), '未读角标检查间隔（分钟）');
  assert.equal(en.t('settings.unreadPollSave'), 'Save interval');
  assert.equal(zh.t('settings.unreadPollSave'), '保存间隔');
  assert.equal(en.t('settings.unreadPollInvalid'), 'Enter a whole number from 0 to 1440.');
  assert.equal(zh.t('settings.unreadPollInvalid'), '请输入 0 到 1440 之间的整数。');
  assert.ok(en.t('settings.unreadPollHint').includes('0–1440'));
  assert.ok(en.t('settings.unreadPollHint').includes('0 disables'));
  assert.ok(zh.t('settings.unreadPollHint').includes('0 表示关闭'));

  // Validation and delay helpers stay consistent with the backend range.
  assert.equal(en.unreadPollInputProblem('0'), '');
  assert.equal(en.unreadPollInputProblem('1440'), '');
  assert.equal(en.unreadPollInputProblem('1441'), 'settings.unreadPollInvalid');
  assert.equal(en.unreadPollInputProblem('-1'), 'settings.unreadPollInvalid');
  assert.equal(en.unreadPollInputProblem('2.5'), 'settings.unreadPollInvalid');
  assert.equal(en.unreadPollInputProblem('abc'), 'settings.unreadPollInvalid');
  assert.equal(en.unreadPollInputProblem(''), 'settings.unreadPollInvalid');
  assert.equal(en.normalizeUnreadPollMinutes('0'), 0);
  assert.equal(en.normalizeUnreadPollMinutes(1440), 1440);
  assert.equal(en.normalizeUnreadPollMinutes(1441, 5), 5);
  assert.equal(en.normalizeUnreadPollMinutes({}, 5), 5);

  const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8');
  for (const needle of [
    "loadUnreadPollSettings",
    "const unreadPollStore = createValueStore(UNREAD_POLL_DEFAULT_MINUTES)",
    "type: 'number'",
    'max: UNREAD_POLL_MAX_MINUTES',
    'step: 1',
    "api('settings', { method: 'POST', body: JSON.stringify({ unreadPollMinutes: minutes }) })",
    "settings.unreadPollLabel",
    "settings.unreadPollHint",
    "settings.unreadPollSave",
    "settings.unreadPollInvalid",
    "unreadPollInputProblem(state.unreadPollInput)",
  ]) {
    assert.ok(source.includes(needle), `client.js is missing ${needle}`);
  }
  assert.equal((source.match(/dangerouslySetInnerHTML/g) || []).length, 1);
  assert.doesNotMatch(source, /window\.(?:alert|confirm|prompt)\b/);
  assert.doesNotMatch(source, /\bh\(\s*['"]select['"]/);
  assert.doesNotMatch(source, /createElement\(\s*['"]select['"]/);
  assert.doesNotMatch(source, /position:\s*['"]fixed['"]/);
  assert.doesNotMatch(source, /\bh\(\s*['"]iframe['"]/);
  assert.doesNotMatch(source, /postMessage/);
  assert.doesNotMatch(source, /shell\.bottom/);

  const css = readFileSync(new URL('../public/mail-react.css', import.meta.url), 'utf8');
  assert.ok(css.includes('.dsh-flash-mail-root .settings-poll-input'));
  assert.ok(css.includes('.dsh-flash-mail-root .settings-poll-error'));
  assert.ok(css.includes('.dsh-flash-mail-root .settings-poll-control'));
  assert.equal(css.includes('position:fixed'), false);
});

test('settings saves stop on a same-field conflict from another window and keep local input', async () => {
  const { fetch, calls, state: server } = createSettingsFetch({ unreadPollMinutes: 5 });
  const { plugin } = loadPlugin('en', { fetch });
  const T = plugin.__test;
  const { actions, ui } = T;
  const dict = T.dictionaries.en;

  await actions.loadSettings();
  server.unreadPollMinutes = 9;
  actions.setUnreadPollInput('15');
  assert.equal(await actions.saveUnreadPollSettings(), false);
  let state = ui.getSnapshot();
  assert.equal(state.settings.saving, false);
  assert.equal(state.settings.saved, false);
  assert.equal(state.settings.conflict?.field, 'unreadPollMinutes');
  assert.equal(state.settings.unreadPollInput, '15', 'the local input is kept');
  assert.equal(calls.filter((call) => call.method === 'POST').length, 0, 'no stale write reaches the server');
  actions.setSettingsTab('other');
  state = ui.getSnapshot();
  const tree = T.SettingsPanel({ state });
  assert.ok(JSON.stringify(tree).includes(dict['settings.conflict']));
  const reload = findTreeNode(
    tree,
    (node) => node.type === 'button' && JSON.stringify(node.children).includes(dict['settings.conflictReload']),
  );
  assert.ok(reload, 'the conflict notice offers a reload action');

  await actions.loadSettings();
  state = ui.getSnapshot();
  assert.equal(state.settings.unreadPollMinutes, 9);
  assert.equal(state.settings.unreadPollInput, '9');
  assert.equal(state.settings.conflict, null);

  actions.setUnreadPollInput('15');
  assert.equal(await actions.saveUnreadPollSettings(), true);
  assert.equal(calls.filter((call) => call.method === 'POST').length, 1);

  await actions.loadSettings();
  server.autoCollectContacts = false;
  await actions.toggleAutoCollect(false);
  state = ui.getSnapshot();
  assert.equal(state.settings.saving, false);
  assert.equal(state.settings.conflict?.field, 'autoCollectContacts');
  assert.equal(state.settings.autoCollectContacts, true, 'the optimistic switch is rolled back');
  assert.equal(calls.filter((call) => call.method === 'POST').length, 1, 'the conflicting toggle is not written');
});
