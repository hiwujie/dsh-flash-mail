// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin
// Modified 2026-12-21: expected plugin name updated for the @hiwujie/dsh-exchange-mail fork.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apply, inject, name, PREFIX } from '../lib/index.js';
import { fakeResponse, fakeRequest, json } from './helpers.mjs';

const home = await mkdtemp(join(tmpdir(), 'dsh-exchange-mail-index-'));
process.env.EXCHANGE_MAIL_HOME = home;

after(async () => {
  delete process.env.EXCHANGE_MAIL_HOME;
  await rm(home, { recursive: true, force: true });
});

function setupPlugin() {
  const routes = [];
  let envContributor;
  let promptOptions;
  const ctx = {
    effect(callback) {
      return callback();
    },
    inject(names, callback) {
      if (names.includes('systemPrompt')) {
        callback({
          effect(register) {
            return register();
          },
          systemPrompt: {
            context(options) {
              promptOptions = options;
              return () => {};
            },
          },
        });
      }
      if (names.includes('shellEnv')) {
        callback({
          effect(register) {
            return register();
          },
          shellEnv: {
            register(contributor) {
              envContributor = contributor;
              return () => {};
            },
          },
        });
      }
    },
    webServer: {
      register(options) {
        routes.push(options);
        return () => {};
      },
    },
  };
  apply(ctx);
  return { route: routes[0], routes, envContributor, promptOptions };
}

async function invoke(route, method, url) {
  const request = fakeRequest(method, url);
  const response = fakeResponse();
  await route.handler(request, response);
  return response;
}

test('the plugin row, client and module id use the same package name', () => {
  assert.equal(name, '@hiwujie/dsh-exchange-mail');
  assert.equal(PREFIX, '/dsh-exchange-mail');
  assert.equal(inject.includes('webServer'), true);
  assert.equal(inject.includes('connection'), false);
});

test('the panel is anonymous while every API route uses Host admission', async () => {
  const { route } = setupPlugin();
  assert.equal(route.kind, 'prefix');
  assert.equal(route.path, '/dsh-exchange-mail');
  assert.equal(route.auth({ url: new URL('http://localhost/dsh-exchange-mail/panel/') }), 'anonymous');
  assert.equal(route.auth({ url: new URL('http://localhost/dsh-exchange-mail/api/setup') }), 'required');

  const panel = await invoke(route, 'GET', '/dsh-exchange-mail/panel/');
  assert.equal(panel.statusCode, 200);

  const allowed = await invoke(route, 'GET', '/dsh-exchange-mail/api/setup');
  assert.equal(allowed.statusCode, 200);
  assert.equal(json(allowed.body).account.configured, false);
});

test('the Host receives CLI environment variables and an account-aware agent hint', () => {
  const { envContributor, promptOptions } = setupPlugin();
  assert.deepEqual(Object.keys(envContributor.variables).sort(), ['DSH_EXCHANGE_MAIL_CLI', 'DSH_EXCHANGE_MAIL_CONFIG']);
  assert.equal(envContributor.variables.DSH_EXCHANGE_MAIL_CLI.description.includes('node'), true);
  const values = envContributor.resolve({});
  assert.equal(typeof values.DSH_EXCHANGE_MAIL_CLI, 'string');
  assert.equal(typeof values.DSH_EXCHANGE_MAIL_CONFIG, 'string');
  assert.match(promptOptions.text, /accounts/);
  assert.match(promptOptions.text, /--account/);
  assert.match(promptOptions.text, /--password-stdin/);
});
