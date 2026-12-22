// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin
// Modified 2026-12-21: asserts the React slot panel, not the legacy frame.
// Modified 2026-12-22: asserts Host-token styling without a client theme override.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

function interpolate(template, params) {
  if (!params) return template;
  return String(template).replace(/\{(\w+)\}/g, (match, name) => (name in params ? String(params[name]) : match));
}

function createFakeDocument() {
  const byId = new Map();
  const head = {
    children: [],
    appendChild(node) {
      this.children.push(node);
      node.parentNode = this;
      if (node.id) byId.set(node.id, node);
    },
    removeChild(node) {
      const index = this.children.indexOf(node);
      if (index >= 0) this.children.splice(index, 1);
      if (node.id && byId.get(node.id) === node) byId.delete(node.id);
      node.parentNode = null;
    },
  };
  const body = {
    attrs: new Set(),
    hasAttribute(name) {
      return this.attrs.has(name);
    },
  };
  const documentElement = {
    dataset: {},
    getAttribute() {
      return null;
    },
  };
  const document = {
    head,
    body,
    documentElement,
    activeElement: null,
    createElement(tag) {
      return {
        tagName: String(tag).toUpperCase(),
        id: '',
        rel: '',
        href: '',
        attributes: {},
        parentNode: null,
        setAttribute(name, value) {
          this.attributes[name] = String(value);
          if (name === 'id') this.id = String(value);
        },
        getAttribute(name) {
          return this.attributes[name] ?? null;
        },
        removeAttribute(name) {
          delete this.attributes[name];
        },
        remove() {
          if (this.parentNode) this.parentNode.removeChild(this);
        },
      };
    },
    getElementById(id) {
      return byId.get(id) || null;
    },
    addEventListener() {},
    removeEventListener() {},
  };
  return { document, head, body };
}

function setupPlugin(language = 'en') {
  let loaded;
  let active = language;
  const observers = [];
  const { document, head, body } = createFakeDocument();
  class FakeMutationObserver {
    constructor(callback) {
      this.callback = callback;
      observers.push(this);
    }
    observe() {}
    disconnect() {
      this.disconnected = true;
    }
  }
  const sandbox = {
    URL,
    console,
    location: { origin: 'http://localhost', search: '' },
    document,
    MutationObserver: FakeMutationObserver,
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

  const registered = new Map();
  const dictionaries = {};
  const localeListeners = new Set();
  const locale = {
    getSnapshot: () => ({ active }),
    bind: (ns) => (key, params) => {
      const template = dictionaries[ns]?.[active]?.[key];
      if (template === undefined) return key;
      return interpolate(template, params);
    },
    register: (ns, messages) => {
      assert.equal(dictionaries[ns], undefined);
      dictionaries[ns] = messages;
      return () => {
        delete dictionaries[ns];
      };
    },
    subscribe: (listener) => {
      localeListeners.add(listener);
      return () => localeListeners.delete(listener);
    },
  };
  const effects = [];
  const ctx = {
    effect(callback, label) {
      const dispose = callback();
      effects.push({ label, dispose: typeof dispose === 'function' ? dispose : () => {} });
      return dispose;
    },
    locale,
    slots: {
      inject(name, callback) {
        return callback();
      },
      register(options, component) {
        const cell = options.name === 'main' ? `main:${options.key}` : `${options.name}:${options.id}`;
        const entry = { options, component };
        registered.set(cell, entry);
        return () => {
          if (registered.get(cell) === entry) registered.delete(cell);
        };
      },
    },
  };

  plugin.apply(ctx);
  return {
    plugin,
    registered,
    dictionaries,
    document,
    head,
    body,
    effects,
    observers,
    setLanguage(next) {
      active = next;
      for (const listener of localeListeners) listener();
    },
  };
}

test('the mailbox is registered as a keyed main slot plus one sidebar entry', () => {
  const harness = setupPlugin('en');
  const { plugin, registered } = harness;
  assert.deepEqual(Array.from(plugin.inject), ['slots', 'locale']);

  assert.deepEqual([...registered.keys()].sort(), ['main:dsh-flash-mail', 'sidebar.panellist:dsh-flash-mail']);
  const main = registered.get('main:dsh-flash-mail');
  assert.equal(main.options.name, 'main');
  assert.equal(main.options.key, 'dsh-flash-mail');
  assert.equal(main.component, plugin.__test.MailPanel);
  assert.equal(plugin.MailPanel, main.component);

  const sidebar = registered.get('sidebar.panellist:dsh-flash-mail');
  assert.equal(sidebar.options.name, 'sidebar.panellist');
  assert.equal(sidebar.options.id, 'dsh-flash-mail');
  assert.equal(sidebar.options.order, 46);
  assert.equal(sidebar.component, plugin.__test.MailIcon);
  assert.equal(typeof sidebar.options.label, 'function');
  assert.equal(sidebar.options.label(), 'Mail');
  harness.setLanguage('zh');
  assert.equal(sidebar.options.label(), '邮件');

  // The legacy iframe, shell.bottom and postMessage bridge are gone.
  assert.equal(registered.has('shell.bottom'), false);
  for (const [cell, entry] of registered) {
    assert.ok(cell === 'main:dsh-flash-mail' || cell === 'sidebar.panellist:dsh-flash-mail', cell);
    assert.equal(entry.options.name === 'shell.bottom', false);
  }
  const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /shell\.bottom/);
  assert.doesNotMatch(source, /postMessage/);
  assert.doesNotMatch(source, /window\.(?:alert|confirm|prompt)/);
  assert.doesNotMatch(source, /createElement\(\s*['"]iframe['"]/);
  assert.doesNotMatch(source, /\bh\(\s*['"]iframe['"]/);
  assert.doesNotMatch(source, /position:\s*['"]fixed['"]/);
  assert.match(source, /ctx\.slots\.register\(\{\s*name: 'main',\s*key: PANEL_ID/);
  assert.match(source, /name: 'sidebar\.panellist',\s*id: PANEL_ID,\s*order: 46,\s*label: \(\) => t\('sidebar\.label'\)/);
});

test('the client registers bilingual dictionaries matching public/i18n.js', () => {
  const harness = setupPlugin('en');
  const { dictionaries } = harness;
  assert.ok(dictionaries['dsh-flash-mail']);
  assert.deepEqual(
    Object.keys(dictionaries['dsh-flash-mail'].en).sort(),
    Object.keys(dictionaries['dsh-flash-mail'].zh).sort(),
  );
  assert.equal(dictionaries['dsh-flash-mail'].en['badge.unread'], '{count} unread');
  assert.equal(dictionaries['dsh-flash-mail'].zh['badge.unread'], '未读 {count} 封');
  assert.equal(dictionaries['dsh-flash-mail'].en['sidebar.label'], 'Mail');
  assert.equal(dictionaries['dsh-flash-mail'].zh['sidebar.label'], '邮件');
});

test('the panel stylesheet is linked in ctx.effect and removed on dispose', () => {
  const harness = setupPlugin('en');
  const { head, document, registered, dictionaries, effects, plugin } = harness;
  assert.equal(head.children.length, 1);
  const link = head.children[0];
  assert.equal(link.rel, 'stylesheet');
  assert.equal(link.id, 'dsh-flash-mail-panel-css');
  assert.equal(link.href, 'http://localhost/dsh-flash-mail/panel/mail-react.css');
  assert.equal(link.getAttribute('data-dsh-flash-mail'), 'panel-style');
  assert.ok(effects.some((entry) => entry.label === 'dsh-flash-mail: panel stylesheet'));

  // Dispose every effect in reverse order, as the Host unload does.
  for (const entry of effects.slice().reverse()) entry.dispose();
  assert.equal(head.children.length, 0);
  assert.equal(document.getElementById('dsh-flash-mail-panel-css'), null);
  assert.equal(registered.size, 0);
  assert.equal(dictionaries['dsh-flash-mail'], undefined);
  assert.ok(plugin.__test.MailPanel);
});

test('the panel uses Host semantic tokens without a custom theme override', () => {
  const harness = setupPlugin('en');
  const { plugin, body, observers, effects } = harness;
  assert.equal(plugin.__test.themeStore, undefined);
  assert.equal(observers.length, 0, 'the panel must not install its own theme observer');
  body.attrs.add('data-ds-dark-theme');
  const tree = plugin.MailPanel();
  assert.equal(tree.props['data-theme'], undefined);
  assert.ok(tree.props.className.includes('dsh-flash-mail-root'));
  body.attrs.delete('data-ds-dark-theme');
  for (const entry of effects.slice().reverse()) entry.dispose();
});

test('component state lives in module-level stores so it survives remounts', () => {
  const harness = setupPlugin('en');
  const { plugin } = harness;
  const { ui, MailApp, Composer } = plugin.__test;
  assert.ok(ui);
  ui.set((state) => ({
    ...state,
    folder: 'sentitems',
    query: 'needle',
    searchText: 'needle',
    selectedId: 'm-1',
    message: { id: 'm-1', subject: 'Kept', bodyType: 'text', body: 'hello' },
    composeOpen: true,
    composeMode: 'html',
    setup: { ...state.setup, open: false },
  }));

  // Rendering the panel from scratch (as after a sidebar switch) reads the same store.
  const tree = plugin.MailPanel();
  assert.equal(tree.type, 'div');
  assert.equal(tree.props.className, 'dsh-flash-mail-root');
  assert.equal(tree.props['data-theme'], undefined);
  const shell = tree.children.find((child) => child && child.props?.className?.includes('mail-shell'));
  assert.ok(shell, 'the mail shell wraps the app and the assistant pane');
  const app = shell.children.find((child) => child && child.type === MailApp);
  assert.ok(app, 'MailApp renders from the store');
  assert.equal(app.props.state.folder, 'sentitems');
  assert.equal(app.props.state.query, 'needle');
  assert.equal(app.props.state.selectedId, 'm-1');
  assert.equal(app.props.state.message.subject, 'Kept');
  assert.equal(app.props.state.composeOpen, true);
  const composer = tree.children.find((child) => child && child.type === Composer);
  assert.ok(composer, 'an open composer stays open across remounts');
  assert.equal(composer.props.state.composeMode, 'html');

});
