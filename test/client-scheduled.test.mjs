// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin
// Modified 2026-12-22: P3 coverage for scheduled-send view, cancel/reschedule and composer scheduling.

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

function tick(ms = 10) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function scheduledEntry(overrides = {}) {
  const now = Date.now();
  return {
    id: 's1',
    accountId: 'a1',
    to: ['alice@example.com'],
    cc: ['bob@example.com'],
    bcc: ['carol@example.com'],
    subject: 'Weekly report',
    text: 'Body',
    html: '',
    attachments: [{ id: 'att1', name: 'report.pdf', contentType: 'application/pdf', size: 2048 }],
    inReplyTo: '',
    references: [],
    sendAt: new Date(now + 60 * 60 * 1000).toISOString(),
    status: 'scheduled',
    error: '',
    createdAt: new Date(now - 60 * 1000).toISOString(),
    updatedAt: new Date(now - 60 * 1000).toISOString(),
    ...overrides,
  };
}

test('schedule helpers validate local datetime values and new copy/error strings', () => {
  const { plugin } = loadPlugin('en');
  const T = plugin.__test;
  const dict = T.dictionaries.en;

  assert.equal(T.localDateTimeValue(new Date(2026, 0, 2, 3, 4)), '2026-01-02T03:04');
  assert.equal(T.localDateTimeValue(new Date(2026, 10, 20, 15, 9)), '2026-11-20T15:09');
  const parsed = T.parseScheduleInput('2026-01-02T03:04');
  assert.equal(parsed.getTime(), new Date(2026, 0, 2, 3, 4).getTime());
  assert.equal(T.parseScheduleInput(''), null);
  assert.equal(T.parseScheduleInput('not a date'), null);

  const now = Date.parse('2026-06-01T00:00:00.000Z');
  const iso = (delta) => new Date(now + delta).toISOString();
  assert.equal(T.scheduleTimeProblem('', now), dict['scheduled.invalidTime']);
  assert.equal(T.scheduleTimeProblem('nonsense', now), dict['scheduled.invalidTime']);
  assert.equal(T.scheduleTimeProblem(iso(29 * 1000), now), dict['scheduled.tooSoon']);
  assert.equal(T.scheduleTimeProblem(iso(-60 * 1000), now), dict['scheduled.tooSoon']);
  assert.equal(T.scheduleTimeProblem(iso(30 * 1000), now), '');
  const oneYear = 365 * 24 * 60 * 60 * 1000;
  assert.equal(T.scheduleTimeProblem(iso(oneYear), now), '');
  assert.equal(T.scheduleTimeProblem(iso(oneYear + 1000), now), dict['scheduled.tooFar']);

  assert.equal(T.localizeError({ code: 'MAIL_INVALID', status: 409 }), dict['error.SCHEDULE_CONFLICT']);
  assert.equal(T.localizeError({ code: 'SCHEDULE_NOT_FOUND', status: 404 }), dict['error.SCHEDULE_NOT_FOUND']);
  assert.equal(T.localizeError({ code: 'MAIL_INVALID', status: 400 }), dict['error.MAIL_INVALID']);
  assert.equal(T.scheduledStatusLabel('scheduled'), dict['scheduled.status.scheduled']);
  assert.equal(T.scheduledStatusLabel('needs_confirm'), dict['scheduled.status.needs_confirm']);
  assert.equal(T.scheduledStatusLabel('other'), dict['scheduled.status.unknown']);
  assert.equal(T.scheduledStatusHint('scheduled'), '');
  assert.equal(T.scheduledStatusHint('failed'), dict['scheduled.hint.failed']);

  const zh = loadPlugin('zh').plugin.__test;
  assert.equal(zh.t('scheduled.nav'), '定时发送');
  assert.equal(zh.t('scheduled.total', { count: 2 }), '共 2 封定时邮件');
  assert.equal(zh.t('compose.schedule'), '定时发送');
  assert.equal(zh.t('compose.scheduleFailed', { message: 'x' }), '定时发送设置失败：x');
  assert.equal(zh.localizeError({ code: 'MAIL_INVALID', status: 409 }), zh.dictionaries.zh['error.SCHEDULE_CONFLICT']);
  assert.equal(zh.t('scheduled.hint.failed').includes('不会自动重试'), true);
});

test('the scheduled view loads sorted entries and renders statuses, hints and per-row actions', async () => {
  const now = Date.now();
  const entries = [
    scheduledEntry({ id: 's2', subject: 'Later', sendAt: new Date(now + 2 * 60 * 60 * 1000).toISOString(), status: 'scheduled' }),
    scheduledEntry({ id: 's1', subject: 'Sooner', sendAt: new Date(now + 60 * 60 * 1000).toISOString(), status: 'scheduled' }),
  ];
  const calls = [];
  const fetch = async (url, options = {}) => {
    const href = String(url);
    calls.push({ href, method: options.method || 'GET' });
    if (href.endsWith('/api/scheduled')) return json({ ok: true, entries });
    throw new Error(`unexpected request ${href}`);
  };
  const { plugin } = loadPlugin('en', { fetch });
  const T = plugin.__test;
  const { actions, ui } = T;
  const dict = T.dictionaries.en;

  assert.equal(await actions.loadScheduled(), true);
  let state = ui.getSnapshot();
  assert.equal(state.scheduled.loaded, true);
  assert.equal(state.scheduled.loading, false);
  assert.equal(state.scheduled.error, null);
  assert.deepEqual(state.scheduled.entries.map((entry) => entry.id), ['s1', 's2']);

  actions.openScheduledView();
  await tick();
  state = ui.getSnapshot();
  assert.equal(state.view, 'scheduled');
  const scheduledCallsBefore = calls.filter((call) => call.href.endsWith('/api/scheduled')).length;
  actions.refreshCurrentView();
  await tick();
  assert.ok(calls.filter((call) => call.href.endsWith('/api/scheduled')).length > scheduledCallsBefore);

  const view = T.ScheduledView({ state });
  assert.ok(JSON.stringify(view).includes(dict['scheduled.title']));
  assert.ok(JSON.stringify(view).includes(T.t('scheduled.total', { count: 2 })));
  const refreshButton = findTreeNode(view, (node) => node.type === 'button' && node.props?.title === dict['scheduled.refresh']);
  assert.ok(refreshButton);
  assert.equal(refreshButton.props['aria-label'], dict['scheduled.refresh']);

  const statuses = ['scheduled', 'sending', 'needs_confirm', 'uncertain', 'failed'];
  for (const status of statuses) {
    const entry = scheduledEntry({
      id: `s-${status}`,
      status,
      subject: `Subject ${status}`,
      error: status === 'failed' || status === 'needs_confirm' ? `Error text for ${status}` : '',
    });
    const row = T.ScheduledRow({ entry });
    const text = JSON.stringify(row);
    assert.ok(text.includes(`Subject ${status}`));
    assert.ok(text.includes(dict[`scheduled.status.${status}`]));
    assert.ok(text.includes('alice@example.com'));
    assert.ok(text.includes(T.t('scheduled.sendAt', { time: T.formatDateTime(entry.sendAt) })));
    assert.ok(text.includes(dict['drafts.attachmentOne']));
    assert.ok(text.includes(T.t('drafts.recipients', { list: 'alice@example.com' })));
    const hint = T.scheduledStatusHint(status);
    if (hint) assert.ok(text.includes(hint));
    if (status === 'failed' || status === 'needs_confirm') {
      assert.ok(text.includes(T.t('scheduled.errorLabel', { message: `Error text for ${status}` })));
    }
    const reschedule = findTreeNode(row, (node) => node.type === 'button' && node.props?.title === dict['scheduled.reschedule']);
    if (status === 'scheduled' || status === 'needs_confirm') assert.ok(reschedule);
    else assert.equal(reschedule, null);
    const cancel = findTreeNode(row, (node) => node.type === 'button' && String(node.props?.className || '').includes('scheduled-cancel'));
    assert.ok(cancel);
    if (status === 'sending') {
      assert.equal(cancel.props.disabled, true);
      assert.equal(cancel.props.title, dict['scheduled.hint.sending']);
    } else {
      assert.equal(cancel.props.disabled, false);
      assert.equal(cancel.props.title, dict['scheduled.cancel']);
      assert.ok(JSON.stringify(cancel).includes(dict['scheduled.cancel']));
    }
  }

  const noAttachment = T.ScheduledRow({ entry: scheduledEntry({ attachments: [], to: [], cc: [], bcc: [] }) });
  assert.equal(JSON.stringify(noAttachment).includes(dict['drafts.noRecipients']), true);
  assert.equal(JSON.stringify(noAttachment).includes(dict['drafts.attachmentOne']), false);

  const empty = T.ScheduledView({ state: { ...state, scheduled: { ...state.scheduled, entries: [] } } });
  assert.ok(JSON.stringify(empty).includes(dict['scheduled.emptyTitle']));
  const loading = T.ScheduledView({ state: { ...state, scheduled: { ...state.scheduled, entries: [], loading: true } } });
  assert.ok(JSON.stringify(loading).includes(dict['scheduled.loading']));
  const failed = T.ScheduledView({ state: { ...state, scheduled: { ...state.scheduled, entries: [], error: { code: 'INTERNAL', message: 'x' } } } });
  assert.ok(JSON.stringify(failed).includes(dict['scheduled.errorTitle']));
  assert.ok(findTreeNode(failed, (node) => node.type === 'button' && JSON.stringify(node.children).includes(dict['list.retry'])));

  const appState = {
    ...state,
    view: 'scheduled',
    account: { configured: true, email: 'me@example.com', providerLabel: 'Gmail' },
    accounts: [{ id: 'a1', email: 'me@example.com' }],
    scheduled: { loaded: true, loading: false, error: null, entries, cancellingId: '', reschedulingId: '' },
  };
  const app = T.MailApp({ state: appState });
  const workspace = app.children.find((child) => child && child.props?.className?.includes('workspace'));
  assert.ok(workspace);
  assert.match(workspace.props.className, /scheduled-mode/);
  assert.ok(workspace.children.some((child) => child && child.type === T.ScheduledView));
  assert.equal(workspace.children.some((child) => child && child.type === T.Reader), false);
  const folders = T.Folders({ state: appState });
  const scheduledNav = findTreeNode(folders, (node) => node.type === 'button' && JSON.stringify(node.children).includes(`"${dict['scheduled.nav']}"`));
  assert.ok(scheduledNav);
  assert.match(String(scheduledNav.props.className), /\bon\b/);
  assert.equal(scheduledNav.props['aria-current'], 'page');
  const topbar = T.Topbar({ state: appState });
  const topbarRefresh = findTreeNode(topbar, (node) => node.type === 'button' && node.props?.title === dict['scheduled.refresh']);
  assert.ok(topbarRefresh);
  assert.equal(topbarRefresh.props['aria-label'], dict['scheduled.refresh']);

  // The module-level store keeps the view across a remount.
  ui.set((prev) => ({ ...prev, view: 'scheduled', scheduled: { ...prev.scheduled, loaded: true, entries } }));
  const panel = plugin.MailPanel();
  const shell = panel.children.find((child) => child && child.props?.className?.includes('mail-shell'));
  assert.ok(shell);
  const appTree = shell.children.find((child) => child && child.type === T.MailApp);
  assert.equal(appTree.props.state.view, 'scheduled');
  assert.equal(appTree.props.state.scheduled.entries.length, 2);
});

test('cancelling a scheduled entry confirms in-app, posts to the API and refreshes scheduled and drafts', async () => {
  const now = Date.now();
  let entries = [
    scheduledEntry({ id: 's1', status: 'scheduled', subject: 'Will cancel', sendAt: new Date(now + 60 * 60 * 1000).toISOString() }),
  ];
  const calls = [];
  const fetch = async (url, options = {}) => {
    const href = String(url);
    const method = options.method || 'GET';
    const body = options.body ? JSON.parse(options.body) : null;
    calls.push({ href, method, body });
    if (href.endsWith('/api/scheduled')) return json({ ok: true, entries });
    if (href.endsWith('/api/scheduled/cancel')) {
      entries = entries.filter((entry) => entry.id !== body.id);
      return json({ ok: true, draft: { id: 'draft-restored', to: ['alice@example.com'] } });
    }
    if (href.endsWith('/api/drafts')) return json({ ok: true, drafts: [] });
    throw new Error(`unexpected request ${method} ${href}`);
  };
  const { plugin } = loadPlugin('en', { fetch });
  const T = plugin.__test;
  const { actions, ui } = T;
  const dict = T.dictionaries.en;

  await actions.loadScheduled();
  // Backing out of the confirm dialog leaves the entry in place.
  const aborted = actions.cancelScheduled('s1');
  let state = ui.getSnapshot();
  assert.ok(state.dialog);
  assert.equal(state.dialog.title, dict['scheduled.cancelTitle']);
  assert.equal(state.dialog.body, T.t('scheduled.cancelBody', { subject: 'Will cancel' }));
  assert.equal(state.dialog.confirm, dict['scheduled.cancel']);
  assert.equal(state.dialog.danger, true);
  actions.cancelDialog();
  assert.equal(await aborted, false);
  assert.equal(state.scheduled.entries.length, 1);
  assert.equal(calls.some((call) => call.href.endsWith('/api/scheduled/cancel')), false);

  const cancelling = actions.cancelScheduled('s1');
  state = ui.getSnapshot();
  assert.ok(state.dialog);
  assert.equal(state.dialog.body, T.t('scheduled.cancelBody', { subject: 'Will cancel' }));
  actions.confirmDialog();
  assert.equal(await cancelling, true);
  await tick();
  state = ui.getSnapshot();
  const hasCancelCall = (id) => calls.some((call) => call.href.endsWith('/api/scheduled/cancel') && call.body?.id === id);
  assert.deepEqual(calls.find((call) => call.href.endsWith('/api/scheduled/cancel')).body, { id: 's1' });
  assert.equal(hasCancelCall('s1'), true);
  assert.equal(calls.filter((call) => call.href.endsWith('/api/drafts')).length, 1);
  assert.ok(calls.filter((call) => call.href.endsWith('/api/scheduled')).length >= 2);
  assert.equal(state.scheduled.entries.length, 0);
  assert.equal(state.scheduled.cancellingId, '');
  assert.equal(state.toast.message, dict['scheduled.cancelled']);

  // Missed/uncertain/failed entries explain that nothing was sent automatically.
  ui.set((prev) => ({
    ...prev,
    scheduled: {
      ...prev.scheduled,
      entries: [
        scheduledEntry({ id: 's2', status: 'needs_confirm', subject: 'Missed', sendAt: new Date(now - 60 * 1000).toISOString(), error: 'missed' }),
        scheduledEntry({ id: 's3', status: 'sending', subject: 'Now', sendAt: new Date(now - 1000).toISOString() }),
      ],
    },
  }));
  const cancelMissed = actions.cancelScheduled('s2');
  state = ui.getSnapshot();
  assert.equal(state.dialog.body, T.t('scheduled.cancelBodyUnsent', { subject: 'Missed' }));
  actions.cancelDialog();
  assert.equal(await cancelMissed, false);
  assert.equal(hasCancelCall('s2'), false);

  // Sending entries cannot be cancelled and no request is made.
  const before = calls.length;
  assert.equal(await actions.cancelScheduled('s3'), false);
  assert.equal(calls.length, before);
  state = ui.getSnapshot();
  assert.equal(state.toast.message, dict['scheduled.hint.sending']);
  assert.equal(state.toast.error, true);

  // A 409 conflict (for example the scheduler just started sending) shows the conflict copy and refreshes.
  entries = [scheduledEntry({ id: 's4', status: 'scheduled', subject: 'Racing' })];
  ui.set((prev) => ({ ...prev, scheduled: { ...prev.scheduled, entries } }));
  const raceFetch = async (url, options = {}) => {
    const href = String(url);
    if (href.endsWith('/api/scheduled/cancel')) {
      return json({ ok: false, error: { code: 'MAIL_INVALID', message: '正在发送中' } }, { ok: false, status: 409 });
    }
    if (href.endsWith('/api/scheduled')) return json({ ok: true, entries });
    throw new Error(`unexpected request ${href}`);
  };
  const race = loadPlugin('en', { fetch: raceFetch });
  await race.plugin.__test.actions.loadScheduled();
  const raceCancel = race.plugin.__test.actions.cancelScheduled('s4');
  race.plugin.__test.actions.confirmDialog();
  assert.equal(await raceCancel, false);
  await tick();
  const raceState = race.plugin.__test.ui.getSnapshot();
  assert.equal(
    raceState.toast.message,
    race.plugin.__test.t('scheduled.cancelFailed', { message: race.plugin.__test.dictionaries.en['error.SCHEDULE_CONFLICT'] }),
  );
  assert.equal(raceState.toast.error, true);
  assert.equal(raceState.scheduled.cancellingId, '');
});

test('reschedule uses a datetime-local dialog, validates the time and updates the entry', async () => {
  const now = Date.now();
  const initialSendAt = new Date(now + 60 * 60 * 1000).toISOString();
  let entries = [
    scheduledEntry({ id: 's1', status: 'scheduled', subject: 'Move me', sendAt: initialSendAt }),
    scheduledEntry({ id: 's2', status: 'failed', subject: 'Broken', sendAt: new Date(now - 60 * 1000).toISOString(), error: 'smtp failed' }),
  ];
  let conflict = false;
  const calls = [];
  const fetch = async (url, options = {}) => {
    const href = String(url);
    const method = options.method || 'GET';
    const body = options.body ? JSON.parse(options.body) : null;
    calls.push({ href, method, body });
    if (href.endsWith('/api/scheduled')) return json({ ok: true, entries });
    if (href.endsWith('/api/scheduled/reschedule')) {
      if (conflict) return json({ ok: false, error: { code: 'MAIL_INVALID', message: '当前状态不允许改期' } }, { ok: false, status: 409 });
      const entry = { ...entries.find((item) => item.id === body.id), sendAt: body.sendAt, status: 'scheduled', error: '' };
      entries = entries.map((item) => (item.id === body.id ? entry : item));
      return json({ ok: true, entry });
    }
    throw new Error(`unexpected request ${method} ${href}`);
  };
  const { plugin } = loadPlugin('en', { fetch });
  const T = plugin.__test;
  const { actions, ui } = T;
  const dict = T.dictionaries.en;

  await actions.loadScheduled();
  // Failed and uncertain entries cannot be rescheduled.
  assert.equal(await actions.rescheduleScheduled('s2'), false);
  assert.equal(ui.getSnapshot().toast.message, dict['scheduled.rescheduleNotAllowed']);

  const pending = actions.rescheduleScheduled('s1');
  let state = ui.getSnapshot();
  assert.ok(state.dialog);
  assert.equal(state.dialog.title, dict['scheduled.rescheduleTitle']);
  assert.equal(state.dialog.body, T.t('scheduled.rescheduleBody', { subject: 'Move me' }));
  assert.equal(state.dialog.inputType, 'datetime-local');
  assert.equal(state.dialog.confirm, dict['scheduled.rescheduleConfirm']);
  assert.equal(state.dialog.input, T.localDateTimeValue(new Date(initialSendAt)));

  // Too soon: the dialog stays open with an inline error and no request is sent.
  const tooSoon = T.localDateTimeValue(new Date(Date.now() + 5000));
  ui.set((prev) => ({ ...prev, dialog: { ...prev.dialog, input: tooSoon } }));
  actions.confirmDialog();
  state = ui.getSnapshot();
  assert.ok(state.dialog);
  assert.equal(state.dialog.error, dict['scheduled.tooSoon']);
  assert.equal(calls.some((call) => call.href.endsWith('/api/scheduled/reschedule')), false);

  const futureLocal = T.localDateTimeValue(new Date(Date.now() + 2 * 60 * 60 * 1000));
  const expectedSendAt = new Date(futureLocal).toISOString();
  ui.set((prev) => ({ ...prev, dialog: { ...prev.dialog, input: futureLocal } }));
  actions.confirmDialog();
  assert.equal(await pending, true);
  await tick();
  state = ui.getSnapshot();
  const rescheduleCall = calls.find((call) => call.href.endsWith('/api/scheduled/reschedule'));
  assert.deepEqual(rescheduleCall.body, { id: 's1', sendAt: expectedSendAt });
  assert.equal(state.scheduled.reschedulingId, '');
  assert.equal(state.toast.message, dict['scheduled.rescheduled']);
  assert.equal(state.scheduled.entries.find((entry) => entry.id === 's1').sendAt, expectedSendAt);
  assert.equal(state.scheduled.entries.find((entry) => entry.id === 's1').status, 'scheduled');
  assert.ok(calls.filter((call) => call.href.endsWith('/api/scheduled')).length >= 2);

  // A 409 conflict shows the schedule-conflict copy and refreshes the list.
  conflict = true;
  const retry = actions.rescheduleScheduled('s1');
  state = ui.getSnapshot();
  assert.ok(state.dialog);
  const valid = T.localDateTimeValue(new Date(Date.now() + 3 * 60 * 60 * 1000));
  ui.set((prev) => ({ ...prev, dialog: { ...prev.dialog, input: valid } }));
  actions.confirmDialog();
  assert.equal(await retry, false);
  await tick();
  state = ui.getSnapshot();
  assert.equal(state.toast.message, T.t('scheduled.rescheduleFailed', { message: dict['error.SCHEDULE_CONFLICT'] }));
  assert.equal(state.toast.error, true);
  assert.equal(state.scheduled.reschedulingId, '');
});

test('the composer schedules after saving fields and uploading attachments, then clears and refreshes', async () => {
  const calls = [];
  let draft = null;
  let attachmentSeq = 0;
  let scheduledEntryResult = null;
  const fetch = async (url, options = {}) => {
    const href = String(url);
    const method = options.method || 'GET';
    const headers = options.headers || {};
    let body = null;
    if (typeof options.body === 'string') body = JSON.parse(options.body);
    calls.push({ href, method, body, headers, rawBody: typeof options.body === 'string' ? null : options.body });
    if (href.endsWith('/api/drafts/save')) {
      draft = {
        id: body.id || 'draft-1',
        accountId: body.accountId || 'a1',
        to: body.to || [],
        cc: body.cc || [],
        bcc: body.bcc || [],
        subject: body.subject || '',
        text: body.text || '',
        html: body.html || '',
        attachments: draft?.attachments || [],
        inReplyTo: body.inReplyTo || '',
        references: body.references || [],
      };
      return json({ ok: true, draft });
    }
    if (href.includes('/api/drafts/upload')) {
      const params = new URL(href).searchParams;
      const attachment = {
        id: `att-${++attachmentSeq}`,
        name: params.get('name'),
        contentType: headers['content-type'],
        size: options.body?.size || 0,
      };
      draft.attachments = [...draft.attachments, attachment];
      return json({ ok: true, draft, attachment });
    }
    if (href.endsWith('/api/scheduled/schedule')) {
      scheduledEntryResult = {
        id: 'sched-1',
        accountId: 'a1',
        to: draft.to,
        cc: draft.cc,
        bcc: draft.bcc,
        subject: draft.subject,
        attachments: draft.attachments,
        sendAt: body.sendAt,
        status: 'scheduled',
        error: '',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      return json({ ok: true, entry: scheduledEntryResult });
    }
    if (href.endsWith('/api/scheduled')) return json({ ok: true, entries: scheduledEntryResult ? [scheduledEntryResult] : [] });
    if (href.endsWith('/api/drafts')) return json({ ok: true, drafts: [] });
    throw new Error(`unexpected request ${method} ${href}`);
  };

  const { plugin } = loadPlugin('en', { fetch });
  const T = plugin.__test;
  const { actions, ui } = T;
  const dict = T.dictionaries.en;
  ui.set((prev) => ({
    ...prev,
    activeId: 'a1',
    account: { id: 'a1', configured: true, email: 'me@example.com' },
    accounts: [{ id: 'a1', email: 'me@example.com' }],
  }));
  actions.openComposer({
    to: 'alice@example.com',
    bcc: 'bob@example.com',
    subject: 'Later',
    text: 'Body',
    mode: 'text',
  });
  await actions.addComposerAttachments([{ name: 'note.txt', size: 5, type: 'text/plain' }]);
  assert.equal(T.getComposerDraft().draftId, 'draft-1');
  assert.equal(T.getComposerDraft().attachments.length, 1);

  // The clock button now opens an in-app popover, not a native dialog.
  assert.equal(actions.scheduleComposerMessage(), true);
  let state = ui.getSnapshot();
  assert.equal(state.dialog, null);
  assert.ok(state.composeSchedule.open);
  assert.equal(state.composeSchedule.preset, '1h');
  assert.match(state.composeSchedule.value, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
  assert.equal(state.composeSchedule.error, '');
  const futureLocal = T.localDateTimeValue(new Date(Date.now() + 2 * 60 * 60 * 1000));
  const expectedSendAt = new Date(futureLocal).toISOString();
  actions.setComposeScheduleValue(futureLocal);
  state = ui.getSnapshot();
  assert.equal(state.composeSchedule.preset, 'custom');
  assert.equal(state.composeSchedule.value, futureLocal);
  assert.equal(state.composeSchedule.error, '');
  assert.equal(await actions.confirmComposerSchedule(), true);
  await tick();
  state = ui.getSnapshot();

  assert.equal(state.composeOpen, false);
  assert.equal(state.pending.schedule, false);
  assert.equal(state.composeHint, null);
  assert.equal(T.getComposerDraft().draftId, '');
  assert.equal(state.toast.message, dict['compose.scheduled']);

  const scheduleIndex = calls.findIndex((call) => call.href.endsWith('/api/scheduled/schedule'));
  const scheduleCall = calls[scheduleIndex];
  assert.ok(scheduleCall);
  assert.equal(scheduleCall.method, 'POST');
  assert.deepEqual(scheduleCall.body, { draftId: 'draft-1', sendAt: expectedSendAt });
  const saveCalls = calls.map((call, index) => ({ call, index })).filter(({ call }) => call.href.endsWith('/api/drafts/save'));
  const uploadCalls = calls.map((call, index) => ({ call, index })).filter(({ call }) => call.href.includes('/api/drafts/upload'));
  assert.ok(saveCalls.length >= 2);
  assert.ok(uploadCalls.length === 1);
  assert.ok(uploadCalls[0].index < scheduleIndex);
  assert.ok(saveCalls.at(-1).index < scheduleIndex);
  const lastSave = saveCalls.at(-1).call;
  assert.equal(lastSave.body.id, 'draft-1');
  assert.deepEqual(lastSave.body.to, ['alice@example.com']);
  assert.deepEqual(lastSave.body.cc, []);
  assert.deepEqual(lastSave.body.bcc, ['bob@example.com']);
  assert.equal(lastSave.body.subject, 'Later');
  assert.equal(lastSave.body.text, 'Body');
  assert.equal(lastSave.body.html, '');
  assert.ok(calls.some((call) => call.href.endsWith('/api/scheduled') && call.method === 'GET'));
  assert.ok(calls.some((call) => call.href.endsWith('/api/drafts') && call.method === 'GET'));
});

test('composer scheduling validates recipients and the chosen time, and keeps the draft on failure', async () => {
  const calls = [];
  let scheduleFails = true;
  let draft = null;
  const fetch = async (url, options = {}) => {
    const href = String(url);
    const method = options.method || 'GET';
    let body = null;
    if (typeof options.body === 'string') body = JSON.parse(options.body);
    calls.push({ href, method, body });
    if (href.endsWith('/api/drafts/save')) {
      draft = { id: body.id || 'draft-1', accountId: 'a1', to: body.to || [], cc: body.cc || [], bcc: body.bcc || [], subject: body.subject || '', text: body.text || '', html: body.html || '', attachments: [], inReplyTo: body.inReplyTo || '', references: body.references || [] };
      return json({ ok: true, draft });
    }
    if (href.endsWith('/api/scheduled/schedule')) {
      if (scheduleFails) return json({ ok: false, error: { code: 'INTERNAL', message: 'disk full' } }, { ok: false, status: 500 });
      return json({ ok: true, entry: { ...draft, id: 'sched-9', sendAt: body.sendAt, status: 'scheduled', error: '' } });
    }
    if (href.endsWith('/api/scheduled')) return json({ ok: true, entries: [] });
    if (href.endsWith('/api/drafts')) return json({ ok: true, drafts: [] });
    throw new Error(`unexpected request ${method} ${href}`);
  };
  const { plugin } = loadPlugin('en', { fetch });
  const T = plugin.__test;
  const { actions, ui } = T;
  const dict = T.dictionaries.en;

  actions.openComposer({ subject: 'No recipient', text: 'Body', mode: 'text' });
  assert.equal(actions.scheduleComposerMessage(), true);
  let state = ui.getSnapshot();
  assert.equal(state.composeSchedule.open, true);
  const noRecipientTime = T.localDateTimeValue(new Date(Date.now() + 2 * 60 * 60 * 1000));
  actions.setComposeScheduleValue(noRecipientTime);
  assert.equal(await actions.confirmComposerSchedule(), false);
  state = ui.getSnapshot();
  assert.equal(state.composeOpen, true);
  assert.equal(state.composeNotice.message, dict['compose.needRecipient']);
  assert.equal(state.toast.message, dict['compose.needRecipient']);
  assert.equal(calls.length, 0);
  actions.setComposeScheduleValue(noRecipientTime);

  actions.openComposer({ to: 'alice@example.com', subject: 'Retry me', text: 'Body', mode: 'text' });
  assert.equal(actions.scheduleComposerMessage(), true);
  state = ui.getSnapshot();
  assert.ok(state.composeSchedule.open);
  const tooSoon = T.localDateTimeValue(new Date(Date.now() + 5000));
  actions.setComposeScheduleValue(tooSoon);
  state = ui.getSnapshot();
  assert.equal(state.composeSchedule.error, dict['scheduled.tooSoon']);
  assert.equal(state.composeSchedule.open, true, 'an invalid time keeps the popover open');
  assert.equal(await actions.confirmComposerSchedule(), false);
  state = ui.getSnapshot();
  assert.ok(state.composeSchedule.open, 'an invalid time keeps the popover open after confirming');
  assert.equal(state.composeSchedule.error, dict['scheduled.tooSoon']);
  assert.equal(calls.some((call) => call.href.endsWith('/api/drafts/save')), false, 'no draft is saved before the time is valid');

  const futureLocal = T.localDateTimeValue(new Date(Date.now() + 2 * 60 * 60 * 1000));
  actions.setComposeScheduleValue(futureLocal);
  assert.equal(await actions.confirmComposerSchedule(), false);
  await tick();
  state = ui.getSnapshot();
  assert.equal(state.composeOpen, true, 'a failed schedule keeps the composer open');
  assert.equal(state.pending.schedule, false);
  assert.equal(T.getComposerDraft().draftId, 'draft-1');
  assert.equal(T.getComposerDraft().subject, 'Retry me');
  assert.equal(state.composeHint, T.t('compose.scheduleFailed', { message: dict['error.INTERNAL'] }));
  assert.equal(state.composeNotice.kind, 'error');
  assert.equal(state.composeNotice.message, T.t('compose.scheduleFailed', { message: dict['error.INTERNAL'] }));
  assert.equal(state.toast.message, T.t('compose.scheduleFailed', { message: dict['error.INTERNAL'] }));
  assert.equal(state.toast.error, true);
  const failedCall = calls.find((call) => call.href.endsWith('/api/scheduled/schedule'));
  assert.deepEqual(failedCall.body, { draftId: 'draft-1', sendAt: new Date(futureLocal).toISOString() });

  scheduleFails = false;
  assert.equal(actions.scheduleComposerMessage(), true);
  state = ui.getSnapshot();
  const retryLocal = T.localDateTimeValue(new Date(Date.now() + 3 * 60 * 60 * 1000));
  actions.setComposeScheduleValue(retryLocal);
  assert.equal(await actions.confirmComposerSchedule(), true);
  await tick();
  state = ui.getSnapshot();
  assert.equal(state.composeOpen, false);
  const scheduleCalls = calls.filter((call) => call.href.endsWith('/api/scheduled/schedule'));
  assert.equal(scheduleCalls.length, 2);
  assert.deepEqual(scheduleCalls[1].body, { draftId: 'draft-1', sendAt: new Date(retryLocal).toISOString() });
});

test('scheduling waits for in-flight uploads and is blocked by a failed attachment upload', async () => {
  const calls = [];
  let draft = null;
  let releaseUpload;
  const uploadGate = new Promise((resolve) => {
    releaseUpload = resolve;
  });
  let uploadAttempts = 0;
  let failUploads = false;
  const fetch = async (url, options = {}) => {
    const href = String(url);
    const method = options.method || 'GET';
    let body = null;
    if (typeof options.body === 'string') body = JSON.parse(options.body);
    calls.push({ href, method, body });
    if (href.endsWith('/api/drafts/save')) {
      draft = { id: body.id || 'draft-1', accountId: body.accountId || 'a1', to: body.to || [], cc: body.cc || [], bcc: body.bcc || [], subject: body.subject || '', text: body.text || '', html: body.html || '', attachments: draft?.attachments || [], inReplyTo: body.inReplyTo || '', references: body.references || [] };
      return json({ ok: true, draft });
    }
    if (href.includes('/api/drafts/upload')) {
      uploadAttempts += 1;
      if (uploadAttempts === 1) await uploadGate;
      if (failUploads) return json({ ok: false, error: { code: 'INTERNAL', message: 'boom' } }, { ok: false, status: 500 });
      const params = new URL(href).searchParams;
      const attachment = { id: `att-${uploadAttempts}`, name: params.get('name'), contentType: 'text/plain', size: 5 };
      draft.attachments = [...draft.attachments, attachment];
      return json({ ok: true, draft, attachment });
    }
    if (href.endsWith('/api/scheduled/schedule')) return json({ ok: true, entry: { id: 'sched-1', ...body, status: 'scheduled', error: '' } });
    if (href.endsWith('/api/scheduled')) return json({ ok: true, entries: [] });
    if (href.endsWith('/api/drafts')) return json({ ok: true, drafts: [] });
    throw new Error(`unexpected request ${method} ${href}`);
  };
  const { plugin } = loadPlugin('en', { fetch });
  const T = plugin.__test;
  const { actions, ui } = T;
  const dict = T.dictionaries.en;

  actions.openComposer({ to: 'alice@example.com', subject: 'Wait', text: 'Body', mode: 'text' });
  const adding = actions.addComposerAttachments([{ name: 'slow.txt', size: 5, type: 'text/plain' }]);
  await tick(20);
  assert.ok(calls.some((call) => call.href.includes('/api/drafts/upload')), 'the upload has started');
  assert.equal(calls.some((call) => call.href.endsWith('/api/scheduled/schedule')), false);

  assert.equal(actions.scheduleComposerMessage(), true);
  let state = ui.getSnapshot();
  assert.ok(state.composeSchedule.open);
  const futureLocal = T.localDateTimeValue(new Date(Date.now() + 2 * 60 * 60 * 1000));
  actions.setComposeScheduleValue(futureLocal);
  const pending = actions.confirmComposerSchedule();
  await tick(20);
  // The schedule request waits for the still-running upload.
  assert.equal(calls.some((call) => call.href.endsWith('/api/scheduled/schedule')), false);
  assert.equal(ui.getSnapshot().pending.schedule, true);
  releaseUpload();
  await adding;
  assert.equal(await pending, true);
  await tick();
  state = ui.getSnapshot();
  assert.equal(state.composeOpen, false);
  const scheduleIndex = calls.findIndex((call) => call.href.endsWith('/api/scheduled/schedule'));
  const uploadIndex = calls.findIndex((call) => call.href.includes('/api/drafts/upload'));
  assert.ok(uploadIndex >= 0 && uploadIndex < scheduleIndex);
  const schedulesBefore = calls.filter((call) => call.href.endsWith('/api/scheduled/schedule')).length;
  assert.equal(schedulesBefore, 1);

  // A failed upload blocks scheduling; the draft stays open and nothing is scheduled.
  failUploads = true;
  actions.openComposer({ to: 'alice@example.com', subject: 'Blocked', text: 'Body', mode: 'text' });
  await actions.addComposerAttachments([{ name: 'bad.txt', size: 5, type: 'text/plain' }]);
  state = ui.getSnapshot();
  assert.equal(state.composeUploads.length, 1);
  assert.equal(state.composeUploads[0].status, 'failed');
  assert.equal(actions.scheduleComposerMessage(), true);
  state = ui.getSnapshot();
  assert.ok(state.composeSchedule.open);
  actions.setComposeScheduleValue(T.localDateTimeValue(new Date(Date.now() + 2 * 60 * 60 * 1000)));
  assert.equal(await actions.confirmComposerSchedule(), false);
  await tick();
  state = ui.getSnapshot();
  assert.equal(state.composeOpen, true);
  assert.equal(state.pending.schedule, false);
  assert.equal(state.composeHint, dict['compose.uploadBlocked']);
  assert.equal(state.composeNotice.message, dict['compose.uploadBlocked']);
  assert.equal(state.toast.message, dict['compose.uploadBlocked']);
  assert.equal(calls.filter((call) => call.href.endsWith('/api/scheduled/schedule')).length, 1);
});

test('composer schedule popover, icon button and P3 source wiring', () => {
  const { plugin } = loadPlugin('en');
  const T = plugin.__test;
  const dict = T.dictionaries.en;
  T.actions.openComposer({ to: 'alice@example.com', subject: 'Hi', text: 'Body', mode: 'text' });
  let tree = T.Composer({ state: T.getState() });
  const scheduleButton = findTreeNode(
    tree,
    (node) => node.type === 'button' && node.props?.title === dict['compose.scheduleButton'],
  );
  assert.ok(scheduleButton);
  assert.ok(String(scheduleButton.props.className).includes('cfoot-schedule'));
  assert.equal(scheduleButton.props.disabled, false);
  // The schedule button is icon-only and has no text label.
  assert.equal(scheduleButton.children.some((child) => typeof child === 'string'), false);
  assert.equal(scheduleButton.props['aria-label'], dict['compose.scheduleButton']);
  const sendButton = findTreeNode(
    tree,
    (node) => node.type === 'button' && String(node.props?.className || '').includes('composer-send'),
  );
  assert.ok(sendButton);
  assert.ok(JSON.stringify(sendButton.children).includes(dict['compose.send']));
  assert.ok(sendButton.props.title.includes(dict['compose.shortcutSendHint']));
  const infoButton = findTreeNode(tree, (node) => node.type === 'button' && node.props?.className === 'iconbtn cfoot-info');
  assert.ok(infoButton);
  assert.equal(infoButton.props.title, dict['compose.footerInfo']);
  assert.ok(JSON.stringify(tree).includes(dict['compose.footerInfo']));
  const saveButton = findTreeNode(tree, (node) => node.type === 'button' && String(node.props?.className || '').includes('cfoot-save'));
  assert.ok(saveButton);
  assert.ok(JSON.stringify(saveButton.children).includes(dict['compose.saveDraft']));
  const cancelButton = findTreeNode(tree, (node) => node.type === 'button' && String(node.props?.className || '').includes('cfoot-cancel'));
  assert.ok(cancelButton);
  const footer = findTreeNode(tree, (node) => node.props?.className === 'cfoot');
  assert.ok(footer);
  const footerLabels = footer.children.map((child) => JSON.stringify(child));
  assert.ok(footerLabels[0].includes('cfoot-main'));
  assert.ok(footerLabels.at(-1).includes('cfoot-aux'));
  assert.ok(footerLabels[0].indexOf(dict['compose.send']) >= 0);
  assert.ok(footerLabels.at(-1).indexOf(dict['compose.saveDraft']) >= 0);
  assert.ok(footerLabels.at(-1).indexOf(dict['compose.cancel']) >= 0);

  // Opening the popover renders all presets, a datetime-local field, timezone/range notes and inline validation.
  assert.equal(T.actions.openComposeSchedule(), true);
  tree = T.Composer({ state: T.getState() });
  assert.ok(findTreeNode(tree, (node) => node.type === T.ComposeSchedulePopover));
  const popover = T.ComposeSchedulePopover({ state: T.getState() });
  assert.ok(popover);
  const presetText = JSON.stringify(popover);
  for (const key of ['compose.schedulePreset10m', 'compose.schedulePreset1h', 'compose.schedulePresetTomorrow', 'compose.scheduleCustom', 'compose.scheduleRangeHint']) {
    assert.ok(presetText.includes(dict[key]), `popover missing ${key}`);
  }
  assert.ok(presetText.includes(dict['compose.scheduleTimezone'].split('{zone}')[0]), 'popover missing the local timezone note');
  const dateInput = findTreeNode(popover, (node) => node.type === 'input' && node.props?.type === 'datetime-local');
  assert.ok(dateInput);
  const confirmButton = findTreeNode(popover, (node) => node.type === 'button' && String(node.props?.className || '').includes('schedule-confirm'));
  assert.ok(confirmButton);
  assert.equal(confirmButton.props.disabled, false);
  const tooSoon = T.localDateTimeValue(new Date(Date.now() + 5000));
  T.actions.setComposeScheduleValue(tooSoon);
  let after = T.ComposeSchedulePopover({ state: T.getState() });
  const errorNode = findTreeNode(after, (node) => node.props?.className === 'schedule-error');
  assert.ok(errorNode);
  assert.equal(errorNode.children[0], dict['scheduled.tooSoon']);
  const blockedConfirm = findTreeNode(after, (node) => node.type === 'button' && String(node.props?.className || '').includes('schedule-confirm'));
  assert.equal(blockedConfirm.props.disabled, true);
  T.actions.closeComposeSchedule({ restoreFocus: false });
  assert.equal(T.getState().composeSchedule.open, false);

  const busyState = { ...T.getState(), pending: { ...T.getState().pending, schedule: true } };
  const busyTree = T.Composer({ state: busyState });
  const busySchedule = findTreeNode(
    busyTree,
    (node) => node.type === 'button' && node.props?.title === dict['compose.scheduleButton'],
  );
  assert.ok(busySchedule);
  assert.equal(busySchedule.props.disabled, true);
  const busySend = findTreeNode(
    busyTree,
    (node) => node.type === 'button' && String(node.props?.className || '').includes('composer-send'),
  );
  assert.ok(busySend);
  assert.equal(busySend.props.disabled, true);
  T.actions.discardComposerAndClose();

  // Dialog still supports datetime-local for the Scheduled view's reschedule dialog.
  T.actions.openDialog({ title: 'Pick', input: '2026-01-02T03:04', inputType: 'datetime-local' });
  let dialogTree = T.Dialog({ state: T.getState() });
  let input = findTreeNode(dialogTree, (node) => node.type === 'input');
  assert.equal(input.props.type, 'datetime-local');
  assert.equal(input.props.value, '2026-01-02T03:04');
  T.actions.cancelDialog();
  T.actions.openDialog({ title: 'Text', input: 'abc' });
  dialogTree = T.Dialog({ state: T.getState() });
  input = findTreeNode(dialogTree, (node) => node.type === 'input');
  assert.equal(input.props.type, 'text');
  T.actions.cancelDialog();

  const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8');
  assert.ok(source.includes("api('scheduled')"));
  assert.ok(source.includes("api('scheduled/schedule'"));
  assert.ok(source.includes("api('scheduled/cancel'"));
  assert.ok(source.includes("api('scheduled/reschedule'"));
  assert.ok(source.includes("inputType: 'datetime-local'"));
  assert.ok(source.includes('new Date(schedule.value).toISOString()'));
  assert.ok(source.includes("type: dialog.inputType || 'text'"));
  assert.equal((source.match(/dangerouslySetInnerHTML/g) || []).length, 1);
  assert.match(source, /dangerouslySetInnerHTML:\s*\{\s*__html:\s*sanitizeHtml\(message\.body\)\s*\}/);
  assert.doesNotMatch(source, /window\.(?:alert|confirm|prompt)\b/);
  assert.doesNotMatch(source, /\b(?:alert|confirm|prompt)\s*\(/);
  assert.doesNotMatch(source, /\bh\(\s*['"]select['"]/);
  assert.doesNotMatch(source, /createElement\(\s*['"]select['"]/);
  assert.doesNotMatch(source, /position:\s*['"]fixed['"]/);
});
