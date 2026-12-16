// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

test('the sidebar icon renders an unread badge and caps it at 99+', () => {
  let loaded;
  const sandbox = {
    URL,
    console,
    location: { origin: 'http://localhost', search: '' },
    window: { __ModuleLoader__: { load(module) { loaded = module; } } },
  };
  vm.runInNewContext(readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8'), sandbox);
  assert.ok(loaded);

  let count = 3;
  let active = 'zh';
  let dictionaries;
  let sidebarIcon;
  const translate = (key, params) => {
    const template = dictionaries?.[active]?.[key] ?? key;
    if (!params) return template;
    return template.replace(/\{(\w+)\}/g, (match, name) => (name in params ? String(params[name]) : match));
  };
  const fakeReact = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: () => [count, () => {}],
    useEffect: () => {},
    useRef: (value) => ({ current: value }),
  };
  const ctx = {
    effect(callback) {
      return callback();
    },
    locale: {
      getSnapshot: () => ({ active }),
      bind: () => translate,
      register: (namespace, dicts) => {
        dictionaries = dicts;
        return () => {};
      },
      subscribe: () => () => {},
    },
    slots: {
      inject: (name, callback) => callback(),
      register: (options, component) => {
        if (options.name === 'sidebar.panellist') sidebarIcon = component;
        return () => {};
      },
    },
  };

  loaded.factory(() => fakeReact).apply(ctx);
  assert.ok(sidebarIcon);
  assert.equal(dictionaries.zh['badge.unread'], '未读 {count} 封');
  assert.equal(dictionaries.en['badge.unread'], '{count} unread');

  const tree = sidebarIcon({ size: 16 });
  assert.equal(tree.type, 'span');
  const badge = tree.children.find((child) => child && child.props?.style?.position === 'absolute');
  assert.ok(badge);
  assert.equal(badge.children[0], '3');
  assert.equal(badge.props.title, '未读 3 封');

  count = 120;
  const capped = sidebarIcon({ size: 16 });
  const cappedBadge = capped.children.find((child) => child && child.props?.style?.position === 'absolute');
  assert.equal(cappedBadge.children[0], '99+');
  assert.equal(cappedBadge.props.title, '未读 120 封');

  count = 0;
  const empty = sidebarIcon({ size: 16 });
  assert.equal(empty.children.some((child) => child && child.props?.style?.position === 'absolute'), false);
});
