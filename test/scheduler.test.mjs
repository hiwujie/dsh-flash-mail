// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as config from '../lib/config.js';
import { createMailScheduler } from '../lib/scheduler.js';
import { insertScheduledEntry, listScheduledEntries, removeScheduledEntry } from '../lib/scheduled.js';
import { createMailService } from '../lib/service.js';

const home = await mkdtemp(join(tmpdir(), 'dsh-flash-mail-scheduler-'));
process.env.FLASH_MAIL_HOME = home;

after(async () => {
  delete process.env.FLASH_MAIL_HOME;
  await rm(home, { recursive: true, force: true });
});

await config.saveAccount({ email: 'me@example.com', provider: 'gmail', password: 'app-password' });
const accountInfo = await config.loadConfig();
const meId = accountInfo.accounts.find((account) => account.email === 'me@example.com').id;

const sends = [];
let sendGate = null;
const fakeMail = {
  async sendMessage(account, payload) {
    sends.push({ account: { id: account.id, email: account.email }, payload });
    if (sendGate) await sendGate;
    const count = (value) => (Array.isArray(value) ? value.length : 0);
    return { accepted: count(payload.to) + count(payload.cc) + count(payload.bcc), messageId: '<scheduler@example.com>' };
  },
  clearMessageCache() {},
  async closeConnections() {},
};

async function resetScheduled() {
  for (const entry of await listScheduledEntries()) await removeScheduledEntry(entry.id);
}

async function seed({ id, status, sendAt }) {
  const stamp = new Date(Date.parse(sendAt) - 3600_000).toISOString();
  return insertScheduledEntry({
    id,
    accountId: meId,
    to: [`${id}@example.com`],
    cc: [],
    bcc: [],
    subject: id,
    text: '',
    html: '',
    attachments: [],
    inReplyTo: '',
    references: [],
    sendAt,
    status,
    error: '',
    createdAt: stamp,
    updatedAt: stamp,
  });
}

async function waitFor(predicate, label = 'condition') {
  for (let index = 0; index < 300; index += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  throw new Error(`timed out waiting for ${label}`);
}

test('start() recovers once without sending, then tick() sends due entries; stop() clears the timer', async () => {
  await resetScheduled();
  const service = createMailService({ mail: fakeMail });
  let clock = Date.parse('2026-12-22T03:00:00Z');
  const scheduler = createMailScheduler({ service, intervalMs: 60_000, now: () => clock });
  await seed({ id: 'overdue', status: 'scheduled', sendAt: '2026-12-22T02:59:00Z' });
  await seed({ id: 'interrupted', status: 'sending', sendAt: '2026-12-22T02:58:00Z' });
  await seed({ id: 'future', status: 'scheduled', sendAt: '2026-12-22T03:10:00Z' });
  const before = sends.length;

  await scheduler.start();
  const byId = new Map((await service.listScheduled()).map((entry) => [entry.id, entry]));
  assert.equal(byId.get('overdue').status, 'needs_confirm');
  assert.ok(byId.get('overdue').error.length > 0);
  assert.equal(byId.get('interrupted').status, 'uncertain');
  assert.ok(byId.get('interrupted').error.length > 0);
  assert.equal(byId.get('future').status, 'scheduled');
  assert.equal(sends.length, before, 'start() recovery must not send anything');

  scheduler.stop();
  clock = Date.parse('2026-12-22T03:10:00Z');
  assert.equal(await scheduler.tick(), 1);
  assert.equal(sends.length, before + 1);
  assert.deepEqual(sends[sends.length - 1].payload.to, ['future@example.com']);
  const remaining = await service.listScheduled();
  assert.equal(remaining.some((entry) => entry.id === 'future'), false);
  assert.equal(remaining.length, 2, 'recovery states stay parked');
});

test('tick() waits for start() recovery so an overdue entry is parked instead of auto-sent', async () => {
  await resetScheduled();
  const service = createMailService({ mail: fakeMail });
  const clock = Date.parse('2026-12-22T04:00:00Z');
  const scheduler = createMailScheduler({ service, intervalMs: 60_000, now: () => clock });
  await seed({ id: 'late', status: 'scheduled', sendAt: '2026-12-22T03:59:00Z' });
  const before = sends.length;

  const starting = scheduler.start();
  const ticking = scheduler.tick();
  await Promise.all([starting, ticking]);
  assert.equal(sends.length, before, 'an overdue entry discovered at startup must not be auto-sent');
  assert.equal((await service.listScheduled())[0].status, 'needs_confirm');
  scheduler.stop();
});

test('concurrent tick() calls are single-flight', async () => {
  await resetScheduled();
  const service = createMailService({ mail: fakeMail });
  const clock = Date.parse('2026-12-22T05:00:00Z');
  const scheduler = createMailScheduler({ service, intervalMs: 60_000, now: () => clock });
  await seed({ id: 'due', status: 'scheduled', sendAt: '2026-12-22T04:59:00Z' });
  let release;
  sendGate = new Promise((resolve) => {
    release = resolve;
  });
  const before = sends.length;
  const first = scheduler.tick();
  const second = scheduler.tick();
  await waitFor(() => sends.length === before + 1, 'send to start');
  release();
  sendGate = null;
  assert.deepEqual(await Promise.all([first, second]), [1, 1]);
  assert.equal(sends.length, before + 1, 'one tick runs, the other joins it');
  assert.deepEqual(await service.listScheduled(), []);
  scheduler.stop();
});

test('createMailScheduler requires a service', () => {
  assert.throws(() => createMailScheduler(), TypeError);
  assert.throws(() => createMailScheduler({ service: {} }), TypeError);
});
