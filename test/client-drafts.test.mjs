// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin
// Modified 2026-12-21: P2 coverage for local drafts, composer attachments/Bcc, save/send flow and reply all.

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
  return {
    ok,
    status,
    json: async () => payload,
  };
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

function draftSummary(overrides = {}) {
  return {
    id: 'd1',
    accountId: 'a1',
    to: ['alice@example.com'],
    cc: [],
    bcc: [],
    subject: 'Quarterly report',
    preview: 'Please find the numbers attached',
    attachments: [{ id: 'att1', name: 'report.pdf', contentType: 'application/pdf', size: 2048 }],
    createdAt: '2026-01-01T08:00:00.000Z',
    updatedAt: '2026-01-02T09:30:00.000Z',
    ...overrides,
  };
}

function draftFull(overrides = {}) {
  return {
    id: 'd1',
    accountId: 'a1',
    to: ['alice@example.com'],
    cc: ['bob@example.com'],
    bcc: ['carol@example.com'],
    subject: 'Quarterly report',
    text: 'Hello team',
    html: '',
    attachments: [{ id: 'att1', name: 'report.pdf', contentType: 'application/pdf', size: 2048 }],
    inReplyTo: '',
    references: [],
    createdAt: '2026-01-01T08:00:00.000Z',
    updatedAt: '2026-01-02T09:30:00.000Z',
    ...overrides,
  };
}

test('reply-all recipients exclude own addresses and duplicates, and replies thread via messageId', () => {
  const { plugin } = loadPlugin('en');
  const T = plugin.__test;
  const message = {
    from: { name: 'Alice', email: 'alice@example.com' },
    to: [
      { name: 'Me', email: 'me@example.com' },
      { name: 'Bob', email: 'bob@example.com' },
    ],
    cc: [
      { name: 'Bob again', email: 'BOB@example.com' },
      { name: 'Carol', email: 'carol@example.com' },
      { name: 'Me too', email: 'ME@example.com' },
    ],
    messageId: '<m1@example.com>',
  };
  const plan = T.replyAllRecipients(message, ['me@example.com', 'other@example.com']);
  assert.deepEqual({ to: plan.to, cc: plan.cc }, {
    to: 'alice@example.com',
    cc: 'bob@example.com, carol@example.com',
  });

  // Reading from Sent: the sender is the user, so it becomes Cc-less Cc recipients only.
  const ownPlan = T.replyAllRecipients(
    {
      from: { email: 'me@example.com' },
      to: [{ email: 'alice@example.com' }, { email: 'me@example.com' }],
      cc: [{ email: 'bob@example.com' }],
    },
    ['ME@example.com'],
  );
  assert.deepEqual({ to: ownPlan.to, cc: ownPlan.cc }, {
    to: '',
    cc: 'alice@example.com, bob@example.com',
  });

  const threading = T.replyThreading(message);
  assert.equal(threading.inReplyTo, '<m1@example.com>');
  assert.deepEqual(Array.from(threading.references), ['<m1@example.com>']);
  const existing = T.replyThreading({ messageId: '<m2@example.com>', references: ['<m1@example.com>', '<m2@example.com>'] });
  assert.deepEqual(Array.from(existing.references), ['<m1@example.com>', '<m2@example.com>']);
  const missing = T.replyThreading({ messageId: '' });
  assert.equal(missing.inReplyTo, '');
  assert.deepEqual(Array.from(missing.references), []);
});

test('local drafts state loads, opens a draft in the composer and deletes with in-app confirmation', async () => {
  const calls = [];
  let summaries = [draftSummary()];
  const server = { drafts: summaries };
  const fetch = async (url, options = {}) => {
    const href = String(url);
    const method = options.method || 'GET';
    const body = options.body ? JSON.parse(options.body) : null;
    calls.push({ href, method, body });
    if (href.endsWith('/api/drafts')) return json({ ok: true, drafts: server.drafts });
    if (href.includes('/api/draft?id=d1')) return json({ ok: true, draft: draftFull() });
    if (href.endsWith('/api/drafts/delete')) {
      server.drafts = server.drafts.filter((entry) => entry.id !== body.id);
      return json({ ok: true, removed: true });
    }
    throw new Error(`unexpected request ${method} ${href}`);
  };

  const { plugin } = loadPlugin('en', { fetch });
  const { actions, ui } = plugin.__test;

  assert.equal(await actions.loadDrafts(), true);
  let state = ui.getSnapshot();
  assert.equal(state.drafts.loaded, true);
  assert.equal(state.drafts.loading, false);
  assert.equal(state.drafts.error, null);
  assert.equal(state.drafts.items.length, 1);
  assert.equal(state.drafts.items[0].subject, 'Quarterly report');
  assert.ok(calls.some((call) => call.href.endsWith('/api/drafts') && call.method === 'GET'));

  actions.openDraftsView();
  await new Promise((resolve) => setTimeout(resolve, 0));
  state = ui.getSnapshot();
  assert.equal(state.view, 'drafts');

  await actions.openDraftForEdit('d1');
  state = ui.getSnapshot();
  assert.equal(state.composeOpen, true);
  assert.equal(state.composeMode, 'text');
  let draft = plugin.__test.getComposerDraft();
  assert.equal(draft.draftId, 'd1');
  assert.equal(draft.accountId, 'a1');
  assert.equal(draft.to, 'alice@example.com');
  assert.equal(draft.cc, 'bob@example.com');
  assert.equal(draft.bcc, 'carol@example.com');
  assert.equal(draft.subject, 'Quarterly report');
  assert.equal(draft.text, 'Hello team');
  assert.equal(draft.attachments.length, 1);
  assert.equal(draft.attachments[0].name, 'report.pdf');
  assert.ok(calls.some((call) => call.href.includes('/api/draft?id=d1') && call.method === 'GET'));

  // Deleting the draft that is open clears the server binding but keeps the composer text.
  const deleting = actions.deleteDraftById('d1');
  state = ui.getSnapshot();
  assert.ok(state.dialog);
  assert.equal(state.dialog.title, plugin.__test.dictionaries.en['drafts.deleteTitle']);
  assert.equal(state.dialog.confirm, plugin.__test.dictionaries.en['drafts.delete']);
  actions.confirmDialog();
  assert.equal(await deleting, true);
  state = ui.getSnapshot();
  assert.equal(state.composeOpen, true);
  draft = plugin.__test.getComposerDraft();
  assert.equal(draft.draftId, '');
  assert.equal(draft.attachments.length, 0);
  assert.equal(draft.subject, 'Quarterly report');
  assert.equal(state.drafts.items.length, 0);
  const deleteCall = calls.find((call) => call.href.endsWith('/api/drafts/delete'));
  assert.deepEqual(deleteCall.body, { id: 'd1' });
  actions.discardComposerAndClose();
  assert.equal(ui.getSnapshot().composeOpen, false);
});

test('a saved HTML draft opens in HTML mode with its attachments and threading fields', async () => {
  const fetch = async (url) => {
    const href = String(url);
    if (href.includes('/api/draft?id=d2')) {
      return json({
        ok: true,
        draft: draftFull({
          id: 'd2',
          subject: 'Rich draft',
          text: 'Hi',
          html: '<p>Hi</p>',
          inReplyTo: '<parent@example.com>',
          references: ['<root@example.com>', '<parent@example.com>'],
        }),
      });
    }
    throw new Error(`unexpected request ${href}`);
  };
  const { plugin } = loadPlugin('en', { fetch });
  const { actions, ui } = plugin.__test;
  await actions.openDraftForEdit('d2');
  const state = ui.getSnapshot();
  assert.equal(state.composeOpen, true);
  assert.equal(state.composeMode, 'html');
  const draft = plugin.__test.getComposerDraft();
  assert.equal(draft.draftId, 'd2');
  assert.equal(draft.html, '<p>Hi</p>');
  assert.equal(draft.inReplyTo, '<parent@example.com>');
  assert.deepEqual(Array.from(draft.references), ['<root@example.com>', '<parent@example.com>']);
});

test('save draft and send persist fields through the drafts API, upload pending files and refresh', async () => {
  const calls = [];
  let draft = null;
  let attachmentSeq = 0;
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
    if (href.endsWith('/api/drafts/send')) {
      return json({ ok: true, accepted: 1, messageId: '<sent@example.com>', draftId: body.id });
    }
    if (href.endsWith('/api/drafts')) return json({ ok: true, drafts: draft ? [draft] : [] });
    throw new Error(`unexpected request ${method} ${href}`);
  };

  const { plugin } = loadPlugin('en', { fetch });
  const { actions, ui } = plugin.__test;
  const dict = plugin.__test.dictionaries.en;
  ui.set((prev) => ({
    ...prev,
    activeId: 'a1',
    account: { id: 'a1', configured: true, email: 'me@example.com' },
    accounts: [{ id: 'a1', email: 'me@example.com' }],
  }));

  actions.openComposer({
    to: 'alice@example.com, bob@example.com',
    cc: 'carol@example.com',
    bcc: 'dave@example.com',
    subject: '  Hello  ',
    text: 'Body text',
    mode: 'text',
  });
  await actions.addComposerAttachments([
    { name: 'report.pdf', size: 2048, type: 'application/pdf', file: true },
    { name: 'notes.txt', size: 128, type: 'text/plain', file: true },
  ]);
  let state = ui.getSnapshot();
  assert.equal(state.composeUploads.length, 0);
  const composer = plugin.__test.getComposerDraft();
  assert.equal(composer.draftId, 'draft-1');
  assert.equal(composer.attachments.length, 2);

  const firstSave = calls.find((call) => call.href.endsWith('/api/drafts/save'));
  assert.deepEqual(firstSave.body, {
    to: ['alice@example.com', 'bob@example.com'],
    cc: ['carol@example.com'],
    bcc: ['dave@example.com'],
    subject: 'Hello',
    text: 'Body text',
    html: '',
    separate: false,
    accountId: 'a1',
  });
  const uploads = calls.filter((call) => call.href.includes('/api/drafts/upload'));
  assert.equal(uploads.length, 2);
  const firstUpload = new URL(uploads[0].href);
  assert.equal(firstUpload.searchParams.get('id'), 'draft-1');
  assert.equal(firstUpload.searchParams.get('name'), 'report.pdf');
  assert.equal(uploads[0].method, 'POST');
  assert.equal(uploads[0].headers['content-type'], 'application/pdf');
  assert.equal(uploads[0].rawBody.file, true);

  await actions.sendMessage();
  state = ui.getSnapshot();
  const saveBeforeSend = calls.filter((call) => call.href.endsWith('/api/drafts/save')).at(-1);
  assert.equal(saveBeforeSend.body.id, 'draft-1');
  assert.deepEqual(saveBeforeSend.body.to, ['alice@example.com', 'bob@example.com']);
  const sendCall = calls.find((call) => call.href.endsWith('/api/drafts/send'));
  assert.ok(sendCall);
  assert.deepEqual(sendCall.body, { id: 'draft-1' });
  assert.equal(calls.some((call) => call.href.endsWith('/api/send')), false);
  assert.equal(state.composeOpen, false);
  assert.equal(state.pending.send, false);
  assert.equal(plugin.__test.getComposerDraft().to, '');
  assert.equal(plugin.__test.getComposerDraft().draftId, '');
  assert.equal(state.toast.message, dict['compose.sent']);
  assert.ok(calls.some((call) => call.href.endsWith('/api/drafts') && call.method === 'GET'));
});

test('save draft keeps the composer open, records the draft id and reports save failures', async () => {
  const calls = [];
  let failSave = false;
  const fetch = async (url, options = {}) => {
    const href = String(url);
    if (href.endsWith('/api/drafts/save')) {
      const body = JSON.parse(options.body);
      calls.push(body);
      if (failSave) return json({ ok: false, error: { code: 'INTERNAL', message: 'disk full' } }, { ok: false, status: 500 });
      return json({ ok: true, draft: draftFull({ id: body.id || 'draft-9', to: body.to || [], cc: body.cc || [], bcc: body.bcc || [] }) });
    }
    throw new Error(`unexpected request ${href}`);
  };
  const { plugin } = loadPlugin('en', { fetch });
  const { actions, ui } = plugin.__test;
  const dict = plugin.__test.dictionaries.en;

  actions.openComposer({ subject: 'Unsent' });
  const id = await actions.saveComposerDraft();
  assert.equal(id, 'draft-9');
  let state = ui.getSnapshot();
  assert.equal(state.composeOpen, true);
  assert.equal(state.composeHint, dict['compose.draftSaved']);
  assert.equal(state.toast.message, dict['compose.draftSaved']);
  assert.equal(plugin.__test.getComposerDraft().draftId, 'draft-9');

  failSave = true;
  await assert.rejects(() => actions.saveComposerDraft());
  state = ui.getSnapshot();
  assert.equal(state.composeOpen, true);
  assert.equal(state.pending.save, false);
  assert.equal(state.composeHint, plugin.__test.t('compose.saveDraftFailed', { message: dict['error.INTERNAL'] }));
  assert.equal(plugin.__test.getComposerDraft().subject, 'Unsent');
});

test('a failed send keeps the draft, while a failed upload blocks sending until retried', async () => {
  const calls = [];
  let draft = null;
  let uploadFails = true;
  let sendFails = true;
  let attachmentSeq = 0;
  const fetch = async (url, options = {}) => {
    const href = String(url);
    let body = null;
    if (typeof options.body === 'string') body = JSON.parse(options.body);
    calls.push({ href, body });
    if (href.endsWith('/api/drafts/save')) {
      draft = {
        id: body.id || 'draft-2',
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
      if (uploadFails) return json({ ok: false, error: { code: 'INTERNAL', message: 'boom' } }, { ok: false, status: 500 });
      const params = new URL(href).searchParams;
      const attachment = { id: `att-${++attachmentSeq}`, name: params.get('name'), contentType: 'application/octet-stream', size: 10 };
      draft.attachments = [...draft.attachments, attachment];
      return json({ ok: true, draft, attachment });
    }
    if (href.endsWith('/api/drafts/send')) {
      if (sendFails) return json({ ok: false, error: { code: 'SMTP_ERROR', message: 'relay down' } }, { ok: false, status: 502 });
      return json({ ok: true, accepted: 1, messageId: '', draftId: body.id });
    }
    if (href.endsWith('/api/drafts')) return json({ ok: true, drafts: [] });
    throw new Error(`unexpected request ${href}`);
  };

  const { plugin } = loadPlugin('en', { fetch });
  const { actions, ui } = plugin.__test;
  const dict = plugin.__test.dictionaries.en;

  actions.openComposer({ to: 'alice@example.com', subject: 'Report', text: 'Hello', mode: 'text' });
  await actions.addComposerAttachments([{ name: 'data.bin', size: 10, type: 'application/octet-stream' }]);
  let state = ui.getSnapshot();
  assert.equal(state.composeUploads.length, 1);
  assert.equal(state.composeUploads[0].status, 'failed');
  assert.equal(state.composeUploads[0].error, dict['error.INTERNAL']);
  assert.equal(state.composeHint, plugin.__test.t('compose.uploadSomeFailed', { count: 1 }));

  // Sending retries the failed upload; when it still fails, no send happens and the draft is kept.
  await actions.sendMessage();
  state = ui.getSnapshot();
  assert.equal(calls.some((call) => call.href.endsWith('/api/drafts/send')), false);
  assert.equal(state.composeOpen, true);
  assert.equal(state.pending.send, false);
  assert.equal(state.composeHint, dict['compose.uploadBlocked']);
  assert.equal(plugin.__test.getComposerDraft().draftId, 'draft-2');

  // Retrying the upload succeeds and lets the draft be sent.
  uploadFails = false;
  const key = state.composeUploads[0].key;
  await actions.retryComposerUpload(key);
  state = ui.getSnapshot();
  assert.equal(state.composeUploads.length, 0);
  assert.equal(plugin.__test.getComposerDraft().attachments.length, 1);
  assert.equal(state.composeHint, null);

  await actions.sendMessage();
  state = ui.getSnapshot();
  assert.equal(state.composeOpen, true, 'failed send keeps the composer open');
  assert.equal(state.pending.send, false);
  assert.equal(state.composeHint, plugin.__test.t('compose.sendFailed', { message: dict['error.SMTP_ERROR'] }));
  assert.equal(plugin.__test.getComposerDraft().draftId, 'draft-2');
  assert.equal(plugin.__test.getComposerDraft().subject, 'Report');

  sendFails = false;
  await actions.sendMessage();
  state = ui.getSnapshot();
  assert.equal(state.composeOpen, false);
  assert.equal(state.composeHint, null);
  assert.equal(plugin.__test.getComposerDraft().draftId, '');
  assert.equal(calls.some((call) => call.href.endsWith('/api/drafts/send') && call.body?.id === 'draft-2'), true);
});

test('attachment removal, size limits and the 20-attachment cap are enforced client-side', async () => {
  const calls = [];
  const attachments = [{ id: 'att1', name: 'report.pdf', contentType: 'application/pdf', size: 2048 }];
  const fetch = async (url, options = {}) => {
    const href = String(url);
    let body = null;
    if (typeof options.body === 'string') body = JSON.parse(options.body);
    calls.push({ href, body });
    if (href.endsWith('/api/drafts/attachment/remove')) {
      const remaining = attachments.filter((file) => file.id !== body.attachmentId);
      return json({ ok: true, draft: draftFull({ attachments: remaining }) });
    }
    throw new Error(`unexpected request ${href}`);
  };
  const { plugin } = loadPlugin('en', { fetch });
  const { actions, ui } = plugin.__test;
  const dict = plugin.__test.dictionaries.en;

  actions.openComposer({ draftId: 'd1', accountId: 'a1', attachments });
  const target = plugin.__test.getComposerDraft().attachments[0];
  await actions.removeComposerAttachment(target);
  assert.equal(plugin.__test.getComposerDraft().attachments.length, 0);
  const removeCall = calls.find((call) => call.href.endsWith('/api/drafts/attachment/remove'));
  assert.deepEqual(removeCall.body, { id: 'd1', attachmentId: 'att1' });

  actions.discardComposerAndClose();
  actions.openComposer({ to: 'alice@example.com', subject: 'Big' });
  const accepted = await actions.addComposerAttachments([
    { name: 'huge.bin', size: plugin.__test.MAX_DRAFT_ATTACHMENT_BYTES + 1, type: 'application/octet-stream' },
  ]);
  assert.deepEqual(Array.from(accepted), []);
  let state = ui.getSnapshot();
  assert.equal(state.composeUploads.length, 0);
  assert.equal(state.toast.message, dict['compose.attachmentTooLarge']);
  assert.equal(state.toast.error, true);

  actions.discardComposerAndClose();
  actions.openComposer({
    to: 'alice@example.com',
    subject: 'Full',
    attachments: Array.from({ length: plugin.__test.MAX_DRAFT_ATTACHMENTS }, (_, index) => ({
      id: `att-${index}`,
      name: `file-${index}.txt`,
      contentType: 'text/plain',
      size: 10,
    })),
  });
  const capped = await actions.addComposerAttachments([{ name: 'extra.txt', size: 10, type: 'text/plain' }]);
  assert.deepEqual(Array.from(capped), []);
  state = ui.getSnapshot();
  assert.equal(state.composeUploads.length, 0);
  assert.equal(state.toast.message, plugin.__test.t('compose.tooManyAttachments', { max: plugin.__test.MAX_DRAFT_ATTACHMENTS }));
  assert.equal(calls.some((call) => call.href.includes('/api/drafts/upload')), false);
});

test('composer markup exposes Bcc, attachment picker, saved drafts and failed-upload states', () => {
  const { plugin } = loadPlugin('en');
  const T = plugin.__test;
  const dict = T.dictionaries.en;
  T.actions.openComposer({
    draftId: 'd1',
    to: 'alice@example.com',
    cc: 'bob@example.com',
    bcc: 'carol@example.com',
    subject: 'Draft title',
    text: 'Draft body',
    attachments: [{ id: 'att1', name: 'report.pdf', contentType: 'application/pdf', size: 2048 }],
  });
  let state = T.getState();
  const tree = T.Composer({ state });
  assert.ok(findTreeNode(tree, (node) => node.props?.id === 'dsh-flash-mail-composer-title' && node.children.includes(dict['compose.editTitle'])));
  const recipientFields = findAllTreeNodes(tree, (node) => node.type === T.RecipientField);
  assert.deepEqual(recipientFields.map((node) => node.props.field), ['to', 'cc', 'bcc']);
  const bccField = recipientFields.find((node) => node.props.field === 'bcc');
  assert.equal(bccField.props.label, dict['compose.bcc']);
  assert.equal(bccField.props.hint, dict['compose.bccHint']);
  assert.equal(bccField.props.defaultValue, 'carol@example.com');

  const fileInput = findTreeNode(tree, (node) => node.type === 'input' && node.props?.type === 'file');
  assert.ok(fileInput);
  assert.equal(fileInput.props.multiple, true);
  assert.equal(typeof fileInput.props.onChange, 'function');
  const attachButton = findTreeNode(tree, (node) => node.type === 'button' && String(node.props?.className || '').includes('attach-pick'));
  assert.ok(attachButton);
  assert.ok(JSON.stringify(attachButton).includes(dict['compose.attachFiles']));
  assert.ok(JSON.stringify(tree).includes('report.pdf'));
  assert.ok(findTreeNode(tree, (node) => node.type === 'button' && node.props?.title === dict['compose.removeAttachment']));
  const saveButton = findTreeNode(tree, (node) => node.type === 'button' && JSON.stringify(node.children).includes(dict['compose.saveDraft']));
  assert.ok(saveButton);
  assert.ok(JSON.stringify(tree).includes(dict['compose.attachmentHint']));

  // A failed upload renders its error, Retry, Remove and blocks the send button while busy.
  state = {
    ...state,
    composeUploads: [{ key: 'upload-1', name: 'broken.bin', size: 10, type: 'application/octet-stream', status: 'failed', error: 'Network down' }],
  };
  const failedTree = T.Composer({ state });
  assert.ok(JSON.stringify(failedTree).includes('broken.bin'));
  assert.ok(JSON.stringify(failedTree).includes(T.t('compose.uploadFailed', { message: 'Network down' })));
  const retryButton = findTreeNode(failedTree, (node) => node.type === 'button' && JSON.stringify(node.children).includes(dict['list.retry']));
  assert.ok(retryButton);
});

test('the drafts view, left nav and reader reply-all markup are wired to their actions', () => {
  const { plugin } = loadPlugin('en');
  const T = plugin.__test;
  const dict = T.dictionaries.en;
  const base = T.getState();
  const summary = draftSummary();
  const state = {
    ...base,
    view: 'drafts',
    account: { configured: true, email: 'me@example.com', providerLabel: 'Gmail' },
    accounts: [{ id: 'a1', email: 'me@example.com' }],
    drafts: { loaded: true, loading: false, error: null, items: [summary], openingId: '', deletingId: '' },
  };

  const app = T.MailApp({ state });
  const workspace = app.children.find((child) => child && child.props?.className?.includes('workspace'));
  assert.ok(workspace);
  assert.match(workspace.props.className, /drafts-mode/);
  assert.ok(workspace.children.some((child) => child && child.type === T.DraftsView));
  assert.equal(workspace.children.some((child) => child && child.type === T.Reader), false);

  const folders = T.Folders({ state });
  const draftsNav = findTreeNode(folders, (node) => node.type === 'button' && JSON.stringify(node.children).includes(`"${dict['drafts.nav']}"`));
  assert.ok(draftsNav);
  assert.match(String(draftsNav.props.className), /\bon\b/);
  assert.equal(draftsNav.props['aria-current'], 'page');
  assert.ok(findTreeNode(folders, (node) => node.type === 'button' && JSON.stringify(node.children).includes(`"${dict['folders.drafts']}"`)));

  const view = T.DraftsView({ state });
  assert.ok(JSON.stringify(view).includes(dict['drafts.title']));
  assert.ok(JSON.stringify(view).includes(dict['drafts.total'].replace('{count}', '1')));
  const row = T.DraftRow({ draft: summary, deleting: false, opening: false });
  assert.ok(JSON.stringify(row).includes('Quarterly report'));
  assert.ok(JSON.stringify(row).includes('alice@example.com'));
  assert.ok(JSON.stringify(row).includes(dict['drafts.attachmentOne']));
  assert.ok(JSON.stringify(row).includes('Please find the numbers attached'));
  assert.ok(JSON.stringify(row).includes(T.t('drafts.updated', { time: T.formatDateTime(summary.updatedAt) })));
  assert.ok(findTreeNode(row, (node) => node.type === 'button' && node.props?.title === dict['drafts.open']));
  assert.ok(findTreeNode(row, (node) => node.type === 'button' && node.props?.title === dict['drafts.deleteTitle']));

  const empty = T.DraftsView({ state: { ...state, drafts: { ...state.drafts, items: [] } } });
  assert.ok(JSON.stringify(empty).includes(dict['drafts.emptyTitle']));
  const loading = T.DraftsView({ state: { ...state, drafts: { ...state.drafts, items: [], loading: true } } });
  assert.ok(JSON.stringify(loading).includes(dict['drafts.loading']));
  const failed = T.DraftsView({ state: { ...state, drafts: { ...state.drafts, items: [], error: { code: 'INTERNAL', message: 'x' } } } });
  assert.ok(JSON.stringify(failed).includes(dict['drafts.errorTitle']));
  assert.ok(findTreeNode(failed, (node) => node.type === 'button' && JSON.stringify(node.children).includes(dict['list.retry'])));

  // Drafts state is in the module-level store, so a fresh render still shows the drafts view.
  T.ui.set((prev) => ({ ...prev, view: 'drafts', drafts: { ...prev.drafts, loaded: true, items: [summary] } }));
  const panel = plugin.MailPanel();
  const shell = panel.children.find((child) => child && child.props?.className?.includes('mail-shell'));
  assert.ok(shell);
  const appTree = shell.children.find((child) => child && child.type === T.MailApp);
  assert.equal(appTree.props.state.view, 'drafts');
  assert.equal(appTree.props.state.drafts.items[0].subject, 'Quarterly report');
});

test('reply all composes the expected recipients, quote and inReplyTo, keeping reply and forward working', () => {
  const { plugin } = loadPlugin('en');
  const T = plugin.__test;
  const message = {
    id: 'm1',
    subject: 'Weekly sync',
    bodyType: 'text',
    body: 'Original body',
    from: { name: 'Alice', email: 'alice@example.com' },
    to: [{ name: 'Me', email: 'me@example.com' }, { name: 'Bob', email: 'bob@example.com' }],
    cc: [{ name: 'Carol', email: 'carol@example.com' }, { name: 'Me', email: 'me@example.com' }],
    messageId: '<m1@example.com>',
    receivedAt: '2026-01-02T09:30:00.000Z',
  };
  T.ui.set((prev) => ({
    ...prev,
    view: 'mail',
    folder: 'inbox',
    account: { configured: true, email: 'me@example.com' },
    accounts: [{ id: 'a1', email: 'me@example.com' }, { id: 'a2', email: 'other@example.com' }],
    selectedId: 'm1',
    message,
    reading: true,
  }));
  const state = T.getState();
  const reader = T.Reader({ state });
  const replyAllButtons = findAllTreeNodes(reader, (node) => node.type === 'button' && node.props?.title === T.dictionaries.en['reader.replyAll']);
  assert.equal(replyAllButtons.length, 1);
  assert.equal(replyAllButtons[0].props['aria-label'], T.dictionaries.en['reader.replyAll']);
  const footerReplyAll = findTreeNode(reader, (node) => node.type === 'button' && node.props?.className === 'btn' && JSON.stringify(node.children).includes(T.dictionaries.en['reader.replyAll']));
  assert.ok(footerReplyAll);

  replyAllButtons[0].props.onClick();
  let draft = T.getComposerDraft();
  assert.equal(T.getState().composeOpen, true);
  assert.equal(draft.to, 'alice@example.com');
  assert.equal(draft.cc, 'bob@example.com, carol@example.com');
  assert.equal(draft.subject, 'Re: Weekly sync');
  assert.equal(draft.inReplyTo, '<m1@example.com>');
  assert.deepEqual(Array.from(draft.references), ['<m1@example.com>']);
  assert.equal(plugin.__test.getState().composeMode, 'html');
  assert.equal(draft.text, '', 'the user body is stored separately from the quote');
  let quote = T.getComposerQuote();
  assert.equal(quote.kind, 'reply-all');
  assert.equal(quote.collapsed, false);
  assert.ok(quote.text.includes('Original body'));
  assert.ok(quote.text.includes('alice@example.com'));
  assert.ok(quote.html.includes('<blockquote>'));
  assert.ok(T.isComposerDirty());
  T.actions.discardComposerAndClose();

  const replyButton = findTreeNode(reader, (node) => node.type === 'button' && node.props?.title === T.dictionaries.en['reader.reply']);
  replyButton.props.onClick();
  draft = T.getComposerDraft();
  assert.equal(draft.to, 'alice@example.com');
  assert.equal(draft.cc, '');
  assert.equal(draft.inReplyTo, '<m1@example.com>');
  T.actions.discardComposerAndClose();

  const forwardButton = findTreeNode(reader, (node) => node.type === 'button' && node.props?.title === T.dictionaries.en['reader.forward']);
  forwardButton.props.onClick();
  draft = T.getComposerDraft();
  assert.equal(draft.to, '');
  assert.equal(draft.subject, 'Fwd: Weekly sync');
  assert.equal(draft.inReplyTo, '');
  assert.deepEqual(Array.from(draft.references), []);
  quote = T.getComposerQuote();
  assert.equal(quote.kind, 'forward');
  assert.ok(quote.text.includes('---------- Forwarded message ----------'));
  assert.ok(quote.text.includes('Original body'));
});

test('P2 client code is wired to the drafts endpoints and keeps the security constraints', () => {
  const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8');
  assert.ok(source.includes("api('drafts')"));
  assert.ok(source.includes('api(`draft?id=${encodeURIComponent(draftId)}`)'));
  assert.ok(source.includes("api('drafts/save'"));
  assert.ok(source.includes("api('drafts/delete'"));
  assert.ok(source.includes('api(`drafts/upload?${params}`'));
  assert.ok(source.includes("api('drafts/attachment/remove'"));
  assert.ok(source.includes("api('drafts/send'"));
  assert.equal(source.includes("api('send'"), false);
  assert.equal((source.match(/dangerouslySetInnerHTML/g) || []).length, 1);
  assert.match(source, /dangerouslySetInnerHTML:\s*\{\s*__html:\s*sanitizeHtml\(message\.body\)\s*\}/);
  assert.doesNotMatch(source, /window\.(?:alert|confirm|prompt)\b/);
  assert.doesNotMatch(source, /\b(?:alert|confirm|prompt)\s*\(/);
  assert.doesNotMatch(source, /\bh\(\s*['"]select['"]/);
  assert.doesNotMatch(source, /createElement\(\s*['"]select['"]/);
  assert.doesNotMatch(source, /position:\s*['"]fixed['"]/);
  assert.match(source, /multiple:\s*true/);
  // Filenames and recipients are rendered as text children, never through raw HTML.
  assert.doesNotMatch(source, /innerHTML\s*=\s*(?:file|entry|draft|attachment|message)\./);
});
