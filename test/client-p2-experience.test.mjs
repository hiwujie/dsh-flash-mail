// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin
// Modified 2026-12-23: P2 client coverage for extended contact form, HTML source view, separate-send UI and AI guide prompts.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

function loadPlugin(fetch) {
  let loaded;
  const sandbox = { URL, URLSearchParams, console, setTimeout, clearTimeout, fetch, location: { origin: 'http://localhost', search: '' }, window: { __ModuleLoader__: { load(module) { loaded = module; } } } };
  vm.runInNewContext(readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8'), sandbox);
  const fakeReact = { createElement: (type, props, ...children) => ({ type, props, children }), useState: (value) => [typeof value === 'function' ? value() : value, () => {}], useEffect: () => {}, useRef: (value) => ({ current: value }), Fragment: 'Fragment' };
  const plugin = loaded.factory(() => fakeReact);
  const dicts = {};
  const bind = (ns) => (key, params) => {
    let value = dicts[ns]?.en?.[key] ?? key;
    if (params) for (const [name, replacement] of Object.entries(params)) value = String(value).replace(new RegExp(`\\{${name}\\}`, 'g'), String(replacement));
    return value;
  };
  plugin.apply({ effect: (cb) => cb(), locale: { getSnapshot: () => ({ active: 'en' }), bind, register: (ns, messages) => { dicts[ns] = messages; return () => {}; }, subscribe: () => () => {} }, slots: { inject: (name, cb) => cb(), register: () => () => {} } });
  return plugin.__test;
}
function json(payload) { return { ok: true, status: 200, json: async () => payload }; }
function walk(node, fn) { if (!node || typeof node !== 'object') return; if (Array.isArray(node)) { node.forEach((item) => walk(item, fn)); return; } fn(node); if (Array.isArray(node.children)) node.children.forEach((item) => walk(item, fn)); }
function find(tree, pred) { let hit = null; walk(tree, (node) => { if (!hit && pred(node)) hit = node; }); return hit; }
function baseState(T, overrides = {}) { return { ...T.getState(), booted: true, accountLoaded: true, connected: true, account: { id: 'a1', configured: true, email: 'me@example.com' }, accounts: [{ id: 'a1', email: 'me@example.com' }], activeId: 'a1', view: 'mail', folder: 'inbox', items: [], total: 0, unread: 0, ...overrides }; }

test('contact editor shows and saves group/company/title/phone fields and group filters render', async () => {
  const calls = [];
  const T = loadPlugin(async (url, options = {}) => {
    const body = typeof options.body === 'string' ? JSON.parse(options.body) : null;
    calls.push({ url: String(url), body });
    if (String(url).includes('/api/contacts/save')) return json({ ok: true, contact: { id: 'c1', email: body.email, name: body.name, ...body } });
    return json({ ok: true });
  });
  T.ui.set(() => baseState(T));
  T.actions.openContactEditor({ id: 'c1', email: 'alice@example.com', name: 'Alice', group: 'Clients', company: 'Acme', title: 'CTO', phone: '123' });
  let tree = T.ContactEditor({ state: T.getState() });
  const inputs = [];
  walk(tree, (node) => { if (node.type === 'input') inputs.push(node); });
  assert.equal(inputs.length, 6);
  assert.equal(inputs[2].props.value, 'Clients');
  assert.equal(inputs[3].props.value, 'Acme');
  assert.equal(inputs[4].props.value, 'CTO');
  assert.equal(inputs[5].props.value, '123');
  T.actions.updateContactEditorField('company', 'Acme 2');
  assert.equal(await T.actions.saveContactEditor(), undefined);
  const save = calls.find((entry) => entry.url.includes('/api/contacts/save'));
  assert.equal(save.body.group, 'Clients');
  assert.equal(save.body.company, 'Acme 2');
  assert.equal(save.body.title, 'CTO');
  assert.equal(save.body.phone, '123');
  T.actions.openContacts();
  T.ui.set((prev) => ({ ...prev, view: 'contacts', contacts: { ...prev.contacts, loaded: true, loading: false, items: [{ id: 'c1', email: 'alice@example.com', name: 'Alice', group: 'Clients', company: 'Acme' }, { id: 'c2', email: 'bob@example.com', name: 'Bob', group: 'Vendors' }], total: 2 } }));
  tree = T.ContactsView({ state: T.getState() });
  assert.ok(find(tree, (node) => node.type === 'button' && node.props?.className?.includes('contact-group-chip') && node.children?.includes('Clients')));
  T.actions.setContactsGroup('Clients');
  tree = T.ContactsView({ state: T.getState() });
  assert.ok(JSON.stringify(tree).includes('Alice'));
  assert.equal(JSON.stringify(tree).includes('bob@example.com'), false);
});

test('HTML source view toggles without losing content and marks composer dirty', () => {
  const T = loadPlugin(async () => json({ ok: true }));
  T.ui.set(() => baseState(T));
  T.actions.openComposer({ html: '<p>Hello <b>source</b></p>', subject: 'Source test' });
  assert.equal(T.getComposerDraft().html, '<p>Hello <b>source</b></p>');
  assert.equal(T.actions.toggleComposeSource(), true);
  assert.equal(T.getState().composeSource, true);
  const tree = T.Composer({ state: T.getState() });
  const source = find(tree, (node) => node.type === 'textarea' && String(node.props?.className || '').includes('compose-html-source'));
  assert.ok(source);
  assert.equal(source.props.defaultValue, '<p>Hello <b>source</b></p>');
  assert.ok(find(tree, (node) => node.type === 'button' && node.props?.className?.includes('fmt-source') && node.props['aria-pressed'] === 'true'));
  assert.equal(T.actions.toggleComposeSource(), true);
  assert.equal(T.getComposerDraft().html, '<p>Hello <b>source</b></p>');
  assert.equal(T.composerFields().html.includes('Hello <b>source</b>'), true);
});

test('separate send UI persists the flag, disables scheduling and keeps failed recipients on partial success', async () => {
  const calls = [];
  const T = loadPlugin(async (url, options = {}) => {
    const href = String(url);
    const body = typeof options.body === 'string' ? JSON.parse(options.body) : null;
    calls.push({ href, method: options.method || 'GET', body });
    if (href.includes('/api/drafts/save')) return json({ ok: true, draft: { id: 'd1', accountId: 'a1', to: body.to || [], cc: [], bcc: [], subject: body.subject || '', text: body.text || '', html: body.html || '', attachments: [], separate: Boolean(body.separate) } });
    if (href.includes('/api/drafts/send')) return json({ ok: true, partial: true, accepted: 1, sentRecipients: ['a@example.com'], failedRecipients: [{ email: 'fail@example.com', error: 'SMTP nope' }], draftId: 'd1' });
    if (href.includes('/api/drafts')) return json({ ok: true, drafts: [] });
    if (href.includes('/api/signature')) return json({ ok: true, signature: '' });
    return json({ ok: true });
  });
  T.ui.set(() => baseState(T));
  T.actions.openComposer({ to: 'a@example.com, fail@example.com', subject: 'Separate', text: 'Body', mode: 'text' });
  assert.equal(T.actions.setSeparateSend(true), true);
  assert.equal(T.getComposerDraft().separate, true);
  let tree = T.Composer({ state: T.getState() });
  assert.ok(find(tree, (node) => node.type === 'input' && String(node.props?.className || '').includes('compose-separate') && node.props.checked === true));
  const schedule = find(tree, (node) => node.type === 'button' && String(node.props?.className || '').includes('cfoot-schedule'));
  assert.equal(schedule.props.disabled, true);
  assert.equal(await T.actions.performComposerSchedule(new Date(Date.now() + 3600000).toISOString()), false);
  assert.equal(T.getState().composeNotice.message, T.t('compose.separateNoSchedule'));
  assert.equal(await T.actions.sendMessage(), false);
  const state = T.getState();
  assert.equal(state.composeOpen, true);
  assert.equal(state.composeNotice.kind, 'error');
  assert.match(state.composeNotice.message, /SMTP nope/);
  assert.match(state.composeNotice.message, /fail@example\.com/);
  assert.equal(T.getComposerDraft().to, 'fail@example.com');
  assert.equal(T.getComposerDraft().separate, true);
  assert.deepEqual(calls.find((call) => call.href.includes('/api/drafts/save')).body.to, ['a@example.com', 'fail@example.com']);
  assert.equal(calls.find((call) => call.href.includes('/api/drafts/save')).body.separate, true);
});

test('AI pane shows lightweight guide buttons and fallback fills chatDraft without a backend summary model', () => {
  const T = loadPlugin(async () => json({ ok: true }));
  T.ui.set(() => baseState(T));
  const tree = T.MailAssistantPane({ state: T.getState(), renderSlot: null });
  const guides = [];
  walk(tree, (node) => { if (node.type === 'button' && String(node.props?.className || '').includes('assistant-guide')) guides.push(node); });
  assert.deepEqual(JSON.parse(JSON.stringify(guides.map((node) => node.children.join('')))), JSON.parse(JSON.stringify(T.actions.CHAT_GUIDE_KEYS.map((key) => T.t(key)))));
  assert.equal(guides.length, 3);
  assert.equal(T.actions.applyChatGuide('chat.guideSummary'), false);
  assert.equal(T.getState().chatDraft, T.t('chat.guideSummary'));
});

test('POP3 account hides server-side folder/bulk/read/move/delete controls while keeping read and reply', () => {
  const T = loadPlugin(async () => json({ ok: true }));
  const account = { id: 'a1', configured: true, email: 'pop@example.com', provider: '163', providerLabel: '163 邮箱', receiveProtocol: 'pop3' };
  const msg = { id: 'pop3:abc', subject: 'POP message', from: { name: 'Alice', email: 'alice@example.com' }, receivedAt: '2026-12-22T10:00:00Z', isRead: true, isStarred: false, hasAttachments: false, bodyType: 'text', body: 'Hello', attachments: [] };
  T.ui.set(() => baseState(T, {
    account,
    unread: 0,
    items: [msg],
    total: 1,
    selectedId: 'pop3:abc',
    message: msg,
    reading: true,
    folders: { ...T.getState().folders, loaded: true, supported: true, items: [{ path: 'INBOX', key: 'inbox', protected: true, unreadCount: 0, totalCount: 1 }], delimiter: '/' },
  }));
  const folders = T.Folders({ state: T.getState() });
  const nav = [];
  walk(folders, (node) => { if (node.type === 'button' && String(node.props?.className || '').includes('navitem')) nav.push(node.props.className); });
  assert.equal(nav.some((name) => name.includes('star-folder')), false);
  assert.equal(nav.some((name) => name.includes('manage-folders')), false);
  assert.equal(nav.filter((name) => name.includes('folder') && !name.includes('utility')).length <= 1, true);
  const list = T.ListPane({ state: T.getState() });
  assert.equal(find(list, (node) => node.props?.className === 'mail-select-all'), null);
  assert.equal(find(list, (node) => String(node.props?.className || '').includes('mark-all-read')), null);
  const filters = [];
  walk(list, (node) => { if (node.type === 'button' && String(node.props?.className || '').startsWith('filter')) filters.push(node); });
  assert.equal(filters.length, 1);
  assert.equal(find(list, (node) => node.type === 'input' && node.props?.type === 'checkbox'), null);
  assert.equal(find(list, (node) => node.type === 'button' && String(node.props?.className || '').includes('row-delete')), null);
  assert.ok(find(list, (node) => String(node.props?.className || '').includes('pop3-note')));
  const reader = T.Reader({ state: T.getState() });
  assert.equal(find(reader, (node) => String(node.props?.className || '').includes('reader-mark-read')), null);
  const readerText = JSON.stringify(reader);
  assert.equal(readerText.includes(T.t('message.moveTo')), false);
  assert.equal(readerText.includes(T.t('reader.delete')), false);
  assert.ok(readerText.includes(T.t('reader.reply')));
  assert.ok(readerText.includes(T.t('reader.forward')));
});

test('setup validates POP3 fields and explains Gmail and Outlook limits without OAuth controls', async () => {
  const T = loadPlugin(async () => json({ ok: true }));
  T.ui.set(() => baseState(T));
  const providers = [
    { id: 'gmail', kind: 'imap', label: 'Gmail', imap: { host: 'imap.gmail.com', port: 993 }, smtp: { host: 'smtp.gmail.com', port: 465 } },
    { id: 'outlook', kind: 'imap', label: 'Outlook', imap: { host: 'outlook.office365.com', port: 993 }, smtp: { host: 'smtp.office365.com', port: 587 } },
    { id: '163', kind: 'imap', label: '163', imap: { host: 'imap.163.com', port: 993 }, smtp: { host: 'smtp.163.com', port: 465 }, pop3: { host: 'pop.163.com', port: 995 } },
  ];
  const pop3Payload = {
    email: 'pop@163.com', provider: '163', password: 'auth', receiveProtocol: 'pop3',
    pop3Host: 'pop.163.com', pop3Port: 995, smtpHost: 'smtp.163.com', smtpPort: 465,
  };
  assert.equal(T.validateSetupPayload(pop3Payload, { providers }), '');
  assert.equal(T.validateSetupPayload({ ...pop3Payload, pop3Host: '' }, { providers }), T.t('setup.needServer'));
  T.ui.set((prev) => ({ ...prev, providers }));
  T.actions.showSetup({ provider: 'gmail', email: 'user@example.com' }, { mode: 'add' });
  let tree = T.SetupView({ state: T.getState() });
  let warning = find(tree, (node) => String(node.props?.className || '').includes('setup-provider-warning'));
  assert.equal(warning.children.join(''), T.t('setup.oauthUnavailable.gmail'));
  assert.ok(find(tree, (node) => node.type === 'input' && node.props?.type === 'password' && node.props?.placeholder === T.t('setup.passwordPlaceholder')));
  assert.equal(find(tree, (node) => String(node.props?.className || '').includes('setup-oauth')), null);
  assert.equal(find(tree, (node) => node.type === 'button' && /OAuth/i.test(JSON.stringify(node.children || ''))), null);
  const gmailPayload = T.actions.setupPayload();
  assert.equal('authKind' in gmailPayload, false);
  assert.equal('oauthClientId' in gmailPayload, false);
  assert.equal('oauthClientSecret' in gmailPayload, false);

  T.actions.setSetupProvider('outlook');
  tree = T.SetupView({ state: T.getState() });
  warning = find(tree, (node) => String(node.props?.className || '').includes('setup-provider-warning'));
  assert.equal(warning.children.join(''), T.t('setup.oauthUnavailable.outlook'));

  T.actions.setSetupProvider('163');
  tree = T.SetupView({ state: T.getState() });
  assert.equal(find(tree, (node) => String(node.props?.className || '').includes('setup-provider-warning')), null);

  T.actions.showSetup({
    id: 'a1', provider: 'gmail', email: 'legacy@example.com', removedAuth: 'oauth2',
    imapHost: 'imap.gmail.com', smtpHost: 'smtp.gmail.com',
  }, { mode: 'edit' });
  tree = T.SetupView({ state: T.getState() });
  assert.equal(find(tree, (node) => String(node.props?.className || '').includes('setup-removed-note')).children.join(''), T.t('setup.oauthRemoved'));
  await T.actions.runSetupTest();
  assert.equal(T.getState().setup.status.message, T.t('setup.needPassword'));
});

test('UI polish: single reading primary, compact rows without preview, text mark-all label and stronger resize-safe styles', () => {
  const T = loadPlugin(async () => json({ ok: true }));
  T.ui.set(() => baseState(T, { selectedId: 'm1' }));
  let top = T.Topbar({ state: T.getState() });
  const receiveBtn = find(top, (node) => node.type === 'button' && String(node.props?.className || '').includes('receive-main'));
  assert.ok(receiveBtn);
  assert.equal(receiveBtn.props.className.includes('primary'), false);
  let composeBtn = find(top, (node) => node.type === 'button' && JSON.stringify(node.children || '').includes(T.t('topbar.compose')));
  assert.ok(composeBtn);
  assert.equal(composeBtn.props.className.includes('primary'), false, 'reading mode leaves Reply as the primary action');
  T.ui.set((prev) => ({ ...prev, selectedId: '' }));
  top = T.Topbar({ state: T.getState() });
  composeBtn = find(top, (node) => node.type === 'button' && JSON.stringify(node.children || '').includes(T.t('topbar.compose')));
  assert.ok(composeBtn.props.className.includes('primary'), 'New mail is primary when no message is open');
  const withPreview = T.MessageRow({ item: { id: 'm1', subject: 'S', from: { email: 'a@example.com' }, isRead: true, preview: 'preview text' } });
  assert.ok(String(withPreview.props.className).includes('has-snippet'));
  const noPreview = T.MessageRow({ item: { id: 'm2', subject: 'S', from: { email: 'a@example.com' }, isRead: true, preview: '' } });
  assert.equal(String(noPreview.props.className).includes('has-snippet'), false);
  T.ui.set((prev) => ({ ...prev, view: 'mail', folder: 'inbox', items: [], unconfiguredNotice: '' }));
  const list = T.ListPane({ state: T.getState() });
  assert.ok(find(list, (node) => node.type === 'button' && String(node.props?.className || '').includes('mark-all-read')));
  const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8');
  for (const needle of ['function normalizeIncomingHtml', 'normalizeIncomingHtml(template.content)', 'has-snippet', 'if (!state.hasMore && !state.loading && !state.loadingMore) return null;', "className: 'btn mark-all-read'", "t('list.markAllReadShort')", 'row-hover-delete', 'row-context-menu']) {
    assert.ok(source.includes(needle), `client missing UI polish wiring: ${needle}`);
  }
  const css = readFileSync(new URL('../public/mail-react.css', import.meta.url), 'utf8');
  for (const needle of [
    '.readerbody .mailbody{width:100%;max-width:680px;margin:0 auto}',
    '.mailbody p{margin:0 0 16px}',
    '.mailbody small, .dsh-flash-mail-root .mailbody font{font-size:inherit}',
    '.row:not(.has-snippet){padding-top:10px;padding-bottom:10px}',
    '.row-hover-delete{width:26px;height:26px;',
    '.listpane{display:flex;flex-direction:column;min-width:0;position:relative;border-right:1px solid var(--dsw-alias-border-l3)',
    'width:clamp(300px,26vw,380px)',
    '.utility-dock{flex:0 1 auto;max-height:100%;overflow-y:auto',
  ]) assert.ok(css.includes(needle), `CSS missing UI polish rule: ${needle}`);
});

test('one-click Mark as spam moves to the server Junk folder, hides for POP3 and reports a specific toast', async () => {
  const calls = [];
  const T = loadPlugin(async (url, options = {}) => {
    const href = String(url);
    const body = typeof options.body === 'string' ? JSON.parse(options.body) : null;
    calls.push({ href, method: options.method || 'GET', body });
    if (href.includes('/api/move')) return json({ ok: true, id: 'm-junk' });
    if (href.includes('/api/status')) return json({ ok: true, connected: false, unreadCount: 0, account: { id: 'a1', configured: true, email: 'me@example.com' } });
    if (href.includes('/api/folders')) return json({ ok: true, folders: [], delimiter: '/' });
    if (href.includes('/api/unread')) return json({ ok: true, unreadCount: 0 });
    return json({ ok: true });
  });
  const account = { id: 'a1', configured: true, email: 'me@example.com', provider: 'gmail', providerLabel: 'Gmail' };
  const msg = { id: 'm1', subject: 'Suspicious', from: { name: 'Sender', email: 'sender@example.com' }, receivedAt: '2026-12-22T10:00:00Z', isRead: true, isStarred: false, bodyType: 'TEXT', body: 'Hi', attachments: [] };
  const folders = { ...T.getState().folders, loaded: true, supported: true, delimiter: '/', items: [
    { path: 'INBOX', key: 'inbox', name: 'INBOX', specialUse: '\Inbox' },
    { path: '[Gmail]/Spam', name: 'Spam', specialUse: '\Junk' },
  ] };
  T.ui.set(() => baseState(T, { account, folders, items: [msg], total: 1, selectedId: 'm1', message: msg, reading: true, menus: { ...T.getState().menus, readerMore: true } }));
  let tree = T.Reader({ state: T.getState() });
  const spam = find(tree, (node) => node.type === 'button' && String(node.props?.className || '').includes('reader-spam'));
  assert.ok(spam);
  assert.equal(nodeText(spam).includes(T.t('message.markSpam')), true);
  spam.props.onClick();
  for (let i = 0; i < 80 && T.getState().pending.move; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.ok(calls.some((call) => call.href.endsWith('/api/move') && call.body.id === 'm1' && call.body.to === '[Gmail]/Spam'));
  assert.equal(T.getState().toast.message, T.t('toast.spamDone', { count: 1 }));
  assert.equal(T.getState().selectedId, '');
  assert.equal(T.getState().items.length, 0);
  // POP3 and accounts without a Junk folder hide the action.
  T.ui.set((prev) => ({ ...prev, account: { ...account, receiveProtocol: 'pop3' }, menus: { ...prev.menus, readerMore: true }, items: [msg], selectedId: 'm1', message: msg }));
  assert.equal(find(T.Reader({ state: T.getState() }), (node) => node.type === 'button' && String(node.props?.className || '').includes('reader-more-btn')), null);
  T.ui.set((prev) => ({ ...prev, account, folders: { ...folders, items: [{ path: 'INBOX', key: 'inbox', name: 'INBOX', specialUse: '\Inbox' }] }, menus: { ...prev.menus, readerMore: true } }));
  assert.equal(find(T.Reader({ state: T.getState() }), (node) => node.type === 'button' && String(node.props?.className || '').includes('reader-spam')), null);
});

test('Topbar has no mail title, places Receive then Compose immediately after the + button, and labels AI as AI协助', () => {
  const T = loadPlugin(async () => json({ ok: true }));
  T.ui.set(() => baseState(T, { view: 'mail', pending: { ...T.getState().pending, receive: false }, chatOpen: false }));
  const tree = T.Topbar({ state: T.getState() });
  assert.equal(tree.type, 'header');
  const children = (Array.isArray(tree.children) ? tree.children : [tree.children]).filter(Boolean);
  const classOf = (node) => String(node?.props?.className || '');
  const brand = children.find((node) => classOf(node) === 'brand');
  assert.ok(brand);
  assert.equal(find(brand, (node) => node.type === 'h1'), null, 'brand text 邮件 is removed');
  const order = [];
  walk(tree, (node) => {
    if (node.type === 'button') {
      const cls = classOf(node);
      if (cls.includes('account-add')) order.push('plus');
      else if (cls.includes('receive-main')) order.push('receive');
      else if (JSON.stringify(node.children || '').includes(T.t('topbar.compose'))) order.push('compose');
      else if (cls.includes('ai-toggle')) order.push('ai');
    }
    if (classOf(node) === 'search') order.push('search');
  });
  assert.deepEqual(order.slice(0, 4), ['plus', 'receive', 'compose', 'search']);
  assert.equal(order.indexOf('ai') > order.indexOf('search'), true);
  const ai = find(tree, (node) => node.type === 'button' && classOf(node).includes('ai-toggle'));
  assert.ok(JSON.stringify(ai.children || '').includes('AI Assist'));
  assert.equal(T.dictionaries.en['chat.label'], 'AI Assist');
  assert.equal(T.dictionaries.zh['chat.label'], 'AI协助');
  // The two moved actions are DOM siblings after the account switch, before the flexible spacer/search.
  const direct = children.map(classOf);
  const accountIndex = direct.indexOf('accountswitch');
  const receiveIndex = direct.indexOf('receive-split');
  const composeIndex = direct.findIndex((name, index) => index > receiveIndex && name.startsWith('btn'));
  assert.ok(accountIndex >= 0 && accountIndex < receiveIndex);
  assert.equal(composeIndex, receiveIndex + 1, 'Compose follows Receive directly in the topbar flex group');
});

function nodeText(node) {
  if (node === null || node === undefined) return '';
  if (typeof node !== 'object') return String(node);
  if (Array.isArray(node)) return node.map(nodeText).join(' ');
  return nodeText(node.children);
}


test('reader header puts star beside subject and Forward/Reply/ReplyAll/More on the right', () => {
  const T = loadPlugin(async () => json({ ok: true }));
  const message = {
    id: 'm-header', subject: '关于技术专家、行业总监和集成交付总监履职考核安排的通知', from: { name: '应仲平', email: 'yingzhongping@example.com' },
    to: [{ name: 'Me', email: 'me@example.com' }],
    cc: [{ name: 'Alice', email: 'alice@example.com' }, { name: 'Bob', email: 'bob@example.com' }], bcc: [],
    receivedAt: '2026-12-14T09:19:00Z', isRead: true, isStarred: false, bodyType: 'TEXT', body: 'Body',
    attachments: [{ id: 'f1', name: '2026年人力资源部（党委组织部）通讯录.xlsx', size: 12000, contentType: 'application/vnd.ms-excel' }],
  };
  T.ui.set(() => baseState(T, {
    account: { id: 'a1', configured: true, email: 'me@example.com' }, accounts: [{ id: 'a1', configured: true, email: 'me@example.com' }],
    selectedId: 'm-header', message, items: [message], total: 1, attachmentStates: {}, recipientsExpanded: false,
    folders: { ...T.getState().folders, loaded: true, supported: true, delimiter: '/', items: [
      { path: 'INBOX', key: 'inbox', name: 'INBOX', specialUse: '\Inbox' },
      { path: 'Junk', name: 'Junk', specialUse: '\Junk' },
    ] },
  }));
  let reader = T.Reader({ state: T.getState() });
  assert.ok(String(reader.props.className).includes('has-attachments'));
  assert.equal(find(reader, (node) => node.props?.className === 'readerfoot'), null, 'footer actions were removed');
  const header = find(reader, (node) => node.props?.className === 'readerhead');
  assert.ok(header);
  const subjectLine = find(header, (node) => node.props?.className === 'subject-line');
  assert.ok(subjectLine);
  assert.ok(find(subjectLine, (node) => node.type === 'h2'));
  assert.ok(find(subjectLine, (node) => String(node.props?.className || '').includes('reader-star')), 'star sits beside subject');
  const acts = find(header, (node) => node.props?.className === 'acts');
  assert.ok(acts);
  const actionClasses = acts.children.filter((node) => node?.type === 'button').map((node) => (node.props?.className || '').split(' ').find((part) => part.startsWith('reader-')));
  assert.deepEqual(actionClasses, ['reader-forward', 'reader-reply', 'reader-reply-all']);
  assert.equal(find(acts, (node) => String(node.props?.className || '').includes('reader-mark-read')), null);
  assert.ok(find(acts, (node) => String(node.props?.className || '').includes('reader-more-btn')));
  const time = find(header, (node) => String(node.props?.className || '').includes('time'));
  assert.ok(time);
  assert.equal(nodeText(time).includes('to me'), false);
  const recipientLine = find(header, (node) => node.props?.className === 'recipient-line');
  assert.ok(recipientLine);
  assert.ok(nodeText(recipientLine).replace(/\s+/g, ' ').includes('To: me'));
  const toggle = find(recipientLine, (node) => String(node.props?.className || '').includes('recipient-toggle'));
  assert.ok(toggle);
  toggle.props.onClick();
  T.ui.set((prev) => ({ ...prev, menus: { ...prev.menus, readerMore: true } }));
  reader = T.Reader({ state: T.getState() });
  assert.ok(nodeText(find(reader, (node) => node.props?.className === 'recipient-line')).includes('Alice'));
  const moreMenu = find(reader, (node) => String(node.props?.className || '').includes('reader-more-menu'));
  assert.ok(moreMenu);
  for (const cls of ['reader-mark-read', 'reader-spam', 'reader-move', 'reader-delete']) {
    assert.ok(find(moreMenu, (node) => node.type === 'button' && String(node.props?.className || '').includes(cls)), `More menu missing ${cls}`);
  }
  const card = T.Attachments({ message, states: {}, allBusy: false });
  assert.ok(find(card, (node) => String(node.props?.className || '').includes('file-badge excel')));
  assert.equal(nodeText(card).includes(T.t('reader.fileExcel')), true);
  assert.equal(nodeText(card).includes('application/vnd.ms-excel'), false);
  assert.equal(find(card, (node) => String(node.props?.className || '').includes('attach-download-all')), null, 'one attachment keeps its direct original-file download');
  const multi = T.Attachments({ message: { ...message, attachments: [...message.attachments, { id: 'f2', name: 'readme.pdf', size: 100, contentType: 'application/pdf' }] }, states: {}, archive: { status: 'packing' } });
  const all = find(multi, (node) => node.type === 'button' && String(node.props?.className || '').includes('attach-download-all'));
  assert.equal(all.props.title, T.t('reader.archiving', { count: 2 }));
  assert.equal(nodeText(all).trim(), '', 'a busy archive button contains only a spinner; ZIP is shown when idle');
  const css = readFileSync(new URL('../public/mail-react.css', import.meta.url), 'utf8');
  for (const needle of [
    '.reader.has-attachments .readerhead{border-bottom:0;padding-bottom:10px}',
    '.subject-line{display:flex;align-items:center;gap:6px;min-width:0;flex:1}',
    '.rhead-top h2{font-size:16px;font-weight:650;letter-spacing:-.2px;margin:0;line-height:1.45;flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '.rhead-top .acts{margin-left:auto;display:flex;align-items:center;gap:6px;flex-shrink:0;margin-right:-6px}',
    '.reader-more{position:relative;display:inline-flex}',
    '.reader-more-menu{top:calc(100% + 6px);right:0;left:auto;min-width:190px;',
    '.reader .attach-row{display:flex;align-items:center;gap:10px;width:100%;min-height:0;flex:1;overflow:hidden}',
    '.reader .attach-download-all{position:relative;width:40px;height:40px;padding:0;margin-left:0;align-self:center;flex-shrink:0}',
    '.reader .attach-item .attach-meta strong{font-size:12px;font-weight:550;line-height:1.35;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;white-space:normal;overflow-wrap:anywhere;max-width:none}',
  ]) assert.ok(css.includes(needle), `reader header CSS missing: ${needle}`);
  assert.equal(css.includes('.readerfoot'), false);
  const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8');
  for (const needle of ['function recipientDisplay', 'function summarizeRecipientList', 'function attachmentKind', 'function toggleRecipientsExpanded', "className: `reader${attachedFiles.length ? ' has-attachments' : ''}`", 'function openRowContextMenu', 'function RowContextMenu', 'reader-more-menu']) {
    assert.ok(source.includes(needle), `reader header wiring missing: ${needle}`);
  }
  assert.equal(T.dictionaries.zh['reader.recipientTo'], '收件人：');
  assert.equal(T.dictionaries.zh['reader.fileExcel'], 'Excel 表格');
});
