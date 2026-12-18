// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

test('the mailbox iframe is hosted in the persistent shell.bottom slot', () => {
  let loaded;
  const sandbox = {
    URL,
    console,
    location: { origin: 'http://localhost', search: '' },
    window: { __ModuleLoader__: { load(module) { loaded = module; } } },
  };
  vm.runInNewContext(readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8'), sandbox);
  assert.ok(loaded);

  const fakeReact = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: (value) => [value, () => {}],
    useEffect: () => {},
    useLayoutEffect: () => {},
    useRef: (value) => ({ current: value }),
  };
  const registered = new Map();
  const ctx = {
    effect(callback) {
      return callback();
    },
    locale: {
      getSnapshot: () => ({ active: 'en' }),
      bind: () => (key) => key,
      register: () => () => {},
      subscribe: () => () => {},
    },
    slots: {
      inject: (name, callback) => callback(),
      register: (options, component) => {
        registered.set(options.name, { options, component });
        return () => {};
      },
    },
  };

  const plugin = loaded.factory(() => fakeReact);
  plugin.apply(ctx);
  assert.ok(registered.has('main'));
  assert.ok(registered.has('shell.bottom'));
  assert.equal(registered.get('main').options.key, 'dsh-exchange-mail');
  assert.notEqual(registered.get('main').component, registered.get('shell.bottom').component);
  assert.equal(plugin.MailPanel, registered.get('main').component);
  assert.equal(plugin.MailFrame, registered.get('shell.bottom').component);

  const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8');
  assert.match(source, /ctx\.slots\.inject\('shell\.bottom'/);
  assert.match(source, /position: 'fixed'/);

});
