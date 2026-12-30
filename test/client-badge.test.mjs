// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin
// Modified 2026-12-22: fake-timer coverage for the configurable, quiet unread-badge poller.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

function interpolate(template, params) {
  if (!params) return template;
  return String(template).replace(/\{(\w+)\}/g, (match, name) => (name in params ? String(params[name]) : match));
}

function createClock(start = 1_700_000_000_000) {
  let now = start;
  let nextId = 1;
  const timers = new Map();
  const setTimer = (fn, ms, args, repeat) => {
    const id = nextId++;
    const delay = Math.max(0, Number(ms) || 0);
    timers.set(id, { fn, args: args || [], at: now + delay, delay, repeat });
    return id;
  };
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  return {
    now: () => now,
    setTimeout: (fn, ms, ...args) => setTimer(fn, ms, args, false),
    clearTimeout: (id) => {
      timers.delete(id);
    },
    setInterval: (fn, ms, ...args) => setTimer(fn, ms, args, true),
    clearInterval: (id) => {
      timers.delete(id);
    },
    pending: () => [...timers.values()].map((timer) => ({ at: timer.at, delay: timer.delay })),
    flush,
    async advance(ms) {
      const target = now + Math.max(0, Number(ms) || 0);
      let guard = 0;
      while (guard < 10000) {
        guard += 1;
        let nextIdFound = null;
        let next = null;
        for (const [id, timer] of timers) {
          if (timer.at <= target && (!next || timer.at < next.at || (timer.at === next.at && id < nextIdFound))) {
            next = timer;
            nextIdFound = id;
          }
        }
        if (!next) break;
        now = next.at;
        if (next.repeat) next.at = now + next.delay;
        else timers.delete(nextIdFound);
        next.fn(...next.args);
        await flush();
      }
      now = target;
      await flush();
    },
  };
}

function createSandboxDate(clock) {
  const RealDate = Date;
  function SandboxDate(...args) {
    return args.length ? new RealDate(...args) : new RealDate(clock.now());
  }
  SandboxDate.now = () => clock.now();
  SandboxDate.parse = RealDate.parse;
  SandboxDate.UTC = RealDate.UTC;
  SandboxDate.prototype = RealDate.prototype;
  return SandboxDate;
}

function createFakeDocument() {
  const listeners = new Map();
  const doc = {
    hidden: false,
    visibilityState: 'visible',
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    listenerCount(type) {
      return listeners.get(type)?.size || 0;
    },
    setHidden(hidden) {
      doc.hidden = Boolean(hidden);
      doc.visibilityState = doc.hidden ? 'hidden' : 'visible';
      for (const fn of [...(listeners.get('visibilitychange') || [])]) fn({ type: 'visibilitychange' });
    },
  };
  return doc;
}

function createFakeWindow() {
  const listeners = new Map();
  return {
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    listenerCount(type) {
      return listeners.get(type)?.size || 0;
    },
  };
}

function loadPlugin(activeLanguage = 'en', options = {}) {
  let loaded;
  const active = activeLanguage;
  const clock = options.clock || createClock();
  const documentRef = options.document || createFakeDocument();
  const windowRef = options.window || createFakeWindow();
  windowRef.__ModuleLoader__ = { load(module) { loaded = module; } };
  const cleanups = [];
  const sandbox = {
    URL,
    URLSearchParams,
    console,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    setInterval: clock.setInterval,
    clearInterval: clock.clearInterval,
    Date: options.Date || createSandboxDate(clock),
    fetch: options.fetch,
    document: documentRef,
    window: windowRef,
    location: { origin: 'http://localhost', search: '' },
  };
  vm.runInNewContext(readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8'), sandbox);
  assert.ok(loaded);

  const fakeReact = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: (value) => [typeof value === 'function' ? value() : value, () => {}],
    useEffect: (fn) => {
      if (options.runEffects === false) return;
      const cleanup = fn();
      if (typeof cleanup === 'function') cleanups.push(cleanup);
    },
    useRef: (value) => ({ current: value }),
    createContext: (defaultValue) => ({ defaultValue, Provider: 'ContextProvider' }),
    useContext: (context) => (context ? context.defaultValue : undefined),
    Fragment: 'Fragment',
  };
  const plugin = loaded.factory(() => fakeReact);

  const dictionaries = {};
  const ctx = {
    effect(callback) {
      return callback();
    },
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
  return {
    plugin,
    dictionaries,
    clock,
    document: documentRef,
    window: windowRef,
    calls: options.calls || [],
    async flush() {
      await clock.flush();
    },
    unmount() {
      while (cleanups.length) {
        const cleanup = cleanups.pop();
        try {
          cleanup();
        } catch {
          // ignore cleanup errors in the fake runtime
        }
      }
    },
  };
}

function createFetchMock(state) {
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
    calls.push({ href, pathname: parsed.pathname, search: parsed.search, method, body });
    if (parsed.pathname.endsWith('/api/settings')) {
      if (method === 'POST') {
        if (state.failSettingsPost) {
          return { ok: false, status: 500, json: async () => ({ ok: false, error: { code: 'INTERNAL', message: 'settings failed' } }) };
        }
        if (body && 'unreadPollMinutes' in body) state.settings.unreadPollMinutes = body.unreadPollMinutes;
        if (body && 'autoCollectContacts' in body) state.settings.autoCollectContacts = body.autoCollectContacts;
        return { ok: true, status: 200, json: async () => ({ ok: true, ...state.settings }) };
      }
      if (state.failSettings) throw new Error('settings offline');
      return { ok: true, status: 200, json: async () => ({ ok: true, ...state.settings }) };
    }
    if (parsed.pathname.endsWith('/api/unread')) {
      if (state.failUnread === 'http') {
        return { ok: false, status: 500, json: async () => ({ ok: false }) };
      }
      if (state.failUnread) throw new Error('unread offline');
      const payload = typeof state.unread === 'function' ? state.unread() : state.unread;
      return { ok: true, status: 200, json: async () => ({ ok: true, ...payload }) };
    }
    if (parsed.pathname.endsWith('/api/status')) {
      return { ok: true, status: 200, json: async () => ({ ok: true, account: { configured: true }, unreadCount: 0, totalCount: 0 }) };
    }
    if (parsed.pathname.endsWith('/api/messages')) {
      return { ok: true, status: 200, json: async () => ({ ok: true, items: [], total: 0 }) };
    }
    throw new Error(`unexpected request ${method} ${href}`);
  };
  return { fetch, calls };
}

function badgeOf(tree) {
  return tree.children.find((child) => child && child.props?.style?.position === 'absolute');
}

function unreadCalls(calls) {
  return calls.filter((call) => call.pathname.endsWith('/api/unread'));
}

function nextDelay(clock) {
  const pending = clock.pending();
  assert.equal(pending.length, 1, 'exactly one badge timer should be armed');
  return pending[0].at - clock.now();
}

test('the sidebar icon renders an unread badge capped at 99+ in both languages', () => {
  const zhHarness = loadPlugin('zh', { runEffects: false });
  const zhIcon = zhHarness.plugin.MailIcon;
  const zhStore = zhHarness.plugin.__test.badgeStore;
  assert.equal(zhHarness.dictionaries['dsh-flash-mail'].zh['badge.unread'], '未读 {count} 封');

  zhStore.set(3);
  let tree = zhIcon({ size: 16 });
  assert.equal(tree.type, 'span');
  let badge = badgeOf(tree);
  assert.ok(badge);
  assert.equal(badge.children[0], '3');
  assert.equal(badge.props.title, '未读 3 封');
  assert.equal(badge.props['aria-label'], '未读 3 封');

  zhStore.set(120);
  tree = zhIcon({ size: 16 });
  badge = badgeOf(tree);
  assert.equal(badge.children[0], '99+');
  assert.equal(badge.props.title, '未读 120 封');

  zhStore.set(0);
  tree = zhIcon({ size: 16 });
  assert.equal(badgeOf(tree), undefined);

  const enHarness = loadPlugin('en', { runEffects: false });
  enHarness.plugin.__test.badgeStore.set(2);
  const enBadge = badgeOf(enHarness.plugin.MailIcon({ size: 16 }));
  assert.equal(enBadge.children[0], '2');
  assert.equal(enBadge.props.title, '2 unread');
});

test('the badge store tracks the latest count and notifies only on changes', () => {
  const { plugin } = loadPlugin('en', { runEffects: false });
  const store = plugin.__test.createBadgeStore();
  let calls = 0;
  const unsubscribe = store.subscribe(() => {
    calls += 1;
  });
  assert.equal(store.getSnapshot(), 0);
  assert.equal(store.getLatest(), 0);

  store.set(3);
  assert.equal(store.getSnapshot(), 3);
  assert.equal(store.getLatest(), 3);
  assert.equal(calls, 1);

  store.set(3);
  assert.equal(calls, 1);

  store.set(120);
  assert.equal(store.getSnapshot(), 120);
  assert.equal(store.getLatest(), 120);
  assert.equal(calls, 2);

  store.set(0);
  assert.equal(store.getSnapshot(), 0);
  assert.equal(store.getLatest(), 0);
  assert.equal(calls, 3);

  store.set(-4);
  assert.equal(store.getSnapshot(), 0);
  assert.equal(calls, 3);

  unsubscribe();
  store.set(9);
  assert.equal(store.getSnapshot(), 9);
  assert.equal(calls, 3);
});

test('badge polling waits for settings, defaults to 5 minutes and only updates the badge store', async () => {
  const clock = createClock();
  const state = { settings: { autoCollectContacts: true, unreadPollMinutes: 5 }, unread: { connected: true, unreadCount: 7 } };
  const { fetch, calls } = createFetchMock(state);
  const harness = loadPlugin('en', { clock, fetch, runEffects: true });
  const { plugin } = harness;
  const T = plugin.__test;

  // Unrelated panel state must survive a badge poll untouched.
  T.ui.set((prev) => ({
    ...prev,
    view: 'mail',
    items: [{ id: 'm1', subject: 'Keep me' }],
    total: 1,
    status: { account: { configured: true, email: 'me@example.com' }, unreadCount: 1, totalCount: 1 },
  }));
  const itemsBefore = T.ui.getSnapshot().items;
  const statusBefore = T.ui.getSnapshot().status;

  const clockStart = clock.now();
  plugin.MailIcon({ size: 16 });
  await harness.flush();

  assert.deepEqual(calls.map((call) => call.pathname), ['/dsh-flash-mail/api/settings', '/dsh-flash-mail/api/unread']);
  assert.equal(calls[0].method, 'GET');
  assert.equal(calls[1].method, 'GET');
  assert.equal(calls[1].search, '');
  assert.equal(T.unreadPollStore.getSnapshot(), 5);
  assert.equal(T.badgeStore.getSnapshot(), 7);
  assert.equal(T.ui.getSnapshot().items, itemsBefore);
  assert.equal(T.ui.getSnapshot().status, statusBefore);
  assert.equal(T.ui.getSnapshot().view, 'mail');
  assert.equal(nextDelay(clock), 5 * 60 * 1000);
  assert.equal(clock.pending()[0].at, clockStart + 5 * 60 * 1000);

  // No polling or status/list reconciliation happens before the configured interval.
  state.unread = { connected: true, unreadCount: 11 };
  await clock.advance(5 * 60 * 1000 - 1);
  assert.equal(unreadCalls(calls).length, 1);
  assert.equal(T.badgeStore.getSnapshot(), 7);
  await clock.advance(1);
  assert.equal(unreadCalls(calls).length, 2);
  assert.equal(T.badgeStore.getSnapshot(), 11);
  assert.equal(nextDelay(clock), 5 * 60 * 1000);
  assert.equal(calls.some((call) => call.pathname.endsWith('/api/status')), false);
  assert.equal(calls.some((call) => call.pathname.endsWith('/api/messages')), false);
  assert.equal(calls.some((call) => call.search.includes('refresh')), false);
  harness.unmount();
});

test('the badge poller loads a custom interval and reschedules immediately when settings change', async () => {
  const clock = createClock();
  const state = { settings: { autoCollectContacts: true, unreadPollMinutes: 12 }, unread: { connected: true, unreadCount: 4 } };
  const { fetch, calls } = createFetchMock(state);
  const harness = loadPlugin('en', { clock, fetch, runEffects: true });
  const { plugin } = harness;
  const T = plugin.__test;
  plugin.MailIcon({ size: 16 });
  await harness.flush();
  assert.equal(T.unreadPollStore.getSnapshot(), 12);
  assert.equal(unreadCalls(calls).length, 1);
  assert.equal(nextDelay(clock), 12 * 60 * 1000);

  await clock.advance(60 * 1000);
  // Saving a new interval in settings updates the shared store and reschedules the timer.
  T.actions.setUnreadPollInput('2');
  assert.equal(T.ui.getSnapshot().settings.unreadPollInput, '2');
  const saved = await T.actions.saveUnreadPollSettings();
  assert.equal(saved, true);
  await harness.flush();
  const post = calls.filter((call) => call.pathname.endsWith('/api/settings') && call.method === 'POST').at(-1);
  assert.ok(post);
  assert.deepEqual(post.body, { unreadPollMinutes: 2 });
  assert.equal(T.ui.getSnapshot().settings.unreadPollMinutes, 2);
  assert.equal(T.unreadPollStore.getSnapshot(), 2);
  assert.equal(nextDelay(clock), 2 * 60 * 1000);
  assert.equal(unreadCalls(calls).length, 1, 'rescheduling alone does not force an extra fetch');

  await clock.advance(2 * 60 * 1000 - 1);
  assert.equal(unreadCalls(calls).length, 1);
  await clock.advance(1);
  assert.equal(unreadCalls(calls).length, 2);
  assert.equal(nextDelay(clock), 2 * 60 * 1000);

  // Saving 0 clears the timer immediately; no automatic fetch happens afterwards.
  T.actions.setUnreadPollInput('0');
  assert.equal(await T.actions.saveUnreadPollSettings(), true);
  await harness.flush();
  assert.equal(T.unreadPollStore.getSnapshot(), 0);
  assert.equal(clock.pending().length, 0);
  const unreadBefore = unreadCalls(calls).length;
  await clock.advance(24 * 60 * 60 * 1000);
  assert.equal(unreadCalls(calls).length, unreadBefore);
  harness.unmount();
});

test('badge polling pauses while hidden and catches up on visibility without focus requests', async () => {
  const clock = createClock();
  const state = { settings: { autoCollectContacts: true, unreadPollMinutes: 5 }, unread: { connected: true, unreadCount: 3 } };
  const { fetch, calls } = createFetchMock(state);
  const harness = loadPlugin('en', { clock, fetch, runEffects: true });
  const { plugin, document, window } = harness;
  const T = plugin.__test;
  plugin.MailIcon({ size: 16 });
  await harness.flush();
  assert.equal(unreadCalls(calls).length, 1);
  assert.equal(document.listenerCount('visibilitychange'), 1);
  assert.equal(window.listenerCount('focus'), 0);

  document.setHidden(true);
  assert.equal(clock.pending().length, 0);
  await clock.advance(6 * 60 * 1000);
  assert.equal(unreadCalls(calls).length, 1, 'no badge fetch while the document is hidden');

  // Visible again after the due time: poll once and schedule the next interval from now.
  state.unread = { connected: true, unreadCount: 6 };
  document.setHidden(false);
  await harness.flush();
  assert.equal(unreadCalls(calls).length, 2);
  assert.equal(T.badgeStore.getSnapshot(), 6);
  assert.equal(nextDelay(clock), 5 * 60 * 1000);
  assert.ok(calls.every((call) => !call.search.includes('refresh')));

  // Visible again before the due time: only the remaining delay is scheduled.
  document.setHidden(true);
  await clock.advance(2 * 60 * 1000);
  document.setHidden(false);
  await harness.flush();
  assert.equal(nextDelay(clock), 3 * 60 * 1000);
  await clock.advance(3 * 60 * 1000 - 1);
  assert.equal(unreadCalls(calls).length, 2);
  await clock.advance(1);
  assert.equal(unreadCalls(calls).length, 3);
  assert.equal(window.listenerCount('focus'), 0);
  harness.unmount();
  assert.equal(document.listenerCount('visibilitychange'), 0);
  assert.equal(clock.pending().length, 0);
});

test('mounting while hidden defers the initial poll until the document becomes visible', async () => {
  const clock = createClock();
  const document = createFakeDocument();
  document.hidden = true;
  document.visibilityState = 'hidden';
  const state = { settings: { autoCollectContacts: true, unreadPollMinutes: 5 }, unread: { connected: true, unreadCount: 4 } };
  const { fetch, calls } = createFetchMock(state);
  const harness = loadPlugin('en', { clock, fetch, document, runEffects: true });
  const { plugin } = harness;
  plugin.MailIcon({ size: 16 });
  await harness.flush();
  assert.equal(unreadCalls(calls).length, 0);
  assert.equal(clock.pending().length, 0);
  assert.equal(plugin.__test.badgeStore.getSnapshot(), 0);
  assert.equal(calls.some((call) => call.pathname.endsWith('/api/settings')), true);

  document.setHidden(false);
  await harness.flush();
  assert.equal(unreadCalls(calls).length, 1);
  assert.equal(plugin.__test.badgeStore.getSnapshot(), 4);
  assert.equal(nextDelay(clock), 5 * 60 * 1000);
  harness.unmount();
});

test('badge polling backs off exponentially on failures and resets after a success', async () => {
  const clock = createClock();
  const state = { settings: { autoCollectContacts: true, unreadPollMinutes: 5 }, unread: { connected: true, unreadCount: 3 } };
  const { fetch, calls } = createFetchMock(state);
  const harness = loadPlugin('en', { clock, fetch, runEffects: true });
  const { plugin } = harness;
  const T = plugin.__test;
  plugin.MailIcon({ size: 16 });
  await harness.flush();
  assert.equal(unreadCalls(calls).length, 1);
  assert.equal(nextDelay(clock), 5 * 60 * 1000);

  state.failUnread = true;
  await clock.advance(5 * 60 * 1000);
  assert.equal(unreadCalls(calls).length, 2);
  assert.equal(nextDelay(clock), 10 * 60 * 1000);

  state.failUnread = 'http';
  await clock.advance(10 * 60 * 1000);
  assert.equal(unreadCalls(calls).length, 3);
  assert.equal(nextDelay(clock), 20 * 60 * 1000);

  state.failUnread = true;
  await clock.advance(20 * 60 * 1000);
  assert.equal(unreadCalls(calls).length, 4);
  assert.equal(nextDelay(clock), 30 * 60 * 1000, 'backoff is capped at 30 minutes');

  await clock.advance(30 * 60 * 1000);
  assert.equal(unreadCalls(calls).length, 5);
  assert.equal(nextDelay(clock), 30 * 60 * 1000);
  assert.equal(T.badgeStore.getSnapshot(), 3, 'a failed poll keeps the last known badge');

  // A normal connected:false response is not a failure: it resets failures and sets 0.
  state.failUnread = false;
  state.unread = { connected: false, unreadCount: 99 };
  await clock.advance(30 * 60 * 1000);
  assert.equal(unreadCalls(calls).length, 6);
  assert.equal(T.badgeStore.getSnapshot(), 0);
  assert.equal(nextDelay(clock), 5 * 60 * 1000);

  // A successful poll after failures returns to the configured interval immediately.
  state.unread = { connected: true, unreadCount: 12 };
  await clock.advance(5 * 60 * 1000);
  assert.equal(T.badgeStore.getSnapshot(), 12);
  assert.equal(nextDelay(clock), 5 * 60 * 1000);
  harness.unmount();
});

test('an interval of 0 disables automatic polling, and a settings failure keeps the 5-minute default', async () => {
  // 0: load settings, never request unread, never arm a timer.
  {
    const clock = createClock();
    const state = { settings: { autoCollectContacts: true, unreadPollMinutes: 0 }, unread: { connected: true, unreadCount: 9 } };
    const { fetch, calls } = createFetchMock(state);
    const harness = loadPlugin('en', { clock, fetch, runEffects: true });
    const { plugin } = harness;
    const T = plugin.__test;
    plugin.MailIcon({ size: 16 });
    await harness.flush();
    assert.equal(calls.length, 1);
    assert.ok(calls[0].pathname.endsWith('/api/settings'));
    assert.equal(unreadCalls(calls).length, 0, '0 disables the initial automatic fetch');
    assert.equal(clock.pending().length, 0);
    assert.equal(T.badgeStore.getSnapshot(), 0);
    await clock.advance(24 * 60 * 60 * 1000);
    assert.equal(unreadCalls(calls).length, 0);
    harness.unmount();
  }

  // Settings failure: fall back to 5 minutes and keep polling.
  {
    const clock = createClock();
    const state = {
      failSettings: true,
      settings: { autoCollectContacts: true, unreadPollMinutes: 5 },
      unread: { connected: true, unreadCount: 2 },
    };
    const { fetch, calls } = createFetchMock(state);
    const harness = loadPlugin('en', { clock, fetch, runEffects: true });
    const { plugin } = harness;
    plugin.MailIcon({ size: 16 });
    await harness.flush();
    assert.equal(calls.filter((call) => call.pathname.endsWith('/api/settings')).length, 1);
    assert.equal(unreadCalls(calls).length, 1);
    assert.equal(plugin.__test.unreadPollStore.getSnapshot(), 5);
    assert.equal(plugin.__test.badgeStore.getSnapshot(), 2);
    assert.equal(nextDelay(clock), 5 * 60 * 1000);
    harness.unmount();
  }
});

test('unmount clears the badge timer and visibility listener', async () => {
  const clock = createClock();
  const state = { settings: { autoCollectContacts: true, unreadPollMinutes: 5 }, unread: { connected: true, unreadCount: 1 } };
  const { fetch, calls } = createFetchMock(state);
  const harness = loadPlugin('en', { clock, fetch, runEffects: true });
  const { plugin, document, window } = harness;
  plugin.MailIcon({ size: 16 });
  await harness.flush();
  assert.equal(unreadCalls(calls).length, 1);
  assert.equal(clock.pending().length, 1);
  assert.equal(document.listenerCount('visibilitychange'), 1);

  harness.unmount();
  assert.equal(clock.pending().length, 0);
  assert.equal(document.listenerCount('visibilitychange'), 0);
  assert.equal(window.listenerCount('focus'), 0);
  await clock.advance(24 * 60 * 60 * 1000);
  assert.equal(unreadCalls(calls).length, 1);
});

test('unread polling helpers and source keep the quiet behavior and security invariants', () => {
  const { plugin } = loadPlugin('en', { runEffects: false });
  const T = plugin.__test;
  assert.equal(T.UNREAD_POLL_DEFAULT_MINUTES, 5);
  assert.equal(T.UNREAD_POLL_MAX_MINUTES, 1440);
  assert.equal(T.UNREAD_POLL_BACKOFF_MAX_MS, 30 * 60 * 1000);
  assert.equal(T.normalizeUnreadPollMinutes(undefined), 5);
  assert.equal(T.normalizeUnreadPollMinutes(0), 0);
  assert.equal(T.normalizeUnreadPollMinutes('12'), 12);
  assert.equal(T.normalizeUnreadPollMinutes(1440), 1440);
  assert.equal(T.normalizeUnreadPollMinutes(-1), 5);
  assert.equal(T.normalizeUnreadPollMinutes(1441), 5);
  assert.equal(T.normalizeUnreadPollMinutes(1.5), 5);
  assert.equal(T.normalizeUnreadPollMinutes(7, 9), 7);
  assert.equal(T.unreadPollDelayMs(5, 0), 5 * 60 * 1000);
  assert.equal(T.unreadPollDelayMs(5, 1), 10 * 60 * 1000);
  assert.equal(T.unreadPollDelayMs(5, 2), 20 * 60 * 1000);
  assert.equal(T.unreadPollDelayMs(5, 3), 30 * 60 * 1000);
  assert.equal(T.unreadPollDelayMs(5, 10), 30 * 60 * 1000);
  assert.equal(T.unreadPollDelayMs(0, 2), 0);
  assert.equal(T.unreadPollDelayMs(60, 1), 60 * 60 * 1000, 'a configured interval above 30 minutes never backoff-polls faster than configured');

  const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8');
  const mailIconStart = source.indexOf('function MailIcon');
  const mailIconEnd = source.indexOf('\n    function ', mailIconStart + 10);
  const iconSection = source.slice(mailIconStart, mailIconEnd > mailIconStart ? mailIconEnd : undefined);
  assert.ok(iconSection.includes('loadUnreadPollSettings'));
  assert.ok(iconSection.includes('unreadPollStore.subscribe'));
  assert.ok(iconSection.includes('visibilitychange'));
  assert.ok(iconSection.includes('unreadPollDelayMs'));
  assert.ok(iconSection.includes('setTimeout('));
  assert.ok(iconSection.includes('badgeStore.set(normalized)'));
  assert.equal(iconSection.includes('scheduleRefreshCheck'), false);
  assert.equal(iconSection.includes('setInterval'), false);
  assert.equal(iconSection.includes("'refresh'"), false);
  assert.equal(iconSection.includes('refresh=1'), false);
  assert.equal(iconSection.includes("addEventListener('focus'"), false);
  assert.equal(iconSection.includes('window.addEventListener'), false);

  assert.equal((source.match(/dangerouslySetInnerHTML/g) || []).length, 1);
  assert.match(source, /dangerouslySetInnerHTML:\s*\{\s*__html:\s*sanitizeHtml\(message\.body\)\s*\}/);
  assert.doesNotMatch(source, /window\.(?:alert|confirm|prompt)\b/);
  assert.doesNotMatch(source, /\bh\(\s*['"]select['"]/);
  assert.doesNotMatch(source, /createElement\(\s*['"]select['"]/);
  assert.doesNotMatch(source, /position:\s*['"]fixed['"]/);
  assert.doesNotMatch(source, /\bh\(\s*['"]iframe['"]/);
  assert.doesNotMatch(source, /postMessage/);
  assert.doesNotMatch(source, /shell\.bottom/);
});

test('a badge poll that was in flight when mail was read does not restore the old count', async () => {
  const clock = createClock();
  const state = { settings: { autoCollectContacts: true, unreadPollMinutes: 5 }, unread: { connected: true, unreadCount: 1 } };
  const base = createFetchMock(state);
  let releaseUnread;
  const gate = new Promise((resolve) => { releaseUnread = resolve; });
  let gated = false;
  const fetch = async (url, options = {}) => {
    if (String(url).includes('/api/unread') && !gated) {
      gated = true;
      await gate;
    }
    return base.fetch(url, options);
  };
  const harness = loadPlugin('en', { clock, fetch, runEffects: true });
  const { plugin } = harness;
  const T = plugin.__test;
  plugin.MailIcon({ size: 16 });
  await harness.flush();
  // The badge poll is still waiting for its response when the user reads the
  // last unread message in the panel (markOneRead decrements the count).
  T.ui.set((prev) => ({ ...prev, unread: 1 }));
  T.actions.markOneRead();
  assert.equal(T.badgeStore.getSnapshot(), 0);
  releaseUnread();
  await harness.flush();
  await harness.flush();
  assert.equal(T.badgeStore.getSnapshot(), 0, 'the stale poll result must not bring the badge back');
  harness.unmount();
});
