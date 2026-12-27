// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin
// Modified 2026-12-22: P4b coverage for the embedded native DSH mail-assistant conversation.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

function interpolate(template, params) {
  if (!params) return template;
  return String(template).replace(/\{(\w+)\}/g, (match, name) => (name in params ? String(params[name]) : match));
}

function createStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
    removeItem(key) {
      map.delete(key);
    },
  };
}

function createFakeSessions({ aliveIds = [], createImpl } = {}) {
  const ids = aliveIds.slice();
  const calls = { create: [], retain: [], release: [] };
  let createCount = 0;
  return {
    calls,
    ids,
    sessions: {
      list: {
        getSnapshot: () => ({
          phase: 'ready',
          byId: Object.fromEntries(ids.map((id) => [id, { id }])),
          ids: ids.slice(),
        }),
      },
      async create(opts = {}) {
        calls.create.push(opts);
        createCount += 1;
        if (createImpl) return createImpl(opts, createCount, ids);
        const id = `sess-${createCount}`;
        ids.push(id);
        return id;
      },
      retain(id, opts) {
        calls.retain.push({ id, opts });
        const ref = {
          sessionId: id,
          released: false,
          release() {
            if (this.released) return;
            this.released = true;
            calls.release.push(id);
          },
          ready: Promise.resolve({ sessionId: id }),
        };
        return ref;
      },
    },
  };
}

function createFakeUiWorkspace() {
  const calls = { openSession: [], startSession: [] };
  return {
    calls,
    openSession(id) {
      calls.openSession.push(id);
    },
    startSession(workspaceId, options) {
      calls.startSession.push({ workspaceId, options });
    },
    openWorkspace() {
      return Promise.resolve();
    },
  };
}

function loadPlugin(options = {}) {
  let loaded;
  const active = options.language || 'en';
  const sandbox = {
    URL,
    URLSearchParams,
    console,
    setTimeout,
    clearTimeout,
    fetch: options.fetch,
    localStorage: options.storage,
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
  const registered = new Map();
  const slotInjections = [];
  const injected = [];
  const effects = [];
  const services = options.services || {};
  const locale = {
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
  };
  const ctx = {
    effect(callback, label) {
      const dispose = callback();
      effects.push({ label, dispose: typeof dispose === 'function' ? dispose : () => {} });
      return dispose;
    },
    locale,
    slots: {
      inject(name, callback) {
        slotInjections.push(name);
        return callback();
      },
      register(options, component) {
        const cell = options.name === 'main'
          ? `main:${options.key}`
          : options.name === 'sidebar.panellist'
            ? `sidebar.panellist:${options.id}`
            : options.name;
        const entry = { options, component };
        registered.set(cell, entry);
        return () => {
          if (registered.get(cell) === entry) registered.delete(cell);
        };
      },
    },
    get(name) {
      return services[name];
    },
  };
  if (options.withInject !== false) {
    ctx.inject = (deps, callback) => {
      injected.push(Array.from(deps));
      callback(ctx);
      return () => {};
    };
  }
  plugin.apply(ctx);
  return { plugin, ctx, dictionaries, registered, slotInjections, injected, effects, services };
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

function hostJson(value) {
  return JSON.parse(JSON.stringify(value));
}

test('the keyed main slot declares the native assistant slots and activates them with sessions/uiSession/uiConversation', () => {
  const fake = createFakeSessions();
  const uiWorkspace = createFakeUiWorkspace();
  const { plugin, registered, slotInjections, injected } = loadPlugin({
    services: { sessions: fake.sessions, uiWorkspace },
  });
  assert.deepEqual(injected[0], ['sessions', 'uiSession', 'uiConversation']);
  assert.ok(injected.some((names) => names.length === 1 && names[0] === 'inputTriggers'), '@mail source is optional');
  assert.ok(injected.some((names) => names.length === 1 && names[0] === 'commandUi'), '/mail commands are optional');
  assert.ok(slotInjections.includes('main'));
  assert.ok(slotInjections.includes('mail.agent.host'));
  assert.ok(slotInjections.includes('mail.agent.conversation'));

  const main = registered.get('main:dsh-flash-mail');
  assert.ok(main);
  assert.equal(main.component, plugin.__test.MailPanel);
  assert.deepEqual(Object.keys(main.options.children), ['mail.agent.host']);
  assert.deepEqual(hostJson(main.options.children['mail.agent.host']), { kind: 'single', scope: 'root' });

  const host = registered.get('mail.agent.host');
  assert.ok(host);
  assert.equal(host.component, plugin.__test.MailNativeAgentHost);
  assert.deepEqual(hostJson(host.options.children['mail.agent.conversation']), { kind: 'single', scope: 'session' });

  const conversation = registered.get('mail.agent.conversation');
  assert.ok(conversation);
  assert.equal(conversation.component, plugin.__test.MailNativeConversationPanel);
  assert.equal(typeof conversation.options.inject, 'function');
  assert.equal(typeof conversation.options.inject().openWorkspace, 'function');

  assert.equal(plugin.__test.getState().chatNativeReady, true);
  assert.ok(registered.has('sidebar.panellist:dsh-flash-mail'));
});

test('hosts without the optional services activate no native slots and keep the fallback path', async () => {
  const harness = loadPlugin({ withInject: false, services: {} });
  const { plugin, registered, injected } = harness;
  assert.deepEqual(injected, []);
  assert.equal(registered.has('mail.agent.host'), false);
  assert.equal(registered.has('mail.agent.conversation'), false);
  assert.equal(plugin.__test.getState().chatNativeReady, false);

  plugin.__test.actions.toggleChatPane(true);
  await tick();
  const state = plugin.__test.getState();
  assert.equal(state.chatOpen, true);
  assert.equal(state.chatStatus, 'unavailable');
  assert.equal(plugin.__test.getState().chatNativeReady, false);

  // The pane renders the graceful fallback with no services at all.
  const pane = plugin.__test.MailAssistantPane({ state, renderSlot: null });
  assert.ok(findTreeNode(pane, (node) => node.type === plugin.__test.MailAssistantFallback));
  const fallback = plugin.__test.MailAssistantFallback({ state });
  assert.ok(JSON.stringify(fallback).includes(plugin.__test.dictionaries.en['chat.fallbackTitle']));
  assert.ok(JSON.stringify(fallback).includes(plugin.__test.dictionaries.en['chat.fallbackBody']));
});

test('opening the assistant creates one standard session, stores it and reuses it while it is alive', async () => {
  const storage = createStorage();
  const fake = createFakeSessions({ aliveIds: [] });
  const { plugin } = loadPlugin({ services: { sessions: fake.sessions, uiWorkspace: createFakeUiWorkspace() }, storage });
  const { actions, ui } = plugin.__test;

  actions.toggleChatPane(true);
  await tick(20);
  let state = ui.getSnapshot();
  assert.equal(state.chatOpen, true);
  assert.equal(state.chatStatus, 'ready');
  assert.equal(state.chatSessionId, 'sess-1');
  assert.deepEqual(hostJson(fake.calls.create), [{ agentPreset: 'standard' }]);
  assert.equal(fake.calls.retain.length, 1);
  assert.equal(fake.calls.retain[0].id, 'sess-1');
  assert.deepEqual(hostJson(fake.calls.retain[0].opts), {
    source: 'dsh-flash-mail-inline',
    connection: true,
    facets: { conversation: true },
  });
  assert.equal(storage.getItem('dsh-flash-mail:assistant-session:v1'), 'sess-1');
  assert.equal(plugin.__test.getAssistantSessionRef().sessionId, 'sess-1');
  assert.equal(plugin.__test.readAssistantSessionId(), 'sess-1');

  // Opening again (after closing) reuses the live session instead of creating another.
  actions.toggleChatPane(false);
  actions.toggleChatPane(true);
  await tick(20);
  state = ui.getSnapshot();
  assert.equal(state.chatSessionId, 'sess-1');
  assert.equal(fake.calls.create.length, 1);
  assert.equal(fake.calls.retain.length, 1);
  assert.equal(state.chatOpen, true);

  // A stored session that is still listed is reused before any create call.
  const reuseFake = createFakeSessions({ aliveIds: ['sess-old'] });
  const reuseStorage = createStorage({ 'dsh-flash-mail:assistant-session:v1': 'sess-old' });
  const reuse = loadPlugin({ services: { sessions: reuseFake.sessions, uiWorkspace: createFakeUiWorkspace() }, storage: reuseStorage });
  reuse.plugin.__test.actions.toggleChatPane(true);
  await tick(20);
  assert.equal(reuse.plugin.__test.getState().chatSessionId, 'sess-old');
  assert.equal(reuseFake.calls.create.length, 0);
  assert.equal(reuseFake.calls.retain.length, 1);
  assert.equal(reuseFake.calls.retain[0].id, 'sess-old');

  // A stored session missing from the catalog is replaced by a new standard session.
  const deadFake = createFakeSessions({
    aliveIds: [],
    createImpl: (opts, count, ids) => {
      ids.push('sess-fresh');
      return 'sess-fresh';
    },
  });
  const deadStorage = createStorage({ 'dsh-flash-mail:assistant-session:v1': 'sess-dead' });
  const dead = loadPlugin({ services: { sessions: deadFake.sessions, uiWorkspace: createFakeUiWorkspace() }, storage: deadStorage });
  dead.plugin.__test.actions.toggleChatPane(true);
  await tick(20);
  assert.equal(dead.plugin.__test.getState().chatSessionId, 'sess-fresh');
  assert.equal(deadFake.calls.create.length, 1);
  assert.equal(deadStorage.getItem('dsh-flash-mail:assistant-session:v1'), 'sess-fresh');
});

test('session creation falls back to a preset-less create and reports persistent failures', async () => {
  const storage = createStorage();
  const fallbackFake = createFakeSessions({
    createImpl: (opts, count, ids) => {
      if (opts.agentPreset) throw new Error('agent-preset/not-found');
      ids.push('sess-default');
      return 'sess-default';
    },
  });
  const fallback = loadPlugin({ services: { sessions: fallbackFake.sessions, uiWorkspace: createFakeUiWorkspace() }, storage });
  const fallbackId = await fallback.plugin.__test.actions.ensureAssistantSession();
  assert.equal(fallbackId, 'sess-default');
  assert.equal(fallbackFake.calls.create.length, 2);
  assert.equal(fallbackFake.calls.create[0].agentPreset, 'standard');
  assert.deepEqual(hostJson(fallbackFake.calls.create[1]), {});
  assert.equal(fallback.plugin.__test.getState().chatSessionId, 'sess-default');

  let fail = true;
  const failingFake = createFakeSessions({
    createImpl: (opts, count, ids) => {
      if (fail) throw new Error('gateway unavailable');
      ids.push('sess-recovered');
      return 'sess-recovered';
    },
  });
  const failing = loadPlugin({ services: { sessions: failingFake.sessions, uiWorkspace: createFakeUiWorkspace() }, storage: createStorage() });
  const failedId = await failing.plugin.__test.actions.ensureAssistantSession();
  assert.equal(failedId, '');
  let state = failing.plugin.__test.getState();
  assert.equal(state.chatStatus, 'error');
  assert.equal(state.chatError, 'gateway unavailable');

  fail = false;
  failing.plugin.__test.actions.toggleChatPane(true);
  const retried = await failing.plugin.__test.actions.ensureAssistantSession({ forceNew: true });
  assert.equal(retried, 'sess-recovered');
  state = failing.plugin.__test.getState();
  assert.equal(state.chatStatus, 'ready');
  assert.equal(state.chatSessionId, 'sess-recovered');
  assert.equal(state.chatOpen, true);
});

test('the assistant session can be opened in the main DSH UI and the fallback prompt starts a main-UI session', async () => {
  const fake = createFakeSessions({ aliveIds: ['sess-main'] });
  const storage = createStorage({ 'dsh-flash-mail:assistant-session:v1': 'sess-main' });
  const uiWorkspace = createFakeUiWorkspace();
  const { plugin } = loadPlugin({ services: { sessions: fake.sessions, uiWorkspace }, storage });
  const { actions, ui } = plugin.__test;
  await actions.ensureAssistantSession();
  assert.equal(actions.openAssistantInMain(), true);
  assert.deepEqual(uiWorkspace.calls.openSession, ['sess-main']);

  ui.set((prev) => ({ ...prev, chatDraft: 'Summarize today’s unread mail' }));
  assert.equal(actions.openChatPromptInMain(), true);
  assert.equal(uiWorkspace.calls.startSession.length, 1);
  assert.equal(uiWorkspace.calls.startSession[0].workspaceId, undefined);
  assert.deepEqual(hostJson(uiWorkspace.calls.startSession[0].options), {
    whenDraftExists: 'append',
    agentPreset: 'standard',
    prompt: 'Summarize today’s unread mail',
  });
  assert.equal(ui.getSnapshot().chatDraft, '');

  ui.set((prev) => ({ ...prev, chatDraft: '   ' }));
  assert.equal(actions.openChatPromptInMain(), true);
  assert.deepEqual(hostJson(uiWorkspace.calls.startSession[1].options), {
    whenDraftExists: 'append',
    agentPreset: 'standard',
  });

  const noWorkspace = loadPlugin({ services: {}, storage: createStorage() });
  await noWorkspace.plugin.__test.actions.ensureAssistantSession();
  assert.equal(noWorkspace.plugin.__test.actions.openAssistantInMain(), false);
  assert.equal(noWorkspace.plugin.__test.actions.openChatPromptInMain(), false);
});

test('agent context posts the current selection, updates on folder/account/message changes and is best-effort', async () => {
  const calls = [];
  let failContext = false;
  const fetch = async (url, options = {}) => {
    const href = String(url);
    const method = options.method || 'GET';
    const body = options.body ? JSON.parse(options.body) : null;
    calls.push({ href, method, body });
    if (href.endsWith('/api/agent-context')) {
      if (failContext) return { ok: false, status: 500, json: async () => ({ ok: false, error: { code: 'INTERNAL', message: 'x' } }) };
      return { ok: true, status: 200, json: async () => ({ ok: true, active: Boolean(body.messageId) }) };
    }
    throw new Error(`unexpected request ${method} ${href}`);
  };
  const { plugin } = loadPlugin({ fetch, services: {}, storage: createStorage() });
  const T = plugin.__test;
  const { actions, ui } = T;
  ui.set((prev) => ({
    ...prev,
    chatSessionId: 'sess-ctx',
    chatStatus: 'ready',
    activeId: 'acc-1',
    account: { id: 'acc-1' },
    folder: 'inbox',
    selectedId: 'm-1',
    message: {
      id: 'm-1',
      subject: 'Quarterly report',
      from: { name: 'Alice', email: 'alice@example.com' },
      receivedAt: '2026-01-02T03:04:05.000Z',
    },
  }));
  assert.equal(await actions.postAgentContext(), true);
  let contextCalls = calls.filter((call) => call.href.endsWith('/api/agent-context'));
  assert.equal(contextCalls.length, 1);
  assert.equal(contextCalls[0].method, 'POST');
  assert.ok(contextCalls[0].href.startsWith('http://localhost/dsh-flash-mail/api/agent-context'));
  assert.deepEqual(contextCalls[0].body, {
    sessionId: 'sess-ctx',
    accountId: 'acc-1',
    folder: 'inbox',
    messageId: 'm-1',
    subject: 'Quarterly report',
    fromAddr: 'alice@example.com',
    date: '2026-01-02T03:04:05.000Z',
  });

  // Switching folder/account/message changes the posted context.
  ui.set((prev) => ({
    ...prev,
    activeId: 'acc-2',
    account: { id: 'acc-2' },
    folder: 'sentitems',
    selectedId: 'm-2',
    message: { id: 'm-2', subject: 'Invoice', from: { email: 'billing@example.com' }, receivedAt: '2026-02-03T00:00:00.000Z' },
  }));
  await actions.postAgentContext();
  contextCalls = calls.filter((call) => call.href.endsWith('/api/agent-context'));
  assert.deepEqual(contextCalls[1].body, {
    sessionId: 'sess-ctx',
    accountId: 'acc-2',
    folder: 'sentitems',
    messageId: 'm-2',
    subject: 'Invoice',
    fromAddr: 'billing@example.com',
    date: '2026-02-03T00:00:00.000Z',
  });

  // No selected message: messageId and message details are cleared.
  ui.set((prev) => ({ ...prev, selectedId: '', message: null }));
  await actions.postAgentContext();
  contextCalls = calls.filter((call) => call.href.endsWith('/api/agent-context'));
  assert.deepEqual(contextCalls[2].body, {
    sessionId: 'sess-ctx',
    accountId: 'acc-2',
    folder: 'sentitems',
    messageId: '',
    subject: '',
    fromAddr: '',
    date: '',
  });

  // Outside the mail view the reader is not showing a message, so the selection is cleared.
  ui.set((prev) => ({
    ...prev,
    view: 'drafts',
    selectedId: 'm-4',
    message: { id: 'm-4', subject: 'Hidden', from: { email: 'hidden@example.com' }, receivedAt: '2026-03-01T00:00:00.000Z' },
  }));
  await actions.postAgentContext();
  contextCalls = calls.filter((call) => call.href.endsWith('/api/agent-context'));
  assert.deepEqual(contextCalls[3].body, {
    sessionId: 'sess-ctx',
    accountId: 'acc-2',
    folder: 'sentitems',
    messageId: '',
    subject: '',
    fromAddr: '',
    date: '',
  });
  ui.set((prev) => ({ ...prev, view: 'mail', selectedId: '', message: null }));

  // A selection that is still loading is not posted (avoids clearing the previous context).
  ui.set((prev) => ({ ...prev, selectedId: 'm-3', message: null }));
  assert.equal(T.buildAgentContextPayload(ui.getSnapshot()), null);
  const beforeLoading = calls.length;
  assert.equal(await actions.postAgentContext(), false);
  assert.equal(calls.length, beforeLoading);

  // Without a session id nothing is posted.
  ui.set((prev) => ({ ...prev, chatSessionId: '', selectedId: '', message: null }));
  assert.equal(await actions.postAgentContext(), false);
  assert.equal(calls.length, beforeLoading);

  // Failures are swallowed.
  ui.set((prev) => ({ ...prev, chatSessionId: 'sess-ctx' }));
  failContext = true;
  assert.equal(await actions.postAgentContext(), false);
  failContext = false;
  assert.equal(T.buildAgentContextPayload().sessionId, 'sess-ctx');
});

test('agent context updates are debounced and the render key changes with the selection', async () => {
  const calls = [];
  const fetch = async (url, options = {}) => {
    const href = String(url);
    calls.push({ href, method: options.method || 'GET', body: options.body ? JSON.parse(options.body) : null });
    if (href.endsWith('/api/agent-context')) return { ok: true, status: 200, json: async () => ({ ok: true, active: true }) };
    throw new Error(`unexpected request ${href}`);
  };
  const { plugin } = loadPlugin({ fetch, services: {}, storage: createStorage() });
  const T = plugin.__test;
  const { actions, ui } = T;
  ui.set((prev) => ({
    ...prev,
    chatSessionId: 'sess-debounce',
    chatOpen: true,
    activeId: 'acc-1',
    folder: 'inbox',
    selectedId: '',
    message: null,
  }));
  const keyBefore = T.agentContextKey(ui.getSnapshot());
  actions.scheduleAgentContext();
  actions.scheduleAgentContext();
  assert.equal(calls.length, 0);
  await tick(T.AGENT_CONTEXT_DEBOUNCE_MS + 60);
  assert.equal(calls.filter((call) => call.href.endsWith('/api/agent-context')).length, 1);
  assert.equal(calls[0].body.sessionId, 'sess-debounce');
  assert.equal(calls[0].body.messageId, '');

  ui.set((prev) => ({ ...prev, folder: 'deleteditems' }));
  const keyFolder = T.agentContextKey(ui.getSnapshot());
  assert.notEqual(keyFolder, keyBefore);
  ui.set((prev) => ({ ...prev, selectedId: 'm-9', message: { id: 'm-9', subject: 'Hello', from: { email: 'a@example.com' }, receivedAt: '2026-01-01T00:00:00.000Z' } }));
  const keyMessage = T.agentContextKey(ui.getSnapshot());
  assert.notEqual(keyMessage, keyFolder);
});

test('the topbar AI toggle and the assistant pane render native, loading, error and fallback states', async () => {
  const fake = createFakeSessions({ aliveIds: [] });
  const uiWorkspace = createFakeUiWorkspace();
  const { plugin } = loadPlugin({ services: { sessions: fake.sessions, uiWorkspace }, storage: createStorage() });
  const T = plugin.__test;
  const { actions, ui } = T;
  const dict = T.dictionaries.en;

  const closedTopbar = T.Topbar({ state: ui.getSnapshot() });
  const closedButton = findTreeNode(closedTopbar, (node) => node.type === 'button' && node.props?.['aria-pressed'] !== undefined);
  assert.ok(closedButton);
  assert.equal(closedButton.props['aria-pressed'], 'false');
  assert.equal(closedButton.props.title, dict['chat.open']);
  assert.equal(closedButton.props['aria-label'], dict['chat.open']);
  assert.ok(JSON.stringify(closedButton).includes(dict['chat.label']));
  const openTopbar = T.Topbar({ state: { ...ui.getSnapshot(), chatOpen: true } });
  const openButton = findTreeNode(openTopbar, (node) => node.type === 'button' && node.props?.['aria-pressed'] !== undefined);
  assert.equal(openButton.props['aria-pressed'], 'true');
  assert.equal(openButton.props.title, dict['chat.close']);

  // Opening through the toggle creates the session and renders the native host slot when ready.
  actions.toggleChatPane(true);
  await tick(20);
  assert.equal(ui.getSnapshot().chatSessionId, 'sess-1');
  assert.equal(ui.getSnapshot().chatNativeReady, true);
  const slotCalls = [];
  const fakeRenderSlot = (key, owner, opts) => {
    slotCalls.push({ key, owner, opts });
    return { type: 'native-slot', props: { slotKey: key }, children: [opts && opts.fallback] };
  };
  const nativePane = T.MailAssistantPane({ state: ui.getSnapshot(), renderSlot: fakeRenderSlot });
  assert.equal(slotCalls.length, 1);
  assert.equal(slotCalls[0].key, 'mail.agent.host');
  assert.equal(slotCalls[0].owner.sessionRef, T.getAssistantSessionRef());
  assert.equal(slotCalls[0].owner.emptyHint, dict['chat.emptyHint']);
  assert.ok(slotCalls[0].opts && 'fallback' in slotCalls[0].opts);
  assert.ok(JSON.stringify(nativePane).includes('native-slot'));
  assert.ok(JSON.stringify(nativePane).includes(dict['chat.title']));
  assert.ok(JSON.stringify(nativePane).includes(dict['chat.subtitle']));
  const closeButton = findTreeNode(nativePane, (node) => node.type === 'button' && node.props?.title === dict['chat.close']);
  assert.ok(closeButton);

  // Open-in-main button calls the host workspace API with the same session.
  const openMainButton = findTreeNode(nativePane, (node) => node.type === 'button' && node.props?.title === dict['chat.openInMain']);
  assert.ok(openMainButton);
  openMainButton.props.onClick();
  assert.deepEqual(uiWorkspace.calls.openSession, ['sess-1']);

  // Fallback when native slots are unavailable: hint, textarea and continue button.
  ui.set((prev) => ({ ...prev, chatNativeReady: false }));
  const fallbackState = ui.getSnapshot();
  const fallbackTree = T.MailAssistantFallback({ state: fallbackState });
  assert.ok(JSON.stringify(fallbackTree).includes(dict['chat.fallbackTitle']));
  assert.ok(JSON.stringify(fallbackTree).includes(dict['chat.fallbackBody']));
  const textarea = findTreeNode(fallbackTree, (node) => node.type === 'textarea');
  assert.ok(textarea);
  assert.equal(textarea.props.value, '');
  assert.equal(textarea.props['aria-label'], dict['chat.fallbackPlaceholder']);
  textarea.props.onChange({ target: { value: 'Draft prompt' } });
  assert.equal(ui.getSnapshot().chatDraft, 'Draft prompt');
  const fallbackTree2 = T.MailAssistantFallback({ state: ui.getSnapshot() });
  const continueButton = findTreeNode(fallbackTree2, (node) => node.type === 'button' && JSON.stringify(node.children).includes(dict['chat.fallbackSend']));
  assert.ok(continueButton);
  continueButton.props.onClick();
  assert.equal(uiWorkspace.calls.startSession.length, 1);
  assert.equal(uiWorkspace.calls.startSession[0].options.prompt, 'Draft prompt');
  assert.equal(ui.getSnapshot().chatDraft, '');
  const fallbackPane = T.MailAssistantPane({ state: ui.getSnapshot(), renderSlot: fakeRenderSlot });
  assert.equal(findTreeNode(fallbackPane, (node) => node.type === 'native-slot'), null);
  assert.ok(findTreeNode(fallbackPane, (node) => node.type === T.MailAssistantFallback));

  // While the session is being created the pane shows the connecting state.
  const creatingState = { ...fallbackState, chatStatus: 'creating', chatSessionId: '', chatNativeReady: false };
  const creatingPane = T.MailAssistantPane({ state: creatingState, renderSlot: fakeRenderSlot });
  assert.ok(JSON.stringify(creatingPane).includes(dict['chat.connecting']));
  assert.equal(slotCalls.length, 1);

  // A failed session creation shows the error and a retry control.
  const errorState = { ...fallbackState, chatStatus: 'error', chatError: 'boom', chatSessionId: '', chatNativeReady: false };
  const errorPane = T.MailAssistantPane({ state: errorState, renderSlot: fakeRenderSlot });
  assert.ok(JSON.stringify(errorPane).includes(T.t('chat.createFailed', { message: 'boom' })));
  assert.ok(findTreeNode(errorPane, (node) => node.type === 'button' && JSON.stringify(node.children).includes(dict['list.retry'])));
});

test('the panel shell renders the assistant pane beside the mail app and native slot components bridge to conversation.content', async () => {
  const fake = createFakeSessions({ aliveIds: [] });
  const uiWorkspace = createFakeUiWorkspace();
  const { plugin, registered } = loadPlugin({ services: { sessions: fake.sessions, uiWorkspace }, storage: createStorage() });
  const T = plugin.__test;
  const { actions, ui } = T;
  actions.toggleChatPane(true);
  await tick(20);
  const panel = plugin.MailPanel({ renderSlot: () => null });
  assert.equal(panel.props.className, 'dsh-flash-mail-root chat-open');
  const shell = panel.children.find((child) => child && child.props?.className?.includes('mail-shell'));
  assert.ok(shell);
  assert.match(shell.props.className, /chat-open/);
  assert.ok(shell.children.some((child) => child && child.type === T.MailApp));
  assert.ok(shell.children.some((child) => child && child.type === T.MailAssistantPane));

  // Host slot component: SessionProvider binds the SessionReference and renders the session child slot.
  const sessionRef = T.getAssistantSessionRef();
  const providerCalls = [];
  const slotCalls = [];
  function SessionProvider(props) {
    providerCalls.push(props);
    return { type: 'session-provider', props, children: props.children };
  }
  const renderSlot = (key, owner, opts) => {
    slotCalls.push({ key, owner, opts });
    return { type: 'slot-outlet', props: { slotKey: key, owner }, children: [] };
  };
  const hostTree = T.MailNativeAgentHost({
    SessionProvider,
    renderSlot,
    sessionRef,
    emptyHint: 'Ask the mail assistant',
  });
  assert.equal(hostTree.type, 'div');
  assert.equal(hostTree.props.className, 'assistant-native');
  const providerNode = findTreeNode(hostTree, (node) => node.type === SessionProvider);
  assert.ok(providerNode);
  assert.equal(providerNode.props.session, sessionRef);
  assert.equal(slotCalls.length, 1);
  assert.equal(slotCalls[0].key, 'mail.agent.conversation');
  assert.deepEqual(hostJson(slotCalls[0].owner), { emptyHint: 'Ask the mail assistant' });
  const brokenHost = T.MailNativeAgentHost({ renderSlot, sessionRef });
  assert.ok(JSON.stringify(brokenHost).includes(T.dictionaries.en['chat.unavailable']));

  // Session-scoped conversation panel: renders the embedded conversation.content Factory.
  const factoryCalls = [];
  const renderFactorySlot = (name, input, options) => {
    factoryCalls.push({ name, input, options });
    return { type: 'factory-outlet', props: { name }, children: [] };
  };
  const conversationPanel = T.MailNativeConversationPanel({
    sessionId: 'sess-1',
    useSession: (selector) => selector({ blank: true, openState: 'open', running: false }),
    useConversation: (selector) => selector(null),
    useSessions: (selector) => selector({ byId: { 'sess-1': { blank: true } } }),
    renderFactorySlot,
    emptyHint: 'Ask about this mail',
    openWorkspace: () => Promise.resolve(),
  });
  assert.equal(factoryCalls.length, 1);
  assert.equal(factoryCalls[0].name, 'conversation.content');
  assert.equal(factoryCalls[0].input.variant, 'embedded');
  assert.equal(factoryCalls[0].input.phase, 'active');
  assert.equal(factoryCalls[0].input.hero, false);
  assert.equal(typeof factoryCalls[0].input.onWorkspaceSelected, 'function');
  assert.equal(factoryCalls[0].options.slots.views, T.MailNativeChatView);
  const contextProvider = findTreeNode(conversationPanel, (node) => node.type === 'ContextProvider');
  assert.ok(contextProvider);
  assert.deepEqual(hostJson(contextProvider.props.value), { isBlank: true, emptyHint: 'Ask about this mail' });

  // The local views component renders the session body through the Factory child kit.
  const viewSlotCalls = [];
  const viewTree = T.MailNativeChatView({
    renderSlot: (key, owner) => {
      viewSlotCalls.push({ key, owner });
      return { type: 'view-outlet', props: { slotKey: key }, children: [] };
    },
  });
  assert.equal(viewTree.type, 'Fragment');
  assert.equal(viewSlotCalls.length, 1);
  assert.equal(viewSlotCalls[0].key, 'conversation.session');

  // A loading blank session settles instead of flashing the active shell.
  const settlingCalls = [];
  T.MailNativeConversationPanel({
    sessionId: 'sess-1',
    useSession: (selector) => selector({ blank: true, openState: 'loading', running: false }),
    useConversation: (selector) => selector(null),
    useSessions: (selector) => selector({ byId: {} }),
    renderFactorySlot: (name, input, options) => {
      settlingCalls.push({ name, input, options });
      return null;
    },
    emptyHint: '',
  });
  assert.equal(settlingCalls[0].input.phase, 'settling');
  assert.ok(registered.has('mail.agent.host'));
});

test('chat copy is present in both embedded dictionaries, package.json declares the native client packages and security invariants hold', () => {
  const en = loadPlugin({ language: 'en', services: {} }).plugin.__test;
  const zh = loadPlugin({ language: 'zh', services: {} }).plugin.__test;
  const enDict = en.dictionaries.en;
  const zhDict = zh.dictionaries.zh;
  const chatKeys = Object.keys(enDict).filter((key) => key.startsWith('chat.')).sort();
  assert.ok(chatKeys.length >= 15);
  assert.deepEqual(chatKeys, Object.keys(zhDict).filter((key) => key.startsWith('chat.')).sort());
  for (const key of chatKeys) assert.ok(zhDict[key], `missing Chinese chat copy for ${key}`);
  assert.equal(en.t('chat.openInMain'), 'Open in main UI');
  assert.equal(zh.t('chat.openInMain'), '在完整对话中打开');
  assert.equal(en.t('chat.createFailed', { message: 'x' }), 'Could not start the assistant session: x');
  assert.equal(zh.t('chat.createFailed', { message: 'x' }), '无法创建助手会话：x');
  assert.equal(en.t('chat.fallbackSend'), 'Continue in main DSH');
  assert.equal(zh.t('chat.fallbackSend'), '在主界面继续');

  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const inject = pkg.dsh.client.inject;
  for (const name of [
    '@deepseek-ai/dsh-client-ui-sidebar',
    '@deepseek-ai/dsh-client-locale',
    '@deepseek-ai/dsh-client-ui-layout',
    '@deepseek-ai/dsh-client-ui-workspace',
    '@deepseek-ai/dsh-client-ui-theme',
    '@deepseek-ai/dsh-client-file-upload',
    '@deepseek-ai/dsh-client-ui-conversation',
    '@deepseek-ai/dsh-client-ui-session',
    '@deepseek-ai/dsh-api-session-controller',
    '@deepseek-ai/dsh-api-workspace-controller',
    '@deepseek-ai/dsh-api-workspace-files',
    '@deepseek-ai/dsh-api-remotes',
    '@deepseek-ai/dsh-client-ui-slots',
  ]) {
    assert.ok(inject.includes(name), `package.json client.inject is missing ${name}`);
  }
  assert.equal(pkg.dsh.client.platform, 'web');

  const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8');
  for (const needle of [
    "'mail.agent.host'",
    "'mail.agent.conversation'",
    "ctx.inject(['sessions', 'uiSession', 'uiConversation']",
    'conversation.content',
    "api('agent-context'",
    'ASSISTANT_SESSION_STORAGE_KEY',
    'source: ASSISTANT_VIEW_SOURCE',
    'facets: { conversation: true }',
    'session: sessionRef',
    'startSession(undefined',
    'uiWorkspace.openSession',
    'chatNativeReady',
    'const chatContextKey = agentContextKey(state);',
    'scheduleAgentContext();',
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
});

test('mail assistant sessions are created in a workspace named after the active mailbox', async () => {
  const fetchCalls = [];
  const fetch = async (url) => {
    fetchCalls.push(String(url));
    return {
      ok: true,
      status: 200,
      json: async () => ({ ok: true, workspace: { path: 'C:\Mail Workspaces\littlebed@163.com', title: 'littlebed@163.com', folder: 'littlebed@163.com', accountId: 'acc-ws' }, email: 'littlebed@163.com' }),
    };
  };
  const wsCalls = { create: [], rename: [], items: [] };
  const workspaces = {
    list: { getSnapshot: () => ({ phase: 'ready', items: wsCalls.items }) },
    async create({ path }) {
      wsCalls.create.push(path);
      const ws = { workspaceId: 'ws-mail', path, title: 'workspaces', sessionIds: [] };
      wsCalls.items.push(ws);
      return { ...ws, sessionIds: [] };
    },
    async rename(id, title) {
      wsCalls.rename.push([id, title]);
      const ws = wsCalls.items.find((item) => item.workspaceId === id);
      if (ws) ws.title = title;
      return { ...(ws || {}), title };
    },
  };
  const fake = createFakeSessions({ createImpl: async (opts, count, ids) => {
    const id = `sess-${count}`;
    ids.push(id);
    const ws = wsCalls.items.find((item) => item.workspaceId === opts.workspaceId);
    if (ws) ws.sessionIds.push(id);
    return id;
  } });
  const uiWorkspace = createFakeUiWorkspace();
  const storage = createStorage();
  const { plugin } = loadPlugin({ services: { sessions: fake.sessions, uiWorkspace, workspaces }, storage, fetch });
  const T = plugin.__test;
  T.ui.set((prev) => ({ ...prev, account: { id: 'acc-ws', configured: true, email: 'littlebed@163.com', provider: '163', providerLabel: '163 邮箱' }, accounts: [{ id: 'acc-ws', configured: true, email: 'littlebed@163.com' }], activeId: 'acc-ws' }));
  const created = await T.actions.ensureAssistantSession();
  assert.equal(created, 'sess-1');
  assert.equal(fetchCalls.length, 1);
  assert.match(fetchCalls[0], /workspace\?account=acc-ws/);
  assert.deepEqual(wsCalls.create, ['C:\Mail Workspaces\littlebed@163.com']);
  assert.deepEqual(wsCalls.rename, [['ws-mail', 'littlebed@163.com']]);
  assert.equal(fake.calls.create.length, 1);
  assert.equal(fake.calls.create[0].workspaceId, 'ws-mail');
  assert.equal(fake.calls.create[0].agentPreset, 'standard');
  assert.deepEqual(wsCalls.items[0].sessionIds, ['sess-1']);
  assert.equal(T.getState().chatSessionId, 'sess-1');
  assert.equal(T.actions.openAssistantInMain(), true);
  assert.deepEqual(uiWorkspace.calls.openSession, ['sess-1']);

  // Reuse the workspace-bound session without re-registering or duplicating it.
  T.ui.set((prev) => ({ ...prev, chatSessionId: '' }));
  const reused = await T.actions.ensureAssistantSession();
  assert.equal(reused, 'sess-1');
  assert.equal(wsCalls.create.length, 1);
  assert.equal(fake.calls.create.length, 1);

  // Fallback/guide starts explicitly pass the mailbox workspace.
  T.ui.set((prev) => ({ ...prev, chatDraft: 'Draft prompt' }));
  assert.equal(T.actions.openChatPromptInMain(), true);
  await tick(0);
  assert.equal(uiWorkspace.calls.startSession.at(-1).workspaceId, 'ws-mail');
  assert.equal(uiWorkspace.calls.startSession.at(-1).options.prompt, 'Draft prompt');
  T.ui.set((prev) => ({ ...prev, chatNativeReady: true }));
  assert.equal(T.actions.applyChatGuide('chat.guideSummary'), true);
  await tick(0);
  assert.equal(uiWorkspace.calls.startSession.at(-1).workspaceId, 'ws-mail');
  assert.equal(uiWorkspace.calls.startSession.at(-1).options.prompt, T.t('chat.guideSummary'));
});

test('an old ungrouped mail assistant session is not reused once a mailbox workspace exists', async () => {
  const fetch = async () => ({ ok: true, status: 200, json: async () => ({ ok: true, workspace: { path: 'C:\Mail Workspaces\littlebed@163.com', title: 'littlebed@163.com' } }) });
  const wsCalls = { create: [], rename: [], items: [] };
  const workspaces = {
    list: { getSnapshot: () => ({ phase: 'ready', items: wsCalls.items }) },
    async create({ path }) { wsCalls.create.push(path); const ws = { workspaceId: 'ws-mail', path, title: 'littlebed@163.com', sessionIds: [] }; wsCalls.items.push(ws); return ws; },
    async rename() {},
  };
  const fake = createFakeSessions({ aliveIds: ['sess-old'], createImpl: async (opts, count, ids) => { const id = `sess-${count}`; ids.push(id); wsCalls.items[0]?.sessionIds.push(id); return id; } });
  const storage = createStorage({ 'dsh-flash-mail:assistant-session:v1': 'sess-old' });
  const { plugin } = loadPlugin({ services: { sessions: fake.sessions, workspaces }, storage, fetch });
  const T = plugin.__test;
  T.ui.set((prev) => ({ ...prev, account: { id: 'acc-ws', configured: true, email: 'littlebed@163.com', provider: '163' }, accounts: [{ id: 'acc-ws', configured: true, email: 'littlebed@163.com' }], activeId: 'acc-ws' }));
  const created = await T.actions.ensureAssistantSession();
  assert.notEqual(created, 'sess-old');
  assert.equal(fake.calls.create.length, 1);
  assert.equal(fake.calls.create[0].workspaceId, 'ws-mail');
  assert.equal(storage.getItem('dsh-flash-mail:assistant-session:v1'), created);
});
