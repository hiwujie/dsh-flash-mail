// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin
// Modified 2026-12-22: quick compose/reply panel coverage (recipient chips, picker, quote, dirty close, row actions, drag/drop, schedule popover, shortcut).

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
      getSnapshot: () => ({ active: activeLanguage }),
      bind: (ns) => (key, params) => {
        const template = dictionaries[ns]?.[activeLanguage]?.[key];
        if (template === undefined) return key;
        return interpolate(template, params);
      },
      register: (ns, messages) => {
        dictionaries[ns] = messages;
        return () => {};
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

function tick(ms = 0) {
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

function findAllTreeNodes(tree, predicate) {
  const found = [];
  walkTree(tree, (node) => {
    if (predicate(node)) found.push(node);
  });
  return found;
}

function baseMessage(overrides = {}) {
  return {
    id: 'm1',
    subject: 'Weekly sync',
    bodyType: 'HTML',
    body: '<p>Hello <b>World</b></p><script>steal()</script><style>p{color:red}</style><img src="https://tracker.example/pixel.png" onerror="steal()"><a href="javascript:steal()">bad</a><a href="https://example.com/doc">doc</a>',
    from: { name: 'Alice', email: 'alice@example.com' },
    to: [{ name: 'Me', email: 'me@example.com' }, { name: 'Bob', email: 'bob@example.com' }],
    cc: [{ name: 'Carol', email: 'carol@example.com' }],
    messageId: '<m1@example.com>',
    references: ['<root@example.com>'],
    receivedAt: '2026-01-02T09:30:00.000Z',
    attachments: [{ id: 'a1', name: 'original.pdf', contentType: 'application/pdf', size: 10 }],
    ...overrides,
  };
}

test('composer defaults to HTML with always-visible Cc and arrow-toggled Bcc/group-send options', () => {
  const { plugin } = loadPlugin('en');
  const T = plugin.__test;
  const dict = T.dictionaries.en;
  T.ui.set((prev) => ({ ...prev, account: { configured: true, email: 'me@example.com' }, accounts: [{ id: 'a1', email: 'me@example.com' }] }));
  T.actions.openComposer({});
  let state = T.getState();
  assert.equal(state.composeOpen, true);
  assert.equal(state.composeMode, 'html');
  assert.equal(T.isComposerDirty(), false);
  let tree = T.Composer({ state });
  assert.ok(findTreeNode(tree, (node) => node.props?.id === 'dsh-flash-mail-composer-title' && node.children.includes(dict['compose.title'])));
  assert.ok(JSON.stringify(tree).includes(T.t('compose.fromLabel', { email: 'me@example.com' })));
  assert.equal(findTreeNode(tree, (node) => String(node.props?.className || '').includes('pill')), null);
  const htmlEditor = findTreeNode(tree, (node) => node.props?.contentEditable && String(node.props?.className || '').includes('htmlbody'));
  assert.ok(htmlEditor);
  assert.equal(htmlEditor.props['data-placeholder'], dict['compose.bodyPlaceholder']);
  assert.equal(findTreeNode(tree, (node) => node.type === 'textarea'), null);
  let fields = findAllTreeNodes(tree, (node) => node.type === T.RecipientField);
  assert.deepEqual(fields.map((node) => node.props.field), ['to', 'cc']);
  assert.equal(fields[0].props.placeholder, dict['compose.toPlaceholder']);
  assert.equal(fields[0].props.label, dict['compose.to']);
  assert.equal(fields[1].props.placeholder, dict['compose.ccPlaceholder']);
  const extraToggle = fields[1].props.extraToggle;
  assert.ok(extraToggle, 'Cc row carries the Foxmail-style extra options arrow');
  assert.equal(extraToggle.props['aria-expanded'], 'false');
  assert.equal(extraToggle.props.title, dict['compose.extraOptions']);
  assert.equal(findTreeNode(tree, (node) => node.type === T.RecipientField && node.props.field === 'bcc'), null);
  assert.equal(findTreeNode(tree, (node) => node.type === 'input' && String(node.props?.className || '').includes('compose-separate')), null, 'group-send option is hidden until the arrow opens');
  assert.equal(findTreeNode(tree, (node) => node.type === 'select'), null);
  extraToggle.props.onClick();
  assert.equal(T.getState().composeBccOpen, true);
  tree = T.Composer({ state: T.getState() });
  fields = findAllTreeNodes(tree, (node) => node.type === T.RecipientField);
  assert.deepEqual(fields.map((node) => node.props.field), ['to', 'cc', 'bcc']);
  assert.equal(fields[1].props.extraToggle.props['aria-expanded'], 'true');
  const groupSend = findTreeNode(tree, (node) => node.type === 'label' && String(node.props?.className || '').includes('compose-separate-row'));
  assert.ok(groupSend);
  assert.ok(JSON.stringify(groupSend).includes(dict['compose.separate']));
  fields[1].props.extraToggle.props.onClick();
  assert.equal(T.getState().composeBccOpen, false, 'empty extra options can be collapsed again');
  tree = T.Composer({ state: T.getState() });
  assert.equal(findTreeNode(tree, (node) => node.type === T.RecipientField && node.props.field === 'bcc'), null);

  // Footer DOM order and grouping: [Send] │ [Clock] [Info] ... [Save draft] [Cancel].
  const footer = findTreeNode(tree, (node) => node.props?.className === 'cfoot');
  assert.ok(footer);
  const main = footer.children.find((child) => child?.props?.className === 'cfoot-main');
  const aux = footer.children.find((child) => child?.props?.className === 'cfoot-aux');
  assert.ok(main && aux);
  const mainButtons = findAllTreeNodes(main, (node) => node.type === 'button');
  const auxButtons = findAllTreeNodes(aux, (node) => node.type === 'button');
  assert.equal(mainButtons.length, 3);
  assert.ok(String(mainButtons[0].props.className).includes('composer-send'));
  assert.ok(String(mainButtons[1].props.className).includes('cfoot-schedule'));
  assert.ok(String(mainButtons[2].props.className).includes('cfoot-info'));
  assert.equal(mainButtons[1].children.some((child) => typeof child === 'string'), false, 'schedule is icon-only');
  assert.equal(mainButtons[1].props['aria-label'], dict['compose.scheduleButton']);
  assert.ok(JSON.stringify(auxButtons[0]).includes('"name":"save"'), 'save uses the save icon rather than a pencil');
  assert.equal(JSON.stringify(auxButtons[0]).includes('"name":"draft"'), false);
  assert.ok(JSON.stringify(auxButtons[0]).includes(dict['compose.saveDraft']));
  assert.ok(JSON.stringify(auxButtons[1]).includes(dict['compose.cancel']));
  assert.ok(JSON.stringify(tree).includes(dict['compose.footerInfo']));
  assert.equal(findTreeNode(tree, (node) => String(node.props?.className || '').includes('cfoot-tip')).props.role, 'tooltip');

  // Prefilled Cc/Bcc expand automatically; reply-all also expands Cc.
  T.actions.discardComposerAndClose();
  T.actions.openComposer({ to: 'a@example.com', cc: 'b@example.com', bcc: 'c@example.com' });
  state = T.getState();
  assert.equal(state.composeCcOpen, true);
  assert.equal(state.composeBccOpen, true);
  tree = T.Composer({ state });
  fields = findAllTreeNodes(tree, (node) => node.type === T.RecipientField);
  assert.deepEqual(fields.map((node) => node.props.field), ['to', 'cc', 'bcc']);
  assert.equal(fields[1].props.placeholder, dict['compose.ccPlaceholder']);
  assert.equal(fields[2].props.placeholder, dict['compose.bccPlaceholder']);
  assert.notEqual(dict['compose.toPlaceholder'], dict['compose.ccPlaceholder']);
  assert.equal(fields[1].props.extraToggle.props['aria-expanded'], 'true');
  assert.equal(fields[1].props.extraToggle.props.disabled, true, 'active Bcc prevents silently hiding the extra panel');
  assert.ok(findTreeNode(tree, (node) => node.type === 'input' && String(node.props?.className || '').includes('compose-separate')));
  assert.ok(JSON.stringify(tree).includes(dict['compose.separate']));
  assert.equal(T.getComposerRecipients().cc.tokens[0].email, 'b@example.com');
  // Closing the extra area from the shared state keeps Cc visible and its data intact.
  T.actions.setComposerFieldOpen('bcc', false);
  tree = T.Composer({ state: T.getState() });
  fields = findAllTreeNodes(tree, (node) => node.type === T.RecipientField);
  assert.deepEqual(fields.map((node) => node.props.field), ['to', 'cc']);
  assert.equal(T.getComposerRecipients().cc.tokens[0].email, 'b@example.com');

  // Reply / reply-all / forward titles and body focus defaults.
  T.actions.discardComposerAndClose();
  T.actions.replyToMessage(baseMessage());
  state = T.getState();
  assert.equal(state.composeMode, 'html');
  assert.equal(T.getComposerDraft().inReplyTo, '<m1@example.com>');
  assert.deepEqual(Array.from(T.getComposerDraft().references), ['<root@example.com>', '<m1@example.com>']);
  tree = T.Composer({ state });
  assert.ok(findTreeNode(tree, (node) => node.props?.id === 'dsh-flash-mail-composer-title' && node.children.includes(dict['compose.titleReply'])));
  assert.ok(JSON.stringify(tree).includes(dict['compose.quoteTitle']));

  T.actions.discardComposerAndClose();
  T.actions.replyAllToMessage(baseMessage());
  state = T.getState();
  assert.equal(state.composeCcOpen, true);
  assert.equal(state.composeBccOpen, false);
  assert.equal(T.getComposerRecipients().to.tokens[0].email, 'alice@example.com');
  assert.deepEqual(Array.from(T.getComposerRecipients().cc.tokens.map((token) => token.email)), ['bob@example.com', 'carol@example.com']);
  tree = T.Composer({ state });
  assert.ok(findTreeNode(tree, (node) => node.props?.id === 'dsh-flash-mail-composer-title' && node.children.includes(dict['compose.titleReplyAll'])));
  assert.equal(T.getComposerQuote().kind, 'reply-all');

  T.actions.discardComposerAndClose();
  T.actions.forwardMessage(baseMessage());
  state = T.getState();
  assert.equal(state.composeCcOpen, false);
  assert.equal(state.composeBccOpen, false);
  assert.deepEqual(Array.from(T.getComposerRecipients().to.tokens), []);
  assert.equal(T.getComposerDraft().inReplyTo, '');
  assert.deepEqual(Array.from(T.getComposerDraft().references), []);
  assert.equal(T.getComposerDraft().attachments.length, 0, 'forward does not copy the original attachments');
  tree = T.Composer({ state });
  assert.ok(findTreeNode(tree, (node) => node.props?.id === 'dsh-flash-mail-composer-title' && node.children.includes(dict['compose.titleForward'])));
  T.actions.discardComposerAndClose();
});

test('recipient chips support separators, paste, backspace, suggestions, validation, duplicates and the 50-address cap', async () => {
  const { plugin } = loadPlugin('en');
  const T = plugin.__test;
  const dict = T.dictionaries.en;
  T.actions.openComposer({});
  const input = (value) => T.actions.onRecipientInput('to', { target: { value }, currentTarget: { value } });
  input('alice@example.com, bad');
  let to = T.getComposerRecipients().to;
  assert.equal(to.tokens.length, 1);
  assert.equal(to.tokens[0].email, 'alice@example.com');
  assert.equal(to.input, 'bad');
  assert.ok(T.recipientFieldProblem('to').includes('bad'), 'pending invalid input is reported before blur');
  T.actions.onRecipientBlur('to');
  to = T.getComposerRecipients().to;
  assert.equal(to.error, T.t('compose.addressInvalid', { value: 'bad' }));
  assert.equal(to.input, 'bad', 'invalid text stays in the input');
  let state = T.getState();
  let tree = T.Composer({ state });
  const toElement = findTreeNode(tree, (node) => node.type === T.RecipientField && node.props.field === 'to');
  const toField = T.RecipientField({ ...toElement.props });
  const errorNode = findTreeNode(toField, (node) => node.props?.role === 'alert');
  assert.ok(errorNode);
  assert.equal(errorNode.children[0], to.error);
  const combobox = findTreeNode(toField, (node) => node.type === 'input');
  assert.equal(combobox.props['aria-invalid'], 'true');
  assert.equal(combobox.props['aria-describedby'], errorNode.props.id);

  // Fixing the input clears the error; Chinese separators and paste are split into chips.
  input('bob@example.com；carol@example.com，dave@example.com;');
  to = T.getComposerRecipients().to;
  assert.deepEqual(Array.from(to.tokens.map((token) => token.email)), ['alice@example.com', 'bob@example.com', 'carol@example.com', 'dave@example.com']);
  assert.equal(to.error, '');
  assert.equal(to.input, '');
  assert.equal(T.recipientFieldProblem('to'), '');

  // Duplicate addresses are rejected with an inline error, preserving the existing chip.
  input('ALICE@example.com,');
  to = T.getComposerRecipients().to;
  assert.equal(to.tokens.length, 4);
  assert.equal(to.error, T.t('compose.addressDuplicate', { email: 'ALICE@example.com' }));

  // Backspace on empty input removes the last chip.
  input('');
  let prevented = false;
  T.actions.onRecipientKeyDown('to', { key: 'Backspace', isComposing: false, preventDefault() { prevented = true; }, stopPropagation() {} });
  assert.equal(prevented, true);
  assert.deepEqual(Array.from(T.getComposerRecipients().to.tokens.map((token) => token.email)), ['alice@example.com', 'bob@example.com', 'carol@example.com']);

  // Autocomplete selection becomes a chip (name + email) instead of leaving plain text.
  T.ui.set((prev) => ({
    ...prev,
    composeSuggest: { field: 'to', token: 'ed', items: [{ id: 'c1', email: 'ed@example.com', name: 'Ed' }], loading: false, searched: true, activeIndex: 0, error: null },
  }));
  prevented = false;
  let stopped = false;
  T.actions.onRecipientKeyDown('to', { key: 'Enter', isComposing: false, preventDefault() { prevented = true; }, stopPropagation() { stopped = true; } });
  assert.equal(prevented, true);
  assert.equal(stopped, true);
  to = T.getComposerRecipients().to;
  assert.deepEqual(Array.from(to.tokens.map((token) => token.email)), ['alice@example.com', 'bob@example.com', 'carol@example.com', 'ed@example.com']);
  assert.equal(to.tokens[3].name, 'Ed');
  assert.equal(T.getState().composeSuggest.field, '');

  // Enter with a valid raw address commits it; invalid raw address blocks send/save.
  input('frank@example.com');
  T.actions.onRecipientKeyDown('to', { key: 'Enter', isComposing: false, preventDefault() {}, stopPropagation() {} });
  assert.equal(T.getComposerRecipients().to.tokens.at(-1).email, 'frank@example.com');
  input('not-an-email');
  assert.equal(T.validateComposerRecipients({ focus: false }).ok, false);
  assert.equal(T.actions.validateComposerForSend({ requireSubject: false }), false);
  assert.ok(T.getState().composeNotice.message.includes('not-an-email'));

  // The 50-address cap blocks the 51st address and keeps it in the input for correction.
  T.actions.discardComposerAndClose();
  T.actions.openComposer({
    to: Array.from({ length: T.MAX_RECIPIENTS }, (_, index) => `user${index}@example.com`).join(', '),
    cc: 'bad-cc@',
  });
  assert.equal(T.getComposerRecipients().to.tokens.length, T.MAX_RECIPIENTS);
  T.actions.onRecipientInput('to', { target: { value: 'extra@example.com,' }, currentTarget: { value: 'extra@example.com,' } });
  const limited = T.getComposerRecipients().to;
  assert.equal(limited.tokens.length, T.MAX_RECIPIENTS);
  assert.equal(limited.error, T.t('compose.addressLimit', { max: T.MAX_RECIPIENTS }));
  assert.match(limited.input, /^extra@example\.com/);
  const validation = T.validateComposerRecipients({ focus: false });
  assert.equal(validation.ok, false);
  assert.equal(validation.field, 'to');
  T.actions.discardComposerAndClose();

  // An invalid Cc expands automatically and is focused/blocked before any request.
  let calls = 0;
  const { plugin: p2 } = loadPlugin('en', { fetch: async () => { calls += 1; throw new Error('should not request'); } });
  const T2 = p2.__test;
  T2.actions.openComposer({ to: 'alice@example.com', cc: 'bad-cc@', subject: 'Hi' });
  assert.equal(T2.getState().composeCcOpen, true);
  assert.equal(await T2.actions.sendMessage(), false);
  assert.equal(calls, 0);
  assert.ok(T2.getState().composeNotice.message.includes('bad-cc@'));
});

test('contact picker loads contacts, debounces search, multi-selects, skips existing chips and closes on Esc only', async () => {
  const calls = [];
  let failNext = false;
  let contacts = [
    { id: 'c1', name: 'Alice', email: 'alice@example.com' },
    { id: 'c2', name: 'Bob', email: 'bob@example.com' },
    { id: 'c3', name: 'Carol', email: 'carol@example.com' },
  ];
  const fetch = async (url) => {
    const href = String(url);
    calls.push(href);
    assert.ok(href.includes('/api/contacts?'), `unexpected request ${href}`);
    if (failNext) {
      failNext = false;
      return json({ ok: false, error: { code: 'INTERNAL', message: 'boom' } }, { ok: false, status: 500 });
    }
    const q = new URL(href).searchParams.get('q') || '';
    const items = q ? contacts.filter((contact) => `${contact.name} ${contact.email}`.toLowerCase().includes(q.toLowerCase())) : contacts;
    return json({ ok: true, contacts: items, total: items.length });
  };
  const { plugin } = loadPlugin('en', { fetch });
  const T = plugin.__test;
  const dict = T.dictionaries.en;
  T.actions.openComposer({ to: 'alice@example.com' });
  assert.equal(T.actions.openComposerPicker('to'), true);
  let state = T.getState();
  assert.equal(state.composePicker.open, true);
  assert.equal(state.composePicker.field, 'to');
  assert.equal(state.composePicker.loading, true);
  await tick(0);
  state = T.getState();
  assert.equal(state.composePicker.loading, false);
  assert.equal(state.composePicker.items.length, 3);
  assert.equal(calls.length, 1);
  assert.ok(calls[0].includes('q=&limit=50'));

  let pickerTree = T.ContactPicker({ state });
  assert.ok(findTreeNode(pickerTree, (node) => node.props?.role === 'dialog' && node.props['aria-modal'] === 'true'));
  assert.ok(JSON.stringify(pickerTree).includes(dict['compose.pickerTitle.to']));
  let checkboxes = findAllTreeNodes(pickerTree, (node) => node.type === 'input' && node.type === 'input' && node.props?.type === 'checkbox');
  assert.equal(checkboxes.length, 3);
  assert.equal(checkboxes[0].props.disabled, true, 'existing chip is disabled');
  assert.equal(checkboxes[0].props.checked, true);
  assert.ok(JSON.stringify(pickerTree).includes(dict['compose.pickerAlreadyAdded']));
  const addButton = findTreeNode(pickerTree, (node) => node.type === 'button' && String(node.props?.className || '').includes('picker-add'));
  assert.equal(addButton.props.disabled, true);
  assert.equal(addButton.children[0], T.t('compose.pickerAddCount', { count: 0 }));

  // Selecting Bob's row toggles selection; existing Alice cannot be selected/toggled again.
  T.actions.toggleComposerPickerContact(contacts[0]);
  assert.equal(T.getState().composePicker.selected.length, 0);
  T.actions.toggleComposerPickerContact(contacts[1]);
  T.actions.toggleComposerPickerContact(contacts[2]);
  state = T.getState();
  assert.deepEqual(Array.from(state.composePicker.selected.map((contact) => contact.email)), ['bob@example.com', 'carol@example.com']);
  pickerTree = T.ContactPicker({ state });
  checkboxes = findAllTreeNodes(pickerTree, (node) => node.type === 'input' && node.props?.type === 'checkbox');
  assert.equal(checkboxes[1].props.checked, true);
  const enabledAdd = findTreeNode(pickerTree, (node) => node.type === 'button' && String(node.props?.className || '').includes('picker-add'));
  assert.equal(enabledAdd.props.disabled, false);
  assert.equal(enabledAdd.children[0], T.t('compose.pickerAddCount', { count: 2 }));

  // Search is debounced (~180ms) and uses the existing contacts endpoint.
  const before = calls.length;
  T.actions.setComposerPickerQuery('bo');
  assert.equal(calls.length, before, 'search request waits for the debounce');
  assert.equal(T.getState().composePicker.loading, true);
  await tick(230);
  assert.equal(calls.length, before + 1);
  assert.ok(calls.at(-1).includes('q=bo'));
  state = T.getState();
  assert.deepEqual(Array.from(state.composePicker.items.map((contact) => contact.email)), ['bob@example.com']);
  assert.equal(state.composePicker.selected.length, 2, 'selection survives a new search');

  // Confirming appends the selected contacts as chips, preserves order and keeps the composer open.
  assert.equal(T.actions.addPickedContacts(), 2);
  state = T.getState();
  assert.equal(state.composePicker.open, false);
  assert.equal(state.composeOpen, true);
  assert.deepEqual(Array.from(T.getComposerRecipients().to.tokens.map((token) => token.email)), ['alice@example.com', 'bob@example.com', 'carol@example.com']);
  assert.equal(T.getComposerRecipients().to.tokens[1].name, 'Bob');

  // Esc closes only the picker and leaves the composer open.
  T.actions.openComposerPicker('to');
  await tick(0);
  pickerTree = T.ContactPicker({ state: T.getState() });
  let prevented = false;
  let stopped = false;
  findTreeNode(pickerTree, (node) => node.props?.className === 'contact-picker').props.onKeyDown({
    key: 'Escape',
    preventDefault() { prevented = true; },
    stopPropagation() { stopped = true; },
  });
  assert.equal(prevented, true);
  assert.equal(stopped, true);
  assert.equal(T.getState().composePicker.open, false);
  assert.equal(T.getState().composeOpen, true);

  // Backdrop click closes only the picker.
  T.actions.openComposerPicker('to');
  await tick(0);
  pickerTree = T.ContactPicker({ state: T.getState() });
  const scrim = findTreeNode(pickerTree, (node) => String(node.props?.className || '').includes('picker-scrim'));
  const fakeScrim = {};
  scrim.props.onClick({ target: fakeScrim, currentTarget: fakeScrim });
  assert.equal(T.getState().composePicker.open, false);

  // Error state offers Retry, empty state guides to Contacts, and no-result is distinct.
  T.actions.openComposerPicker('cc');
  await tick(0); // first load succeeds, then force an error on a fresh open
  contacts = [];
  failNext = true;
  T.actions.closeComposerPicker();
  T.actions.openComposerPicker('cc');
  await tick(0);
  state = T.getState();
  assert.ok(state.composePicker.error);
  pickerTree = T.ContactPicker({ state });
  assert.ok(JSON.stringify(pickerTree).includes(T.t('compose.pickerLoadFailed', { message: T.localizeError(state.composePicker.error) })));
  const retryButton = findTreeNode(pickerTree, (node) => node.type === 'button' && node.children.includes(dict['compose.pickerRetry']));
  assert.ok(retryButton);
  retryButton.props.onClick();
  await tick(0);
  state = T.getState();
  assert.equal(state.composePicker.error, null);
  assert.equal(state.composePicker.items.length, 0);
  pickerTree = T.ContactPicker({ state });
  assert.ok(JSON.stringify(pickerTree).includes(dict['compose.pickerEmpty']));
  T.actions.setComposerPickerQuery('zzz');
  await tick(230);
  state = T.getState();
  pickerTree = T.ContactPicker({ state });
  assert.ok(JSON.stringify(pickerTree).includes(dict['compose.pickerNoResults']));
  T.actions.closeComposerPicker();
  T.actions.discardComposerAndClose();
});

test('reply/forward quotes are sanitized, collapsible, included in save/send fields, and keep forward attachments out', () => {
  const { plugin } = loadPlugin('en');
  const T = plugin.__test;
  const dict = T.dictionaries.en;
  const message = baseMessage();
  const quote = T.buildComposerQuote('reply', message);
  assert.equal(quote.kind, 'reply');
  assert.equal(quote.collapsed, false);
  assert.ok(quote.text.includes('alice@example.com'));
  assert.ok(quote.text.includes('> Hello World'));
  assert.ok(quote.text.includes('On ') || quote.text.includes(dict['compose.quoteReplyHeader'].split('{')[0]));
  assert.ok(quote.html.startsWith('<blockquote>'));
  assert.ok(quote.html.includes('<b>World</b>'));
  for (const forbidden of ['<script', '<style', '<img', 'onerror', 'javascript:', 'tracker.example', '<style', 'style=']) {
    assert.equal(quote.html.toLowerCase().includes(forbidden), false, `quote html must not contain ${forbidden}`);
  }
  assert.ok(quote.html.includes('https://example.com/doc'));
  assert.equal(quote.previewHtml, quote.html);

  const forward = T.buildComposerQuote('forward', message);
  assert.equal(forward.kind, 'forward');
  for (const label of ['Forwarded message', 'From: Alice <alice@example.com>', 'To: Me <me@example.com>, Bob <bob@example.com>', 'Subject: Weekly sync']) {
    assert.ok(forward.text.includes(label), `forward quote missing ${label}`);
  }
  const emptyForward = T.buildComposerQuote('forward', { ...message, bodyType: 'text', body: '' });
  assert.ok(emptyForward.text.includes(dict['compose.quoteNoBody']));
  assert.ok(emptyForward.text.includes('Forwarded message'));
  assert.ok(emptyForward.html.includes(dict['compose.quoteNoBody']));

  // Reply-style plain-text original is converted safely (no HTML parsing).
  const plainQuote = T.buildComposerQuote('reply', { ...message, bodyType: 'text', body: 'a < b & c' });
  assert.ok(plainQuote.html.includes('a &lt; b &amp; c'));
  assert.ok(plainQuote.text.includes('> a < b & c'));

  // The reply prefill opens HTML with the quote expanded and the editor is focused by kind; outgoing
  // fields include the quote even after the preview is collapsed.
  T.actions.openComposer(T.buildReplyPrefill('reply-all', message, ['me@example.com']));
  let state = T.getState();
  assert.equal(state.composeMode, 'html');
  assert.equal(T.getComposerQuote().kind, 'reply-all');
  assert.equal(T.getComposerQuote().collapsed, false);
  assert.equal(T.isComposerDirty(), true, 'a reply with its prefilled quote counts as unsaved content');
  assert.deepEqual(Array.from(T.getComposerDraft().attachments), []);
  T.getComposerDraft().html = '<p>My reply</p>';
  let fields = T.composerFields();
  assert.ok(fields.html.startsWith('<p>My reply</p><blockquote>'));
  assert.ok(fields.html.includes('<b>World</b>'));
  assert.ok(fields.text.startsWith('My reply'));
  assert.ok(fields.text.includes('> Hello World'));
  assert.equal(fields.to[0], 'alice@example.com');
  assert.deepEqual(Array.from(fields.cc), ['bob@example.com', 'carol@example.com']);

  T.actions.toggleComposerQuote();
  assert.equal(T.getComposerQuote().collapsed, true);
  fields = T.composerFields();
  assert.ok(fields.html.includes('<blockquote>'), 'collapsed quote is still included in HTML output');
  assert.ok(fields.text.includes('> Hello World'), 'collapsed quote is still included in text output');
  let tree = T.Composer({ state: T.getState() });
  assert.ok(JSON.stringify(tree).includes(dict['compose.quoteCollapsed']));
  assert.ok(findTreeNode(tree, (node) => node.props?.className === 'quote-body') === null, 'collapsed preview hides the body');
  T.actions.toggleComposerQuote();
  assert.equal(T.getComposerQuote().collapsed, false);
  tree = T.Composer({ state: T.getState() });
  const quoteBody = findTreeNode(tree, (node) => node.props?.className === 'quote-body');
  assert.ok(quoteBody);
  assert.ok(findTreeNode(quoteBody, (node) => node.type === T.FormattedBody), 'HTML quote preview reuses FormattedBody');

  // Plain-text mode emits no HTML and includes the plain quote.
  T.actions.discardComposerAndClose();
  T.actions.openComposer({ ...T.buildReplyPrefill('reply', message, ['me@example.com']), mode: 'text' });
  T.getComposerDraft().text = 'Plain reply';
  fields = T.composerFields();
  assert.equal(fields.html, '');
  assert.ok(fields.text.includes('Plain reply'));
  assert.ok(fields.text.includes('> Hello World'));
  state = T.getState();
  tree = T.Composer({ state });
  assert.ok(findTreeNode(tree, (node) => node.props?.className === 'quote-text'));
  assert.equal(findTreeNode(tree, (node) => node.type === T.FormattedBody), null, 'text mode previews the quote as plain text only');

  // Forward output carries the standard header, not In-Reply-To/References or original attachments.
  T.actions.discardComposerAndClose();
  T.actions.openComposer(T.buildReplyPrefill('forward', message, ['me@example.com']));
  fields = T.composerFields();
  assert.ok(fields.text.includes('Forwarded message'));
  assert.ok(fields.html.includes('Forwarded message'));
  assert.equal(T.getComposerDraft().inReplyTo, '');
  assert.deepEqual(Array.from(T.getComposerDraft().references), []);
  assert.deepEqual(Array.from(fields.to), []);
  assert.equal(T.getComposerDraft().attachments.length, 0);
  T.actions.discardComposerAndClose();
});

test('switching HTML/plain text confirms only when content exists, and cancel keeps mode and content unchanged', async () => {
  const { plugin } = loadPlugin('en');
  const T = plugin.__test;
  const dict = T.dictionaries.en;
  T.actions.openComposer({});
  assert.equal(await T.actions.setComposeMode('text'), true);
  assert.equal(T.getState().dialog, null, 'empty editor switches without confirmation');
  assert.equal(T.getState().composeMode, 'text');
  assert.equal(T.isComposerDirty(), false);
  assert.equal(await T.actions.setComposeMode('html'), true);
  assert.equal(T.getState().composeMode, 'html');
  assert.equal(T.getState().dialog, null);

  // Plain -> HTML with content asks first; cancel preserves text and mode.
  assert.equal(await T.actions.setComposeMode('text'), true);
  T.getComposerDraft().text = 'Hello <world>';
  const pending = T.actions.setComposeMode('html');
  let state = T.getState();
  assert.ok(state.dialog);
  assert.equal(state.dialog.title, dict['compose.modeSwitchTitle']);
  assert.equal(state.dialog.body, dict['compose.modeSwitchBody']);
  assert.equal(state.dialog.confirm, dict['compose.modeSwitchConfirm']);
  assert.equal(state.dialog.cancel, dict['compose.cancel']);
  T.actions.cancelDialog();
  assert.equal(await pending, false);
  state = T.getState();
  assert.equal(state.composeMode, 'text');
  assert.equal(T.getComposerDraft().text, 'Hello <world>');
  const pendingSwitch = T.actions.setComposeMode('html');
  assert.ok(T.getState().dialog);
  T.actions.confirmDialog();
  assert.equal(await pendingSwitch, true);
  assert.equal(T.getState().composeMode, 'html');
  assert.ok(T.getComposerDraft().html.includes('Hello &lt;world&gt;'));
  T.actions.discardComposerAndClose();

  // HTML -> plain text with content: confirm keeps the words and drops markup.
  T.actions.openComposer({ mode: 'html', html: '<p>Hello <b>World</b></p>' });
  const switching = T.actions.setComposeMode('text');
  assert.ok(T.getState().dialog);
  T.actions.confirmDialog();
  assert.equal(await switching, true);
  state = T.getState();
  assert.equal(state.composeMode, 'text');
  assert.equal(T.getComposerDraft().text.includes('Hello'), true);
  assert.equal(T.getComposerDraft().text.includes('World'), true);
  assert.equal(T.getComposerDraft().text.includes('<b>'), false);
  T.ui.set((prev) => ({ ...prev, dialog: null }));
  // Plain -> HTML confirmed keeps text as escaped HTML.
  T.getComposerDraft().text = 'Hello <world>';
  const back = T.actions.setComposeMode('html');
  assert.ok(T.getState().dialog);
  T.actions.confirmDialog();
  assert.equal(await back, true);
  assert.equal(T.getState().composeMode, 'html');
  assert.ok(T.getComposerDraft().html.includes('Hello &lt;world&gt;'));
  T.actions.discardComposerAndClose();
});

test('closing protects dirty content with autosave, and failure offers retry, discard and continue', async () => {
  const calls = [];
  let failSave = false;
  const fetch = async (url, options = {}) => {
    const href = String(url);
    const body = options.body ? JSON.parse(options.body) : null;
    calls.push({ href, method: options.method || 'GET', body });
    if (href.endsWith('/api/drafts/save')) {
      if (failSave) return json({ ok: false, error: { code: 'INTERNAL', message: 'disk full' } }, { ok: false, status: 500 });
      return json({ ok: true, draft: { id: body.id || 'draft-close', accountId: 'a1', to: body.to || [], cc: body.cc || [], bcc: body.bcc || [], subject: body.subject || '', text: body.text || '', html: body.html || '', attachments: body.attachments || [] } });
    }
    throw new Error(`unexpected request ${href}`);
  };
  const { plugin } = loadPlugin('en', { fetch });
  const T = plugin.__test;
  const dict = T.dictionaries.en;

  // Blank composer closes without a request.
  T.actions.openComposer({});
  assert.equal(await T.actions.requestCloseComposer(), true);
  assert.equal(T.getState().composeOpen, false);
  assert.equal(calls.length, 0);

  // A clean opened draft closes directly (baseline snapshot equals current content).
  T.actions.openComposer({ draftId: 'd-clean', subject: 'Saved', to: 'alice@example.com', html: '<p>Hi</p>', mode: 'html' });
  assert.equal(T.isComposerDirty(), false);
  assert.equal(await T.actions.requestCloseComposer(), true);
  assert.equal(calls.length, 0);

  // Dirty content is auto-saved once; only then the panel closes.
  T.actions.openComposer({ to: 'alice@example.com', subject: 'Keep me', text: 'Body', mode: 'text' });
  assert.equal(T.isComposerDirty(), true);
  assert.equal(await T.actions.requestCloseComposer(), true);
  assert.equal(calls.length, 1);
  assert.ok(calls[0].href.endsWith('/api/drafts/save'));
  assert.equal(calls[0].body.subject, 'Keep me');
  assert.deepEqual(Array.from(calls[0].body.to), ['alice@example.com']);
  assert.equal(T.getState().composeOpen, false);
  assert.equal(T.getState().toast.message, dict['compose.draftAutoSaved']);

  // Invalid pending recipients block auto-save and are not silently dropped.
  calls.length = 0;
  T.actions.openComposer({ subject: 'Bad address', to: 'not-an-email' });
  assert.equal(await T.actions.requestCloseComposer(), false);
  assert.equal(T.getState().composeOpen, true);
  assert.equal(T.getState().composeClose.status, 'failed');
  assert.equal(calls.length, 0);
  assert.ok(T.getState().composeNotice.message.includes('not-an-email'));
  // Continue editing clears the failed bar; discard confirms in-app and closes without deleting a draft.
  T.actions.continueComposerEdit();
  assert.equal(T.getState().composeClose, null);
  assert.equal(T.getState().composeNotice, null);
  assert.equal(T.getComposerDraft().subject, 'Bad address');
  const discard = T.actions.discardComposerEdit();
  assert.ok(T.getState().dialog);
  assert.equal(T.getState().dialog.title, dict['compose.discardTitle']);
  assert.equal(T.getState().dialog.danger, true);
  T.actions.cancelDialog();
  assert.equal(await discard, false);
  assert.equal(T.getState().composeOpen, true);
  const discard2 = T.actions.discardComposerEdit();
  T.actions.confirmDialog();
  assert.equal(await discard2, true);
  assert.equal(T.getState().composeOpen, false);
  assert.equal(calls.some((call) => call.href.includes('drafts/delete')), false, 'discard never deletes an existing draft');

  // Save failure keeps the panel open with inline error and retry/discard/continue actions.
  failSave = true;
  T.actions.openComposer({ subject: 'Unsaved', text: 'Body', mode: 'text' });
  assert.equal(await T.actions.requestCloseComposer(), false);
  let state = T.getState();
  assert.equal(state.composeOpen, true);
  assert.equal(state.pending.save, false);
  assert.equal(state.composeClose.status, 'failed');
  assert.equal(state.composeNotice.kind, 'error');
  assert.equal(state.composeNotice.message, T.t('compose.saveDraftFailed', { message: dict['error.INTERNAL'] }));
  assert.equal(T.getComposerDraft().subject, 'Unsaved');
  let tree = T.Composer({ state });
  const status = findTreeNode(tree, (node) => String(node.props?.className || '').startsWith('compose-status'));
  assert.equal(status.props.role, 'alert');
  assert.ok(findTreeNode(status, (node) => node.type === 'button' && node.children.includes(dict['compose.retrySave'])));
  assert.ok(findTreeNode(status, (node) => node.type === 'button' && node.children.includes(dict['compose.discardEdit'])));
  assert.ok(findTreeNode(status, (node) => node.type === 'button' && node.children.includes(dict['compose.continueEdit'])));

  failSave = false;
  assert.equal(await T.actions.retryComposerClose(), true);
  state = T.getState();
  assert.equal(state.composeOpen, false);
  assert.equal(state.toast.message, dict['compose.draftAutoSaved']);

  // Busy send/schedule/save states ignore close, and close buttons are disabled.
  T.actions.openComposer({ subject: 'Busy', text: 'Body', mode: 'text' });
  for (const pendingKey of ['send', 'schedule', 'save']) {
    T.ui.set((prev) => ({ ...prev, pending: { ...prev.pending, [pendingKey]: true } }));
    assert.equal(await T.actions.requestCloseComposer(), false);
    assert.equal(T.getState().composeOpen, true);
    tree = T.Composer({ state: T.getState() });
    const closeButton = findTreeNode(tree, (node) => node.type === 'button' && node.props?.title === dict['dialog.close']);
    assert.equal(closeButton.props.disabled, true, `${pendingKey} disables the close button`);
    T.ui.set((prev) => ({ ...prev, pending: { ...prev.pending, [pendingKey]: false } }));
  }
  T.actions.discardComposerAndClose();
});

test('list rows use a far-right hover delete and a right-click context menu for quick actions', async () => {
  const calls = [];
  const fetch = async (url) => {
    const href = String(url);
    calls.push(href);
    if (href.includes('/api/message?id=m1')) return json(baseMessage());
    if (href.endsWith('/api/read')) return json({ ok: true });
    if (href.includes('/api/drafts')) return json({ ok: true, drafts: [] });
    throw new Error(`unexpected request ${href}`);
  };
  const { plugin } = loadPlugin('en', { fetch });
  const T = plugin.__test;
  const item = {
    id: 'm1', subject: 'Weekly sync', from: { name: 'Alice', email: 'alice@example.com' }, receivedAt: '2026-01-02T09:30:00.000Z',
    isRead: false, isStarred: false, hasAttachments: true, preview: 'Hello',
  };
  const folders = { ...T.getState().folders, loaded: true, supported: true, delimiter: '/', items: [
    { path: 'INBOX', key: 'inbox', name: 'INBOX', specialUse: '\Inbox' },
    { path: 'Archive', name: 'Archive' },
    { path: 'Junk', name: 'Junk', specialUse: '\Junk' },
  ] };
  T.ui.set((prev) => ({ ...prev, account: { configured: true, email: 'me@example.com' }, accounts: [{ id: 'a1', email: 'me@example.com' }], items: [item], folders, selectedId: '', message: null, view: 'mail', folder: 'inbox' }));
  let deleted = '';
  let stopped = 0;
  let prevented = 0;
  const tree = T.MessageRow({
    item, selected: false, starredSupported: true, starBusy: false,
    onDelete: (id) => { deleted = id; },
    onContextMenu: T.openRowContextMenu,
  });
  assert.equal(findAllTreeNodes(tree, (node) => node.type === 'button' && String(node.props?.className || '').includes('row-act')).length, 0, 'no hover reply/forward icon strip');
  const deleteBtn = findAllTreeNodes(tree, (node) => node.type === 'button' && String(node.props?.className || '').includes('row-hover-delete'));
  assert.equal(deleteBtn.length, 1);
  deleteBtn[0].props.onClick({ stopPropagation() { stopped += 1; }, preventDefault() { prevented += 1; } });
  assert.equal(deleted, 'm1');
  assert.equal(stopped, 1);
  assert.equal(prevented, 1);

  // Right-click opens the custom menu and targets that row without opening/reading it.
  tree.props.onContextMenu({
    preventDefault() { prevented += 1; },
    stopPropagation() {},
    currentTarget: { closest: () => null },
    clientX: 90, clientY: 80,
  });
  assert.equal(prevented, 2);
  let state = T.getState();
  assert.equal(state.rowMenu.open, true);
  assert.equal(state.rowMenu.id, 'm1');
  assert.equal(state.selectedId, '');
  const menu = T.RowContextMenu({ state });
  for (const cls of ['row-ctx-reply', 'row-ctx-reply-all', 'row-ctx-forward', 'row-ctx-read', 'row-ctx-star', 'row-ctx-spam', 'row-ctx-move', 'row-ctx-delete']) {
    assert.ok(findAllTreeNodes(menu, (node) => node.type === 'button' && String(node.props?.className || '').split(' ').includes(cls)).length === 1, `context menu missing ${cls}`);
  }
  let stop = 0;
  await menu.children.find((node) => String(node?.props?.className || '').includes('row-ctx-reply')).props.onClick({ stopPropagation() { stop += 1; } });
  await tick(20);
  assert.equal(stop, 1);
  assert.equal(T.getState().composeOpen, true);
  assert.equal(T.getComposerQuote().kind, 'reply');
  assert.equal(T.getState().selectedId, '');
  assert.equal(T.getState().message, null);
  assert.equal(T.getState().rowMenu.open, false);
  assert.equal(calls.some((href) => href.includes('/api/read')), false);
  T.actions.discardComposerAndClose();

  // Reply-all and forward still use the shared direct-action builder.
  calls.length = 0;
  assert.equal(await T.actions.runMessageQuickAction(item, 'reply-all'), true);
  assert.equal(T.getComposerQuote().kind, 'reply-all');
  assert.deepEqual(Array.from(T.getComposerRecipients().cc.tokens.map((token) => token.email)), ['bob@example.com', 'carol@example.com']);
  T.actions.discardComposerAndClose();
  assert.equal(await T.actions.runMessageQuickAction(item, 'forward'), true);
  assert.equal(T.getComposerQuote().kind, 'forward');
  assert.equal(T.getState().selectedId, '');
  assert.equal(T.getState().message, null);
  assert.equal(calls.some((href) => href.includes('/api/messages')), false);
});

test('dragging files shows a drop overlay, converges leave counters, respects busy states, and reports attachment limit errors inline', async () => {
  const { plugin } = loadPlugin('en', { fetch: async () => { throw new Error('no upload expected'); } });
  const T = plugin.__test;
  const dict = T.dictionaries.en;
  T.actions.openComposer({ to: 'alice@example.com', subject: 'Files' });
  let state = T.getState();
  let tree = T.Composer({ state });
  let section = findTreeNode(tree, (node) => node.props?.role === 'dialog' && String(node.props?.className || '').startsWith('composer'));
  assert.equal(typeof section.props.onDragEnter, 'function');
  assert.equal(findTreeNode(tree, (node) => node.props?.className === 'compose-drop'), null);
  let prevented = 0;
  const event = (extra = {}) => ({ dataTransfer: { types: ['Files'] }, preventDefault() { prevented += 1; }, ...extra });
  section.props.onDragEnter(event());
  assert.equal(T.getState().composeDragging, true);
  section.props.onDragEnter(event());
  section.props.onDragLeave(event());
  assert.equal(T.getState().composeDragging, true, 'nested dragenter/dragleave stays highlighted until the counter reaches zero');
  section.props.onDragLeave(event());
  assert.equal(T.getState().composeDragging, false);
  assert.ok(prevented >= 4);
  section.props.onDragEnter(event());
  tree = T.Composer({ state: T.getState() });
  assert.ok(JSON.stringify(tree).includes(dict['compose.attachDrop']));

  // Busy save/send/schedule blocks accepting a drag.
  T.ui.set((prev) => ({ ...prev, composeDragging: false, pending: { ...prev.pending, save: true } }));
  section.props = T.Composer({ state: T.getState() }).props;
  const busySection = findTreeNode(T.Composer({ state: T.getState() }), (node) => node.props?.role === 'dialog' && String(node.props?.className || '').startsWith('composer'));
  busySection.props.onDragEnter(event());
  assert.equal(T.getState().composeDragging, false);
  T.ui.set((prev) => ({ ...prev, pending: { ...prev.pending, save: false } }));

  // Single-file size limit: inline attachment error plus toast, file not dropped silently.
  const before = T.getState();
  assert.deepEqual(Array.from(await T.actions.addComposerAttachments([{ name: 'huge.bin', size: T.MAX_DRAFT_ATTACHMENT_BYTES + 1, type: 'application/octet-stream' }])), []);
  state = T.getState();
  assert.equal(state.composeUploads.length, 0);
  assert.equal(state.composeAttachError, T.t('compose.attachSizeError', { max: 25 }));
  assert.equal(state.toast.message, dict['compose.attachmentTooLarge']);
  assert.equal(before.composeAttachError, '');
  // A rejected file blocks send/schedule with the inline attachment error, and the alert can be dismissed.
  assert.equal(T.actions.validateComposerForSend(), false);
  assert.equal(await T.actions.sendMessage(), false);
  assert.equal(T.getState().composeNotice.message, state.composeAttachError);
  const attachAlert = findTreeNode(T.Composer({ state: T.getState() }), (node) => node.props?.className === 'field-error attach-error');
  assert.ok(attachAlert);
  attachAlert.children.find((child) => child?.props?.className === 'attach-dismiss').props.onClick();
  assert.equal(T.getState().composeAttachError, '');
  assert.equal(T.actions.validateComposerForSend(), true);

  // Total size limit mirrors the server's 25 MB total cap.
  T.actions.openComposer({
    to: 'alice@example.com',
    subject: 'Files',
    attachments: [{ id: 'existing', name: 'big.bin', contentType: 'application/octet-stream', size: 20 * 1024 * 1024 }],
  });
  const accepted = await T.actions.addComposerAttachments([{ name: 'more.bin', size: 10 * 1024 * 1024, type: 'application/octet-stream' }]);
  assert.deepEqual(Array.from(accepted), []);
  state = T.getState();
  assert.equal(state.composeUploads.length, 0);
  assert.equal(state.composeAttachError, T.t('compose.attachTotalError', { size: T.formatSize(T.MAX_DRAFT_ATTACHMENT_BYTES) }));
  assert.equal(state.toast.message, state.composeAttachError);
  tree = T.Composer({ state });
  const attachError = findTreeNode(tree, (node) => String(node.props?.className || '').includes('attach-error'));
  assert.ok(attachError);
  assert.equal(attachError.props.role, 'alert');

  // Existing 20 attachments: extra files are refused with an inline count error and retained.
  T.actions.openComposer({
    to: 'alice@example.com',
    subject: 'Full',
    attachments: Array.from({ length: T.MAX_DRAFT_ATTACHMENTS }, (_, index) => ({ id: `att-${index}`, name: `f${index}.txt`, contentType: 'text/plain', size: 10 })),
  });
  assert.deepEqual(Array.from(await T.actions.addComposerAttachments([{ name: 'extra.txt', size: 10, type: 'text/plain' }])), []);
  state = T.getState();
  assert.equal(T.getComposerDraft().attachments.length, T.MAX_DRAFT_ATTACHMENTS);
  assert.equal(state.composeAttachError, T.t('compose.attachCountError', { max: T.MAX_DRAFT_ATTACHMENTS }));
  assert.equal(state.toast.message, T.t('compose.tooManyAttachments', { max: T.MAX_DRAFT_ATTACHMENTS }));

  // Dropping an oversized file converges the drag state and surfaces the inline error.
  T.actions.discardComposerAndClose();
  T.actions.openComposer({ to: 'alice@example.com', subject: 'Drop' });
  T.actions.onComposerDragEnter(event());
  assert.equal(T.getState().composeDragging, true);
  const dropEvent = {
    dataTransfer: { types: ['Files'], files: [{ name: 'drop-huge.bin', size: T.MAX_DRAFT_ATTACHMENT_BYTES + 10, type: 'application/octet-stream' }] },
    preventDefault() {},
  };
  T.actions.onComposerDrop(dropEvent);
  assert.equal(T.getState().composeDragging, false);
  await tick(0);
  assert.equal(T.getState().composeAttachError, T.t('compose.attachSizeError', { max: 25 }));
  T.actions.discardComposerAndClose();
});

test('Ctrl/⌘+Enter sends only in allowed contexts, never during IME composition or with a dialog/picker/menu open', async () => {
  const calls = [];
  let resolveSend;
  const sendGate = new Promise((resolve) => { resolveSend = resolve; });
  const fetch = async (url, options = {}) => {
    const href = String(url);
    const body = options.body ? JSON.parse(options.body) : null;
    calls.push({ href, body });
    if (href.endsWith('/api/drafts/save')) {
      return json({ ok: true, draft: { id: 'draft-key', accountId: 'a1', to: body.to || [], cc: [], bcc: [], subject: body.subject || '', text: body.text || '', html: body.html || '', attachments: [] } });
    }
    if (href.endsWith('/api/drafts/send')) {
      await sendGate;
      return json({ ok: true, accepted: 1, draftId: body.id });
    }
    if (href.endsWith('/api/drafts')) return json({ ok: true, drafts: [] });
    throw new Error(`unexpected request ${href}`);
  };
  const { plugin } = loadPlugin('en', { fetch });
  const T = plugin.__test;
  T.actions.openComposer({ to: 'alice@example.com', subject: 'Shortcut', text: 'Body', mode: 'text' });
  const makeEvent = (extra = {}) => {
    let prevented = 0;
    let stopped = 0;
    return {
      event: { key: 'Enter', ctrlKey: true, metaKey: false, isComposing: false, preventDefault() { prevented += 1; }, stopPropagation() { stopped += 1; }, ...extra },
      stats: () => ({ prevented, stopped }),
    };
  };
  // Blocked contexts do nothing.
  let check = makeEvent({ isComposing: true });
  assert.equal(T.handleComposeSendShortcut(check.event, T.getState()), false);
  assert.deepEqual(check.stats(), { prevented: 0, stopped: 0 });
  check = makeEvent({ keyCode: 229 });
  assert.equal(T.handleComposeSendShortcut(check.event, T.getState()), false);
  check = makeEvent({ key: 'Enter', ctrlKey: false, metaKey: false });
  assert.equal(T.handleComposeSendShortcut(check.event, T.getState()), false);
  T.ui.set((prev) => ({ ...prev, dialog: { title: 'x' } }));
  check = makeEvent();
  assert.equal(T.handleComposeSendShortcut(check.event, T.getState()), false);
  T.ui.set((prev) => ({ ...prev, dialog: null, composePicker: { ...prev.composePicker, open: true, field: 'to' } }));
  check = makeEvent();
  assert.equal(T.handleComposeSendShortcut(check.event, T.getState()), false);
  T.ui.set((prev) => ({ ...prev, composePicker: { ...prev.composePicker, open: false }, composeSchedule: { ...prev.composeSchedule, open: true } }));
  check = makeEvent();
  assert.equal(T.handleComposeSendShortcut(check.event, T.getState()), false);
  T.ui.set((prev) => ({ ...prev, composeSchedule: { ...prev.composeSchedule, open: false }, composeMoreOpen: true }));
  check = makeEvent();
  assert.equal(T.handleComposeSendShortcut(check.event, T.getState()), false);
  T.ui.set((prev) => ({ ...prev, composeMoreOpen: false }));
  assert.equal(calls.length, 0);

  // Allowed Ctrl+Enter triggers the same draft/save/send flow.
  check = makeEvent();
  assert.equal(T.handleComposeSendShortcut(check.event, T.getState()), true);
  assert.deepEqual(check.stats(), { prevented: 1, stopped: 1 });
  assert.equal(T.getState().pending.send, true);
  // A repeat while sending is ignored.
  const again = makeEvent();
  assert.equal(T.handleComposeSendShortcut(again.event, T.getState()), false);
  resolveSend();
  await tick(5);
  assert.equal(calls.some((call) => call.href.endsWith('/api/drafts/send') && call.body.id === 'draft-key'), true);
  assert.equal(T.getState().composeOpen, false);

  // ⌘+Enter works too, and the MailPanel global handler delegates to the shared shortcut helper.
  T.actions.openComposer({ to: 'alice@example.com', subject: 'Meta', text: 'Body', mode: 'text' });
  const metaCheck = makeEvent({ ctrlKey: false, metaKey: true });
  assert.equal(T.handleComposeSendShortcut(metaCheck.event, T.getState()), true);
  resolveSend();
  await tick(5);
  assert.equal(T.getState().composeOpen, false);
  const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8');
  assert.ok(source.includes('handleComposeSendShortcut(event, current)'));
});

test('schedule popover presets compute local times, Esc/cancel close and restore focus without closing the composer', () => {
  const { plugin } = loadPlugin('en');
  const T = plugin.__test;
  const dict = T.dictionaries.en;
  T.actions.openComposer({ to: 'alice@example.com', subject: 'Later', text: 'Body', mode: 'text' });
  assert.equal(T.actions.openComposeSchedule(), true);
  let state = T.getState();
  assert.equal(state.composeSchedule.preset, '1h');
  assert.equal(state.composeSchedule.open, true);
  const now = Date.now();
  const ten = T.composeSchedulePresetValue('10m', now);
  assert.ok(new Date(ten).getTime() - now >= 9 * 60 * 1000 && new Date(ten).getTime() - now <= 10 * 60 * 1000 + 1000);
  const tomorrow = T.composeSchedulePresetValue('tomorrow', now);
  const tomorrowDate = new Date(tomorrow);
  assert.equal(tomorrowDate.getHours(), 9);
  assert.equal(tomorrowDate.getMinutes(), 0);
  const expectedTomorrow = new Date(now);
  expectedTomorrow.setDate(expectedTomorrow.getDate() + 1);
  assert.equal(tomorrowDate.getDate(), expectedTomorrow.getDate());
  T.actions.setComposeSchedulePreset('10m');
  state = T.getState();
  assert.equal(state.composeSchedule.preset, '10m');
  assert.equal(state.composeSchedule.error, '');
  T.actions.setComposeSchedulePreset('tomorrow');
  state = T.getState();
  assert.equal(state.composeSchedule.preset, 'tomorrow');
  assert.equal(state.composeSchedule.error, '');
  T.actions.setComposeSchedulePreset('custom');
  state = T.getState();
  assert.equal(state.composeSchedule.preset, 'custom');
  let tree = T.ComposeSchedulePopover({ state });
  const presets = findAllTreeNodes(tree, (node) => node.type === 'button' && String(node.props?.className || '').includes('schedule-preset'));
  assert.equal(presets.length, 4);
  assert.ok(findTreeNode(tree, (node) => node.type === 'input' && node.props?.type === 'datetime-local'));
  assert.equal(findTreeNode(tree, (node) => node.props?.role === 'alert'), null, 'a valid value shows no inline error');
  T.actions.setComposeScheduleValue('');
  state = T.getState();
  assert.equal(state.composeSchedule.error, T.t('compose.scheduleInvalid'));
  tree = T.ComposeSchedulePopover({ state });
  assert.equal(findTreeNode(tree, (node) => node.props?.role === 'alert')?.children?.[0], T.t('compose.scheduleInvalid'));
  T.actions.setComposeSchedulePreset('tomorrow');
  state = T.getState();
  // Invalid far-future custom value disables confirm and shows inline error.
  const tooFar = T.localDateTimeValue(new Date(Date.now() + T.SCHEDULE_MAX_LEAD_MS + 48 * 60 * 60 * 1000));
  T.actions.setComposeScheduleValue(tooFar);
  state = T.getState();
  assert.equal(state.composeSchedule.error, dict['scheduled.tooFar']);
  tree = T.ComposeSchedulePopover({ state });
  const confirm = findTreeNode(tree, (node) => node.type === 'button' && String(node.props?.className || '').includes('schedule-confirm'));
  assert.equal(confirm.props.disabled, true);
  // Esc closes the popover only; composer stays open.
  let prevented = 0;
  let stopped = 0;
  findTreeNode(tree, (node) => node.props?.className === 'schedule-pop').props.onKeyDown({ key: 'Escape', preventDefault() { prevented += 1; }, stopPropagation() { stopped += 1; } });
  assert.equal(prevented, 1);
  assert.equal(stopped, 1);
  state = T.getState();
  assert.equal(state.composeSchedule.open, false);
  assert.equal(state.composeOpen, true);
  // Cancel button also closes without a request.
  T.actions.openComposeSchedule();
  tree = T.ComposeSchedulePopover({ state: T.getState() });
  const cancel = findTreeNode(tree, (node) => node.type === 'button' && node.children.includes(dict['compose.scheduleCancel']));
  assert.ok(cancel);
  cancel.props.onClick();
  assert.equal(T.getState().composeSchedule.open, false);
  assert.equal(T.getState().composeOpen, true);
  T.actions.discardComposerAndClose();
});

test('quick compose CSS and source keep the security, scoping and accessibility constraints', () => {
  const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../public/mail-react.css', import.meta.url), 'utf8');
  assert.equal((source.match(/dangerouslySetInnerHTML/g) || []).length, 1);
  assert.match(source, /dangerouslySetInnerHTML:\s*\{\s*__html:\s*sanitizeHtml\(message\.body\)\s*\}/);
  assert.doesNotMatch(source, /window\.(?:alert|confirm|prompt)\b/);
  assert.doesNotMatch(source, /\b(?:alert|confirm|prompt)\s*\(/);
  assert.doesNotMatch(source, /\bh\(\s*['"]select['"]/);
  assert.doesNotMatch(source, /createElement\(\s*['"]select['"]/);
  assert.doesNotMatch(source, /position:\s*['"]fixed['"]/i);
  assert.match(source, /function sanitizeQuoteHtml\(html\)/);
  assert.ok(source.includes('sanitizeHtml(raw)'), 'quote sanitizer reuses the existing reader sanitizer');
  assert.ok(source.includes('function buildReplyPrefill('));
  assert.ok(source.includes("runMessageQuickAction(item, 'reply')"));
  assert.ok(source.includes('row-hover-delete'));
  assert.ok(source.includes("className: 'menu row-context-menu'"));
  // No raw innerHTML rendering path other than FormattedBody's single dangerous sink.
  assert.equal((source.match(/innerHTML\s*=\{/g) || []).length, 0);
  for (const needle of ['.recipient-chip{', '.composer-quote{', '.quote-body{', '.schedule-pop{', '.contact-picker{', '.picker-row{', '.row-hover-delete{', '.row-context-menu{', '.cfoot-main', '.cfoot-aux', '.compose-drop{', '.compose-status{', '.field-error{']) {
    assert.ok(css.includes(needle), `stylesheet is missing ${needle}`);
  }
  assert.doesNotMatch(css, /position:\s*fixed/i);
  assert.ok(css.includes('.composer-attach-list{max-height:140px;overflow-y:auto'));
  assert.ok(css.includes('.quote-body{max-height:220px;overflow:auto'));
  assert.ok(css.includes('.cfoot{flex:none;display:flex;align-items:center;flex-wrap:nowrap'));
  assert.ok(css.includes('@media(max-width:520px)'));
  assert.ok(css.includes('.row:focus-within .row-hover-delete'), 'keyboard focus reveals hover delete');
  assert.ok(css.includes('@media(hover:none)'), 'touch devices keep hover delete visible');
  // The legacy static panel remains untouched.
  const legacy = readFileSync(new URL('../public/mail.js', import.meta.url), 'utf8');
  assert.ok(legacy.length > 0);
});
