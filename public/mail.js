// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin
// Modified 2026-12-21: project link points at the @hiwujie/dsh-exchange-mail fork repository.

/**
 * Mailbox panel runtime. Every request goes to this plugin's own Host route
 * (`/dsh-exchange-mail/api/*`); nothing is sent to a third party.
 *
 * The panel is deliberately framework-free: it is a same-origin page mounted in
 * an iframe by `lib/client.js`, and all visible text comes from `i18n.js`.
 */
(() => {
  'use strict';

  const i18n = window.MailI18n;
  if (!i18n) return;
  const t = (key, vars) => i18n.t(key, vars);
  const locale = () => (i18n.getLang() === 'zh' ? 'zh-CN' : 'en-US');

  const PREFIX = '/dsh-exchange-mail';
  const API = new URL(`${PREFIX}/api/`, location.origin);
  const GITHUB_URL = 'https://github.com/hiwujie/dsh-exchange-mail';
  const params = new URLSearchParams(location.search);
  const demo = params.get('demo') === '1';
  const PAGE_SIZE = 30;

  const state = {
    folder: 'inbox',
    filter: 'all',
    query: '',
    items: [],
    total: 0,
    selectedId: '',
    account: null,
    accounts: [],
    activeId: '',
    providers: [],
    connected: false,
    unread: 0,
    syncedAt: '',
    status: null,
    setupAccount: null,
    setupMode: 'add',
    setupProvider: 'gmail',
    providerTouched: false,
    message: null,
    loading: false,
    loadingMore: false,
    hasMore: true,
    epoch: 0,
    listEpoch: 0,
    readEpoch: 0,
    reloadSeq: 0,
    listError: null,
    setupTestSeq: 0,
  };

  const $ = (selector) => document.querySelector(selector);
  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const icon = (name) => {
    const node = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', `#${name}`);
    node.append(use);
    return node;
  };

  // ---- Theme ---------------------------------------------------------------
  // The Host passes the theme through the iframe URL and postMessage; the OS is
  // only a fallback when the panel is opened directly (demo mode).
  function setTheme(theme) {
    document.documentElement.dataset.theme = theme;
  }
  const systemTheme = matchMedia('(prefers-color-scheme: dark)');
  const initialTheme = params.get('theme');
  setTheme(initialTheme === 'dark' || initialTheme === 'light' ? initialTheme : systemTheme.matches ? 'dark' : 'light');
  systemTheme.addEventListener('change', (event) => {
    if (!document.documentElement.dataset.themeLocked) setTheme(event.matches ? 'dark' : 'light');
  });

  // ---- Requests ------------------------------------------------------------
  async function api(path, options = {}) {
    const headers = { ...(options.headers || {}) };
    if (options.body) headers['content-type'] = 'application/json';
    const response = await fetch(new URL(path, API), { ...options, cache: 'no-store', headers });
    let payload = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }
    if (!response.ok || payload?.error) {
      const error = new Error(payload?.error?.message || t('error.UNKNOWN', { status: response.status }));
      error.code = payload?.error?.code || 'HTTP';
      error.status = response.status;
      throw error;
    }
    return payload;
  }

  function localizeError(error) {
    const key = `error.${error?.code}`;
    const table = i18n.dictionaries[i18n.getLang()] || i18n.dictionaries.en;
    if (Object.hasOwn(table, key) || Object.hasOwn(i18n.dictionaries.en, key)) {
      return t(key, { status: error?.status });
    }
    return error?.message || t('error.INTERNAL');
  }

  let toastTimer = 0;
  function toast(message, isError = false) {
    const node = $('#toast');
    node.textContent = message;
    node.classList.toggle('error', isError);
    node.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => node.classList.remove('show'), 2600);
  }

  // ---- Formatting ----------------------------------------------------------
  function formatTime(value) {
    if (!value) return '';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    const now = new Date();
    if (date.toDateString() === now.toDateString()) {
      return new Intl.DateTimeFormat(locale(), { hour: '2-digit', minute: '2-digit', hour12: false }).format(date);
    }
    const yesterday = new Date(now);
    yesterday.setDate(now.getDate() - 1);
    if (date.toDateString() === yesterday.toDateString()) return t('time.yesterday');
    return new Intl.DateTimeFormat(
      locale(),
      i18n.getLang() === 'zh' ? { month: '2-digit', day: '2-digit' } : { month: 'short', day: 'numeric' },
    ).format(date);
  }

  function formatDateTime(value) {
    if (!value) return '';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return String(value);
    const options = i18n.getLang() === 'zh'
      ? { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }
      : { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false };
    return new Intl.DateTimeFormat(locale(), options).format(date);
  }

  function formatSize(size) {
    const value = Number(size || 0);
    if (value < 1024) return `${value} B`;
    if (value < 1024 * 1024) return `${Math.round(value / 1024)} KB`;
    return `${(value / 1024 / 1024).toFixed(1)} MB`;
  }

  function initial(name, email) {
    const source = (name || email || '?').trim();
    const first = source.slice(0, 1);
    return /[a-z]/i.test(first) ? first.toUpperCase() : first;
  }

  function avatarClass(seed) {
    const palette = ['b', 'g', 'a', 'r', ''];
    let hash = 0;
    for (const char of String(seed || '')) hash = (hash + char.codePointAt(0)) % 997;
    return palette[hash % palette.length];
  }

  // ---- In-app dialog -------------------------------------------------------
  // Native confirm()/prompt() are deliberately not used: the Host forbids
  // browser chrome inside a panel, and native dialogs cannot be styled.
  let activeDialog = null;

  function openDialog({ title, body = '', confirm = t('dialog.confirm'), cancel = t('dialog.cancel'), danger = false, input = null, placeholder = '', validate = null, openUrl = '' }) {
    return new Promise((resolve) => {
      if (activeDialog) activeDialog.close(null);
      const root = $('#dialog');
      const titleNode = $('#dialog-title');
      const bodyNode = $('#dialog-body');
      const errorNode = $('#dialog-error');
      const inputNode = $('#dialog-input');
      const cancelNode = $('#dialog-cancel');
      const confirmNode = $('#dialog-confirm');
      const previousFocus = document.activeElement;

      titleNode.textContent = title;
      bodyNode.textContent = body;
      errorNode.hidden = true;
      errorNode.textContent = '';
      inputNode.hidden = input === null;
      inputNode.value = input === null ? '' : String(input);
      inputNode.placeholder = placeholder;
      cancelNode.textContent = cancel;
      confirmNode.textContent = confirm;
      confirmNode.classList.toggle('danger', danger);
      confirmNode.classList.toggle('primary', !danger);
      root.hidden = false;

      let settled = false;
      const close = (value) => {
        if (settled) return;
        settled = true;
        root.hidden = true;
        activeDialog = null;
        document.removeEventListener('keydown', onKeyDown, true);
        root.removeEventListener('click', onBackdrop);
        confirmNode.removeEventListener('click', onConfirm);
        cancelNode.removeEventListener('click', onCancel);
        if (previousFocus instanceof HTMLElement) previousFocus.focus();
        resolve(value);
      };
      const showError = (message) => {
        errorNode.textContent = message;
        errorNode.hidden = false;
      };
      const onConfirm = () => {
        const value = inputNode.hidden ? true : inputNode.value.trim();
        if (validate) {
          const problem = validate(value);
          if (problem) {
            showError(problem);
            inputNode.focus();
            return;
          }
        }
        if (openUrl) {
          // A synthetic anchor click inside the user's click/Enter handler is
          // less likely to be blocked by the popup blocker than window.open().
          const link = document.createElement('a');
          link.href = openUrl;
          link.target = '_blank';
          link.rel = 'noopener noreferrer';
          document.body.append(link);
          link.click();
          link.remove();
        }
        close(value);
      };
      const onCancel = () => close(null);
      const onBackdrop = (event) => {
        if (event.target === root) close(null);
      };
      const onKeyDown = (event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          close(null);
        } else if (event.key === 'Enter' && !inputNode.hidden && event.target === inputNode) {
          event.preventDefault();
          event.stopPropagation();
          onConfirm();
        }
      };

      activeDialog = { close };
      confirmNode.addEventListener('click', onConfirm);
      cancelNode.addEventListener('click', onCancel);
      root.addEventListener('click', onBackdrop);
      document.addEventListener('keydown', onKeyDown, true);
      (inputNode.hidden ? (danger ? cancelNode : confirmNode) : inputNode).focus();
    });
  }

  // ---- Account bar ---------------------------------------------------------
  function renderAccount(status) {
    const safe = status || { account: {}, connected: false, unreadCount: 0 };
    state.status = safe;
    state.account = safe.account || {};
    const protocol = state.account.kind === 'ews' ? 'EWS' : 'IMAP';
    $('#protocol-label').textContent = protocol === 'EWS' ? 'EWS · NTLM' : 'IMAP · SMTP';
    state.connected = Boolean(safe.connected);
    state.syncedAt = safe.syncedAt || '';
    const email = state.account.email || '';
    if (!state.account.configured) {
      $('#account-line').textContent = t('app.notConfigured');
    } else if (state.connected) {
      $('#account-line').textContent = t('app.connected', { protocol });
    } else {
      $('#account-line').textContent = t('app.connectionFailed', { protocol });
    }
    if (safe.connected || !state.account.configured) state.unread = Number(safe.unreadCount || 0);
    $('#account-state').textContent = state.connected ? t('folders.connected') : t('folders.disconnected');
    $('#account-state-row').classList.toggle('off', !state.connected);
    renderUnreadBadge();
    $('#env-user').textContent = email || t('folders.notConfigured');
    $('#sync-time').textContent = safe.syncedAt ? formatTime(safe.syncedAt) : '—';
    renderAccountSwitcher();
  }

  // The sidebar badge lives in the Host page; forward the shared count so it
  // updates immediately after reading, deleting or opening the panel.
  function notifyHostUnread() {
    try {
      if (window.parent !== window) {
        window.parent.postMessage(
          { source: 'dsh-exchange-mail-panel', type: 'unread', count: Math.max(0, Number(state.unread || 0)) },
          location.origin,
        );
      }
    } catch {
      // A cross-origin parent is not the Host panel; the local badge still works.
    }
  }

  function renderUnreadBadge() {
    const badge = $('#unread-badge');
    const unread = Math.max(0, Number(state.unread || 0));
    badge.hidden = unread <= 0;
    badge.textContent = unread.toLocaleString(locale());
    badge.title = t('list.unreadTitle', { count: unread });
    notifyHostUnread();
  }

  // Decrement locally for instant feedback, then reconcile with the server so
  // multi-device reads stay accurate.
  let unreadReconcileTimer = 0;
  function markOneRead(epoch = state.epoch) {
    if (epoch !== state.epoch) return;
    state.unread = Math.max(0, Number(state.unread || 0) - 1);
    renderUnreadBadge();
    clearTimeout(unreadReconcileTimer);
    unreadReconcileTimer = setTimeout(() => {
      if (epoch !== state.epoch) return;
      if (!demo) loadStatus().catch(() => {});
    }, 2000);
  }

  // ---- List ----------------------------------------------------------------
  function skeleton() {
    const list = $('#list');
    list.replaceChildren();
    for (let index = 0; index < 6; index += 1) {
      const row = el('div', 'skeleton-row');
      const meta = el('div');
      meta.style.display = 'grid';
      meta.style.gap = '7px';
      meta.append(el('div', 'sk line'), el('div', 'sk line short'));
      row.append(el('div', 'sk dot'), el('div', 'sk avatar'), meta, el('div', 'sk time'));
      list.append(row);
    }
  }

  function renderRow(item) {
    const row = el('article', `row${item.isRead ? '' : ' unread'}`);
    if (item.id === state.selectedId) row.classList.add('on');
    row.dataset.id = item.id;
    const mark = el('span', 'mark');
    const avatar = el('span', `avatar ${avatarClass(item.from?.email || item.subject)}`, initial(item.from?.name, item.from?.email));
    const meta = el('div', 'meta');
    const line1 = el('div', 'line1');
    const sender = item.from?.name || item.from?.email || t('list.unknownSender');
    line1.append(el('span', 'from', sender));
    const subject = el('div', 'subject');
    subject.append(el('span', '', item.subject || t('list.noSubject')));
    if (item.hasAttachments) subject.append(icon('i-clip'));
    meta.append(line1, subject);
    const preview = (item.preview || '').replace(/\s+/g, ' ').trim();
    if (preview) meta.append(el('div', 'snippet', preview));
    const right = el('div', 'right', formatTime(item.receivedAt));
    row.append(mark, avatar, meta, right);
    row.tabIndex = 0;
    row.setAttribute('role', 'button');
    const rowParts = [sender, item.subject || t('list.noSubject')];
    if (!item.isRead) rowParts.push(t('list.unread'));
    if (item.hasAttachments) rowParts.push(t('list.attach'));
    row.setAttribute('aria-label', rowParts.join(', '));
    const open = () => selectMessage(item.id).catch((error) => toast(localizeError(error), true));
    row.addEventListener('click', open);
    row.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        open();
      }
    });
    return row;
  }

  function emptyState() {
    const empty = el('div', 'empty');
    empty.append(
      el('strong', '', state.query ? t('list.emptySearchTitle') : t('list.emptyTitle')),
      el('div', '', state.query ? t('list.emptySearchHint') : t('list.emptyHint')),
    );
    return empty;
  }

  function renderFoot() {
    const foot = $('#listfoot');
    const text = $('#listfoot-text');
    const spin = foot.querySelector('.spin');
    const retry = $('#listfoot-retry');
    if (state.loading || state.loadingMore) {
      spin?.removeAttribute('hidden');
      retry.hidden = true;
      text.textContent = state.loading ? t('list.loading') : t('list.loadingMore');
      return;
    }
    spin?.setAttribute('hidden', '');
    if (state.listError) {
      retry.hidden = !state.items.length;
      text.textContent = state.items.length ? localizeError(state.listError) : '';
      return;
    }
    retry.hidden = true;
    text.textContent = state.hasMore
      ? t('list.summaryMore', { total: state.total, loaded: state.items.length })
      : t('list.summaryDone', { total: state.total });
  }

  function errorState(error) {
    const empty = el('div', 'empty error');
    empty.setAttribute('role', 'alert');
    const inner = el('div');
    inner.append(
      el('strong', '', t('list.errorTitle')),
      el('div', '', t('list.errorHint')),
      el('div', 'error-detail', localizeError(error)),
    );
    const actions = el('div', 'error-actions');
    const retry = el('button', 'btn primary');
    retry.type = 'button';
    retry.textContent = t('list.retry');
    retry.addEventListener('click', () => reloadMailbox());
    const settings = el('button', 'btn');
    settings.type = 'button';
    settings.textContent = t('list.errorSettings');
    settings.addEventListener('click', () => showSetup(state.account || {}, { mode: state.account?.configured ? 'edit' : 'add' }));
    actions.append(retry, settings);
    inner.append(actions);
    empty.append(inner);
    return empty;
  }

  function renderList({ appendFrom = -1 } = {}) {
    const list = $('#list');
    if (appendFrom < 0) {
      list.replaceChildren();
      if (!state.items.length) list.append(state.listError ? errorState(state.listError) : emptyState());
      for (const item of state.items) list.append(renderRow(item));
    } else {
      for (const item of state.items.slice(appendFrom)) list.append(renderRow(item));
    }
    renderFoot();
  }

  async function loadList({ reset = true, force = false } = {}) {
    if (reset) {
      state.listEpoch += 1;
      state.loading = true;
      state.loadingMore = false;
      state.items = [];
      state.total = 0;
      state.hasMore = true;
      skeleton();
    } else {
      if (!state.hasMore || state.loading || state.loadingMore || state.listError) return false;
      state.loadingMore = true;
    }
    state.listError = null;
    renderFoot();
    const listEpoch = state.listEpoch;
    const before = state.items.length;
    try {
      if (demo) {
        await new Promise((resolve) => setTimeout(resolve, 160));
        if (listEpoch !== state.listEpoch) return false;
        const all = demoMessages().filter((item) => demoMatches(item));
        state.items = state.items.concat(all.slice(before, before + PAGE_SIZE));
        state.total = all.length;
      } else {
        const query = new URLSearchParams({
          folder: state.folder,
          q: state.query,
          filter: state.filter,
          offset: String(before),
          limit: String(PAGE_SIZE),
        });
        if (force) query.set('refresh', '1');
        const result = await api(`messages?${query}`);
        if (listEpoch !== state.listEpoch) return false;
        state.items = state.items.concat(result.items || []);
        state.total = Number(result.total ?? state.items.length);
      }
      state.hasMore = state.items.length < state.total;
      state.loading = false;
      state.loadingMore = false;
      renderList({ appendFrom: reset ? -1 : before });
      // Fill the viewport when the first page is shorter than the list area.
      requestAnimationFrame(maybeLoadMore);
      return true;
    } catch (error) {
      if (listEpoch !== state.listEpoch) return false;
      state.loading = false;
      state.loadingMore = false;
      state.listError = error;
      if (reset) {
        state.items = [];
        state.total = 0;
        state.hasMore = false;
        renderList();
      } else {
        renderFoot();
      }
      return false;
    }
  }

  function maybeLoadMore() {
    const list = $('#list');
    if (!list || !state.hasMore || state.loading || state.loadingMore || state.listError) return;
    if (list.scrollTop + list.clientHeight >= list.scrollHeight - 240) loadList({ reset: false });
  }

  // ---- Reader --------------------------------------------------------------
  function quoteText(message) {
    const name = message.from?.name || '';
    const email = message.from?.email || '';
    return t('reader.quoteSeparator') +
      t('reader.quoteFrom', { name, email }) +
      t('reader.quoteTime', { time: formatDateTime(message.receivedAt) });
  }

  function showReader() {
    $('.workspace').classList.add('reading');
  }

  function showList() {
    $('.workspace').classList.remove('reading');
  }

  function resetReader(message = t('reader.selectTitle')) {
    state.readEpoch += 1;
    const reader = $('#reader');
    reader.classList.add('empty-reader');
    reader.replaceChildren(el('div', 'reader-empty', message));
  }

  function renderReader(message) {
    state.message = message;
    const reader = $('#reader');
    reader.classList.remove('empty-reader');
    reader.replaceChildren();

    const head = el('header', 'readerhead');
    const top = el('div', 'rhead-top');
    const back = el('button', 'iconbtn reader-back');
    back.type = 'button';
    back.title = t('reader.back');
    back.setAttribute('aria-label', t('reader.back'));
    back.append(icon('i-back'));
    back.addEventListener('click', () => {
      state.selectedId = '';
      state.message = null;
      showList();
      renderList();
      resetReader();
    });
    top.append(back, el('h2', '', message.subject || t('list.noSubject')));
    const acts = el('div', 'acts');
    const reply = el('button', 'iconbtn');
    reply.type = 'button';
    reply.title = t('reader.reply');
    reply.setAttribute('aria-label', t('reader.reply'));
    reply.append(icon('i-reply'));
    reply.addEventListener('click', () =>
      openComposer({
        to: message.from?.email || '',
        subject: t('reader.replyPrefix', { subject: message.subject || '' }),
        text: quoteText(message),
      }),
    );
    const forward = el('button', 'iconbtn');
    forward.type = 'button';
    forward.title = t('reader.forward');
    forward.setAttribute('aria-label', t('reader.forward'));
    forward.append(icon('i-forward'));
    forward.addEventListener('click', () =>
      openComposer({ subject: t('reader.forwardPrefix', { subject: message.subject || '' }), text: '' }),
    );
    acts.append(reply, forward);
    top.append(acts);

    const people = el('div', 'people');
    people.append(el('span', 'avatar', initial(message.from?.name, message.from?.email)));
    const who = el('div', 'who');
    const strong = el('b', '', message.from?.name || message.from?.email || t('list.unknownSender'));
    who.append(strong);
    if (message.from?.email) who.append(el('span', 'addr', `<${message.from.email}>`));
    people.append(who, el('span', 'time', t('reader.toMe', { time: formatDateTime(message.receivedAt) })));
    head.append(top, people);

    const body = el('div', 'readerbody');
    body.append(renderBody(message));
    const attachments = renderAttachments(message);
    if (attachments) body.append(attachments);

    const foot = el('footer', 'readerfoot');
    const replyButton = el('button', 'btn primary');
    replyButton.type = 'button';
    replyButton.append(icon('i-reply'), document.createTextNode(t('reader.reply')));
    replyButton.addEventListener('click', () => reply.click());
    const forwardButton = el('button', 'btn');
    forwardButton.type = 'button';
    forwardButton.append(icon('i-forward'), document.createTextNode(t('reader.forward')));
    forwardButton.addEventListener('click', () => forward.click());
    const deleteButton = el('button', 'btn danger');
    deleteButton.type = 'button';
    deleteButton.append(icon('i-trash'), document.createTextNode(t('reader.delete')));
    deleteButton.addEventListener('click', () => deleteMessage(message, deleteButton));
    foot.append(replyButton, forwardButton, deleteButton, el('span', 'spacer'));
    const pill = el('span', 'pill green');
    const protocol = state.account?.kind === 'ews' ? 'EWS' : 'IMAP';
    pill.append(el('i', 'dot'), document.createTextNode(t('reader.connected', { protocol })));
    foot.append(pill, el('span', 'hint', t('reader.footer', { protocol })));

    reader.append(head, body, foot);
  }

  // Render the body straight into the DOM (no iframe): strip scripts, styles and
  // inline styling first, then apply our own typography so light and dark
  // themes, font size and line height match the panel.
  const DROP_TAGS = 'script,style,link,meta,title,base,iframe,object,embed,form,input,button,textarea,select,video,audio,noscript,svg,math,canvas,template';
  // Legacy mail hardcodes black text and white backgrounds through presentational
  // attributes, which turns into black-on-dark here, so those attributes are dropped.
  const DROP_ATTRIBUTES = new Set(['color', 'bgcolor', 'background', 'text', 'link', 'vlink', 'alink', 'face', 'size']);
  function sanitizeHtml(html) {
    const cleaned = String(html || '')
      .replace(/<!DOCTYPE[^>]*>/gi, '')
      .replace(/<\/?(html|head|body)[^>]*>/gi, '');
    const template = document.createElement('template');
    template.innerHTML = cleaned;
    template.content.querySelectorAll(DROP_TAGS).forEach((node) => node.remove());
    for (const node of template.content.querySelectorAll('*')) {
      for (const attribute of Array.from(node.attributes)) {
        const name = attribute.name.toLowerCase();
        const value = attribute.value || '';
        if (
          name.startsWith('on') ||
          DROP_ATTRIBUTES.has(name) ||
          name === 'srcset' ||
          name === 'class' ||
          name === 'id' ||
          name === 'style'
        ) {
          node.removeAttribute(attribute.name);
          continue;
        }
        // Remote and data: images load automatically; the Host rewrites cid: references.
        if (name === 'src' && /^\s*cid:/i.test(value)) node.removeAttribute('src');
        if (name === 'src') node.setAttribute('loading', 'lazy');
        if (name === 'href' && /^\s*(javascript|data):/i.test(value)) node.removeAttribute('href');
      }
      if (node.tagName === 'A' && node.getAttribute('href')) {
        node.setAttribute('target', '_blank');
        node.setAttribute('rel', 'noopener noreferrer');
      }
    }
    return template.innerHTML;
  }

  function renderBody(message) {
    const isHtml = String(message.bodyType || '').toUpperCase() === 'HTML' && Boolean(message.body);
    if (!isHtml) {
      const pre = el('pre');
      pre.style.cssText = 'white-space:pre-wrap;overflow-wrap:anywhere;font:inherit;margin:0;color:inherit';
      pre.textContent = message.body || message.preview || t('reader.noBody');
      return pre;
    }
    const body = el('div', 'mailbody');
    body.innerHTML = sanitizeHtml(message.body);
    degradeBrokenImages(body);
    return body;
  }

  // External images can require a login or be dead: replace broken ones with a short note.
  function degradeBrokenImages(container) {
    for (const image of container.querySelectorAll('img')) {
      let settled = false;
      let timer = 0;
      const replace = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        image.replaceWith(el('span', 'img-fallback', t('reader.imageUnavailable')));
      };
      image.addEventListener(
        'load',
        () => {
          settled = true;
          clearTimeout(timer);
        },
        { once: true },
      );
      image.addEventListener('error', replace, { once: true });
      // Images behind a login hang without firing an error, so treat 12s as a failure.
      timer = setTimeout(() => {
        if (!image.complete || image.naturalWidth === 0) replace();
      }, 12000);
      if (image.complete && image.naturalWidth === 0) replace();
    }
  }

  function renderAttachments(message) {
    const files = message.attachments || [];
    if (!files.length) return null;
    const block = el('section', 'attach-block');
    const count = files.length;
    block.append(el('div', 'attach-head', count === 1 ? t('reader.attachmentOne') : t('reader.attachments', { count })));
    const list = el('div', 'attach-list');
    for (const file of files) {
      const button = el('button', 'attach-item');
      button.type = 'button';
      button.append(icon('i-download'));
      const meta = el('div', 'attach-meta');
      meta.append(
        el('strong', '', file.name || 'attachment'),
        el('small', '', `${formatSize(file.size)} · ${file.contentType || 'unknown'}`),
      );
      const label = el('span', 'attach-state', t('reader.download'));
      button.append(meta, label);
      button.addEventListener('click', () => downloadAttachment(file, button, label, message.id));
      list.append(button);
    }
    block.append(list);
    return block;
  }

  // Attachments can be tens of MB, so stream them with a progress percentage and allow retry.
  async function downloadAttachment(file, button, label, itemId) {
    if (button.dataset.busy === '1') return;
    const accountEpoch = state.epoch;
    button.dataset.busy = '1';
    button.disabled = true;
    label.className = 'attach-state busy';
    label.textContent = t('reader.downloading', { percent: 0 });
    try {
      const url = new URL('attachment', API);
      url.searchParams.set('item', itemId);
      url.searchParams.set('attachment', file.id);
      const response = await fetch(url, { cache: 'no-store' });
      if (!response.ok) {
        let payload = null;
        try {
          payload = await response.json();
        } catch {
          payload = null;
        }
        const error = new Error(payload?.error?.message || t('error.UNKNOWN', { status: response.status }));
        error.code = payload?.error?.code || 'HTTP';
        error.status = response.status;
        throw error;
      }
      if (accountEpoch !== state.epoch) return;
      const total = Number(response.headers.get('content-length') || file.size || 0);
      const chunks = [];
      let received = 0;
      if (response.body?.getReader) {
        const reader = response.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (accountEpoch !== state.epoch) {
            reader.cancel().catch(() => {});
            return;
          }
          if (done) break;
          chunks.push(value);
          received += value.length;
          if (total) label.textContent = t('reader.downloading', { percent: Math.min(99, Math.round((received / total) * 100)) });
        }
      } else {
        chunks.push(new Uint8Array(await response.arrayBuffer()));
        received = chunks[0].length;
      }
      if (accountEpoch !== state.epoch) return;
      const blob = new Blob(chunks, { type: file.contentType || 'application/octet-stream' });
      const href = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = href;
      anchor.download = file.name || 'attachment';
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(href), 30000);
      label.className = 'attach-state done';
      label.textContent = t('reader.saved', { size: formatSize(received) });
      toast(t('reader.downloaded', { name: file.name || 'attachment' }));
    } catch (error) {
      if (accountEpoch !== state.epoch) return;
      label.className = 'attach-state failed';
      label.textContent = t('reader.retry');
      toast(t('reader.downloadFailed', { message: localizeError(error) }), true);
    } finally {
      button.dataset.busy = '';
      button.disabled = false;
    }
  }

  async function selectMessage(id) {
    if (state.selectedId === id) return;
    const accountEpoch = state.epoch;
    const readEpoch = ++state.readEpoch;
    state.selectedId = id;
    renderList();
    const reader = $('#reader');
    reader.classList.add('empty-reader');
    reader.replaceChildren(el('div', 'reader-empty', t('reader.loading')));
    try {
      const message = demo
        ? demoMessages().find((item) => item.id === id) || demoMessages()[0]
        : await api(`message?id=${encodeURIComponent(id)}`);
      if (readEpoch !== state.readEpoch) return;
      renderReader(message);
      showReader();
      const item = state.items.find((entry) => entry.id === id);
      if (item && !item.isRead) {
        item.isRead = true;
        if (state.filter === 'unread') {
          state.items = state.items.filter((entry) => entry.id !== id);
          state.total = Math.max(0, state.total - 1);
        }
        renderList();
        if (!demo) api('read', { method: 'POST', body: JSON.stringify({ id }) }).then(() => markOneRead(accountEpoch)).catch(() => {});
        else markOneRead(accountEpoch);
      }
    } catch (error) {
      if (readEpoch !== state.readEpoch) return;
      state.selectedId = '';
      renderList();
      reader.replaceChildren(el('div', 'reader-empty', localizeError(error)));
      toast(localizeError(error), true);
    }
  }

  async function deleteMessage(message, button) {
    const hard = state.folder === 'deleteditems';
    const label = message.subject || t('list.noSubject');
    const confirmed = await openDialog({
      title: hard ? t('dialog.deleteHard') : t('dialog.delete'),
      body: hard ? t('dialog.deleteHardBody', { subject: label }) : t('dialog.deleteBody', { subject: label }),
      confirm: hard ? t('dialog.deleteHard') : t('dialog.delete'),
      danger: true,
    });
    if (!confirmed) return;
    const original = button.innerHTML;
    button.disabled = true;
    button.textContent = hard ? t('reader.deleting') : t('reader.moving');
    try {
      if (!demo) await api('delete', { method: 'POST', body: JSON.stringify({ id: message.id, hard }) });
      else await new Promise((resolve) => setTimeout(resolve, 300));
      const removed = state.items.find((item) => item.id === message.id);
      state.items = state.items.filter((item) => item.id !== message.id);
      state.total = Math.max(0, state.total - 1);
      if (removed && !removed.isRead) {
        state.unread = Math.max(0, Number(state.unread || 0) - 1);
        renderUnreadBadge();
      }
      state.selectedId = '';
      state.message = null;
      showList();
      renderList();
      resetReader(hard ? t('toast.deletedHard') : t('toast.deleted'));
      toast(hard ? t('toast.deletedHard') : t('toast.deleted'));
    } catch (error) {
      button.disabled = false;
      button.innerHTML = original;
      toast(t('toast.deleteFailed', { message: localizeError(error) }), true);
    }
  }

  // ---- Compose -------------------------------------------------------------
  let composeMode = 'text';

  function openComposer(prefill = {}) {
    $('#c-html').innerHTML = '';
    setComposeMode('text');
    $('#c-to').value = prefill.to ?? '';
    $('#c-cc').value = prefill.cc ?? '';
    $('#c-subject').value = prefill.subject ?? '';
    $('#c-body').value = prefill.text ?? '';
    $('#compose-account').textContent = state.account?.email || 'IMAP / SMTP';
    $('#composer').hidden = false;
    $('#c-hint').textContent = t('compose.sendHint');
    ($('#c-to').value ? $('#c-subject') : $('#c-to')).focus();
  }

  function closeComposer() {
    $('#composer').hidden = true;
    $('#c-hint').textContent = t('compose.sendHint');
  }

  document.querySelectorAll('[data-close-composer]').forEach((button) => button.addEventListener('click', closeComposer));
  $('#composer').addEventListener('click', (event) => {
    if (event.target === $('#composer')) closeComposer();
  });

  function escapeText(value) {
    return String(value || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  function plainToHtml(value) {
    return String(value || '')
      .split(/\n{2,}/)
      .map((block) => `<p>${escapeText(block).replace(/\n/g, '<br>')}</p>`)
      .join('');
  }

  function setComposeMode(mode) {
    if (mode === composeMode) return;
    const textarea = $('#c-body');
    const editor = $('#c-html');
    if (mode === 'html') {
      editor.innerHTML = textarea.value.trim() ? plainToHtml(textarea.value) : '';
      textarea.hidden = true;
      editor.hidden = false;
      $('#c-format').hidden = false;
      editor.focus();
    } else {
      textarea.value = editor.innerText.trim();
      editor.hidden = true;
      textarea.hidden = false;
      $('#c-format').hidden = true;
      textarea.focus();
    }
    composeMode = mode;
    document.querySelectorAll('[data-compose-mode]').forEach((button) => {
      button.classList.toggle('on', button.dataset.composeMode === mode);
    });
  }

  document.querySelectorAll('[data-compose-mode]').forEach((button) => {
    button.addEventListener('click', () => setComposeMode(button.dataset.composeMode));
  });

  document.querySelectorAll('[data-cmd]').forEach((button) => {
    button.addEventListener('click', async () => {
      const command = button.dataset.cmd;
      $('#c-html').focus();
      if (command === 'createLink') {
        const url = await openDialog({
          title: t('compose.linkTitle'),
          confirm: t('compose.linkConfirm'),
          input: 'https://',
          placeholder: t('compose.linkPlaceholder'),
          validate: (value) => (/^https?:\/\/\S+$/i.test(value) ? null : t('compose.linkInvalid')),
        });
        if (url) document.execCommand('createLink', false, url);
        return;
      }
      document.execCommand(command, false);
    });
  });

  // Strip scripts and event handlers from outgoing HTML.
  function sanitizeOutgoingHtml(html) {
    const template = document.createElement('template');
    template.innerHTML = String(html || '');
    template.content.querySelectorAll('script,style,iframe,object,embed').forEach((node) => node.remove());
    for (const node of template.content.querySelectorAll('*')) {
      for (const attribute of Array.from(node.attributes)) {
        if (attribute.name.toLowerCase().startsWith('on')) node.removeAttribute(attribute.name);
        if (['href', 'src'].includes(attribute.name.toLowerCase()) && /^\s*javascript:/i.test(attribute.value || '')) {
          node.removeAttribute(attribute.name);
        }
      }
    }
    return template.innerHTML;
  }

  function parseAddresses(raw) {
    return String(raw || '')
      .split(/[,，;；\s]+/)
      .map((value) => value.trim())
      .filter((value) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value));
  }

  $('#star-project').addEventListener('click', () => {
    openDialog({
      title: t('star.title'),
      body: t('star.body'),
      confirm: t('star.confirm'),
      cancel: t('star.cancel'),
      openUrl: GITHUB_URL,
    });
  });

  $('#compose-open').addEventListener('click', () => openComposer({}));

  $('#c-send').addEventListener('click', async () => {
    const to = parseAddresses($('#c-to').value);
    const subject = $('#c-subject').value.trim();
    const editor = $('#c-html');
    const html = composeMode === 'html' ? sanitizeOutgoingHtml(editor.innerHTML) : '';
    const text = composeMode === 'html' ? editor.innerText.trim() : $('#c-body').value;
    if (!to.length) {
      toast(t('compose.needRecipient'), true);
      $('#c-to').focus();
      return;
    }
    if (!subject) {
      toast(t('compose.needSubject'), true);
      $('#c-subject').focus();
      return;
    }
    const button = $('#c-send');
    button.disabled = true;
    $('#c-hint').textContent = t('compose.sending');
    try {
      if (!demo) {
        await api('send', {
          method: 'POST',
          body: JSON.stringify({ to, cc: parseAddresses($('#c-cc').value), subject, text, html }),
        });
      } else {
        await new Promise((resolve) => setTimeout(resolve, 400));
      }
      toast(t('compose.sent'));
      closeComposer();
      $('#c-to').value = '';
      $('#c-cc').value = '';
      $('#c-subject').value = '';
      $('#c-body').value = '';
      $('#c-html').innerHTML = '';
      setComposeMode('text');
    } catch (error) {
      $('#c-hint').textContent = t('compose.sendFailed', { message: localizeError(error) });
      toast(t('compose.sendFailed', { message: localizeError(error) }), true);
    } finally {
      button.disabled = false;
    }
  });

  // ---- Navigation ----------------------------------------------------------
  document.querySelectorAll('[data-folder]').forEach((button) => {
    button.addEventListener('click', () => {
      document.querySelectorAll('[data-folder]').forEach((node) => {
        node.classList.toggle('on', node === button);
        if (node === button) node.setAttribute('aria-current', 'page');
        else node.removeAttribute('aria-current');
      });
      state.folder = button.dataset.folder;
      state.items = [];
      state.selectedId = '';
      state.message = null;
      state.query = '';
      $('#search').value = '';
      clearTimeout(searchTimer);
      showList();
      resetReader();
      loadList();
    });
  });

  document.querySelectorAll('[data-filter]').forEach((button) => {
    button.addEventListener('click', () => {
      if (state.filter === button.dataset.filter) return;
      document.querySelectorAll('[data-filter]').forEach((node) => {
        node.classList.toggle('on', node === button);
        node.setAttribute('aria-pressed', String(node === button));
      });
      state.filter = button.dataset.filter;
      state.selectedId = '';
      state.message = null;
      showList();
      resetReader();
      loadList();
    });
  });

  $('#list').addEventListener('scroll', () => requestAnimationFrame(maybeLoadMore), { passive: true });
  $('#listfoot-retry').addEventListener('click', () => loadList({ reset: true }));

  let searchTimer = 0;
  $('#search').addEventListener('input', (event) => {
    const value = event.target.value.trim();
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      state.query = value;
      state.selectedId = '';
      state.message = null;
      showList();
      resetReader();
      loadList();
    }, 350);
  });

  $('#refresh').addEventListener('click', async () => {
    const button = $('#refresh');
    if (button.disabled) return;
    button.disabled = true;
    try {
      const setup = await api('setup');
      const switched = setup.activeId !== state.activeId;
      applySetupPayload(setup);
      if (switched) resetMailboxView();
      if (!setup.account?.configured) {
        showSetup(setup.account || {}, { mode: setup.account?.id ? 'edit' : 'add' });
        return;
      }
      const ok = await reloadMailbox({ force: true });
      if (switched) toast(t('toast.switched', { email: setup.account?.email || '' }));
      else if (ok) toast(t('toast.synced'));
    } catch (error) {
      toast(localizeError(error), true);
    } finally {
      button.disabled = false;
    }
  });

  async function loadStatus() {
    const epoch = state.epoch;
    if (demo) {
      renderAccount({
        account: state.account || { configured: true, email: 'demo@example.com', providerLabel: 'Gmail' },
        connected: true,
        unreadCount: 2,
        syncedAt: new Date().toISOString(),
      });
      return { ok: true };
    }
    try {
      const status = await api('status');
      if (epoch !== state.epoch) return { ok: false, stale: true };
      renderAccount(status);
      if (!status.account.configured) {
        $('#list').replaceChildren(el('div', 'empty', t('app.notConfigured')));
        $('#listfoot-text').textContent = t('app.waiting');
        return { ok: false, notConfigured: true };
      }
      return { ok: true };
    } catch (error) {
      if (epoch !== state.epoch) return { ok: false, stale: true };
      renderAccount({ account: state.account || { configured: true, email: '' }, connected: false, unreadCount: 0 });
      $('#account-line').textContent = t('setup.connectionFailed', { message: localizeError(error) });
      return { ok: false, error };
    }
  }

  async function reloadMailbox({ force = false } = {}) {
    const seq = ++state.reloadSeq;
    const epoch = state.epoch;
    const result = await loadStatus();
    if (result.stale || epoch !== state.epoch || seq !== state.reloadSeq) return false;
    if (result.notConfigured) return false;
    if (!result.ok) {
      setListError(result.error);
      return false;
    }
    return await loadList({ force });
  }

  let refreshCheckChain = Promise.resolve();
  async function refreshIfMailboxChanged() {
    if (demo || !$('#setup').hidden) return;
    const epoch = state.epoch;
    let status;
    try {
      status = await api('status');
    } catch {
      return;
    }
    if (epoch !== state.epoch || demo || !$('#setup').hidden) return;
    if (!status?.account?.configured) return;
    const previous = state.status || {};
    if (
      Number(status.unreadCount) === Number(previous.unreadCount) &&
      Number(status.totalCount) === Number(previous.totalCount)
    ) {
      return;
    }
    renderAccount(status);
    if (epoch !== state.epoch) return;
    await loadList({ reset: true, force: true });
  }

  function scheduleRefreshCheck() {
    refreshCheckChain = refreshCheckChain.then(refreshIfMailboxChanged).catch(() => {});
  }

  function setListError(error) {
    state.listEpoch += 1;
    state.listError = error;
    state.loading = false;
    state.loadingMore = false;
    state.items = [];
    state.total = 0;
    state.hasMore = false;
    renderList();
  }

  // ---- Demo data (?demo=1, preview only, never touches a real mailbox) -----
  function demoSeed() {
    if (i18n.getLang() === 'zh') {
      return [
        {
          subject: '【发布通知】今晚 20:00 服务升级',
          preview: '本次发布涉及查询与下单链路，值班同学 19:30 前到岗……',
          from: { name: '张伟', email: 'zhang.wei@example.com' },
          hasAttachments: true,
          isRead: false,
          bodyType: 'HTML',
          body: '<p>各位好，</p><p>今晚 20:00 例行发布，预计窗口 40 分钟。</p><h3>发布范围</h3><ul><li><b>web-app</b>：新增灰度开关，默认关闭。</li><li><b>gateway</b>：路由策略优化。</li></ul><blockquote>开关默认关闭，发布后需手动打开才会生效。</blockquote>',
          attachments: [{ id: 'att-1', name: 'release-notes.md', size: 12288, contentType: 'text/markdown' }],
        },
        {
          subject: '【P1】接口 5xx 比例升高至 3.2%',
          preview: '触发时间 14:22，持续 4 分钟，已自动恢复；请确认是否需要复盘……',
          from: { name: '监控告警', email: 'alert@example.com' },
          hasAttachments: false,
          isRead: false,
          bodyType: 'Text',
          body: '触发时间 14:22，持续 4 分钟，已自动恢复。\n请确认是否需要复盘。',
        },
        {
          subject: '回复：FAQ 文案终稿确认',
          preview: '按昨天评审的意见改了两处，风险提示放到开头，辛苦了。',
          from: { name: '李娜', email: 'li.na@example.com' },
          hasAttachments: false,
          isRead: true,
          bodyType: 'Text',
          body: '按昨天评审的意见改了两处，风险提示放到开头，辛苦了。',
        },
        {
          subject: '本月员工体检预约开始',
          preview: '预约截止本月 15 日，请在体检机构小程序内选择时段……',
          from: { name: '人力资源部', email: 'hr@example.com' },
          hasAttachments: false,
          isRead: true,
          bodyType: 'Text',
          body: '预约截止 12 月 15 日，请在体检机构小程序内选择时段。',
        },
        {
          subject: '周一新员工入职清单',
          preview: '三位新同事周一入职，请相关同学提前准备账号与设备……',
          from: { name: '人力资源部', email: 'hr@example.com' },
          hasAttachments: false,
          isRead: true,
          bodyType: 'Text',
          body: '三位新同事周一入职，请相关同学提前准备账号与设备。',
        },
        {
          subject: '本周运维复盘改到周四',
          preview: '周四 15:00 会议室 B，议题：发布窗口与告警收敛……',
          from: { name: '王磊', email: 'wang.lei@example.com' },
          hasAttachments: false,
          isRead: true,
          bodyType: 'Text',
          body: '周四 15:00 会议室 B，议题：发布窗口与告警收敛。',
        },
        {
          subject: '发票 INV-2048 已审批',
          preview: '供应商发票已通过审批，财务将在本周统一付款……',
          from: { name: '财务共享中心', email: 'finance@example.com' },
          hasAttachments: false,
          isRead: true,
          bodyType: 'Text',
          body: '供应商发票已通过审批，财务将在本周统一付款。',
        },
        {
          subject: '设计评审：邮箱空态与错误态',
          preview: '请评审空列表、加载失败与附件下载失败三种状态的文案……',
          from: { name: '陈雨', email: 'chen.yu@example.com' },
          hasAttachments: false,
          isRead: true,
          bodyType: 'Text',
          body: '请评审空列表、加载失败与附件下载失败三种状态的文案。',
        },
        {
          subject: '季度权限复核',
          preview: '请在周五前确认本季度邮箱与共享目录的访问权限……',
          from: { name: '安全合规', email: 'security@example.com' },
          hasAttachments: false,
          isRead: true,
          bodyType: 'Text',
          body: '请在周五前确认本季度邮箱与共享目录的访问权限。',
        },
        {
          subject: '午餐分享：IMAP 迁移笔记',
          preview: '下周三中午分享 IMAP/SMTP 客户端兼容性的踩坑记录……',
          from: { name: '平台组', email: 'platform@example.com' },
          hasAttachments: false,
          isRead: true,
          bodyType: 'Text',
          body: '下周三中午分享 IMAP/SMTP 客户端兼容性的踩坑记录。',
        },
        {
          subject: '报销单已生成',
          preview: '本月差旅报销单已生成，请核对金额后提交审批……',
          from: { name: '财务共享中心', email: 'finance@example.com' },
          hasAttachments: false,
          isRead: true,
          bodyType: 'Text',
          body: '本月差旅报销单已生成，请核对金额后提交审批。',
        },
        {
          subject: '周六办公网维护',
          preview: '周六 09:00–12:00 办公网升级，期间 VPN 可能短暂中断……',
          from: { name: 'IT 运维', email: 'it@example.com' },
          hasAttachments: false,
          isRead: true,
          bodyType: 'Text',
          body: '周六 09:00–12:00 办公网升级，期间 VPN 可能短暂中断。',
        },
      ];
    }
    return [
      {
        subject: 'Release notice: service upgrade at 20:00',
        preview: 'Tonight’s release touches the query and checkout paths; on-call should be online by 19:30…',
        from: { name: 'Zhang Wei', email: 'zhang.wei@example.com' },
        hasAttachments: true,
        isRead: false,
        bodyType: 'HTML',
        body: '<p>Hello,</p><p>We deploy at 20:00 tonight; the window is about 40 minutes.</p><h3>Scope</h3><ul><li><b>web-app</b>: a new gray-release flag, off by default.</li><li><b>gateway</b>: routing policy cleanup.</li></ul><blockquote>The flag stays off after deployment until it is enabled manually.</blockquote>',
        attachments: [{ id: 'att-1', name: 'release-notes.md', size: 12288, contentType: 'text/markdown' }],
      },
      {
        subject: '[P1] API 5xx rate rose to 3.2%',
        preview: 'Started at 14:22, lasted four minutes and recovered automatically; decide whether a review is needed…',
        from: { name: 'Monitoring', email: 'alert@example.com' },
        hasAttachments: false,
        isRead: false,
        bodyType: 'Text',
        body: 'Started at 14:22, lasted four minutes and recovered automatically.\nPlease decide whether a review is needed.',
      },
      {
        subject: 'Re: FAQ copy sign-off',
        preview: 'Two changes from yesterday’s review; the risk note now opens the section.',
        from: { name: 'Li Na', email: 'li.na@example.com' },
        hasAttachments: false,
        isRead: true,
        bodyType: 'Text',
        body: 'Two changes from yesterday’s review; the risk note now opens the section.',
      },
      {
        subject: 'Annual health check booking is open',
        preview: 'Book before the 15th and pick a slot in the clinic mini-app…',
        from: { name: 'People Ops', email: 'hr@example.com' },
        hasAttachments: false,
        isRead: true,
        bodyType: 'Text',
        body: 'Book before December 15 and pick a slot in the clinic mini-app.',
      },
      {
        subject: 'New starter checklist for Monday',
        preview: 'Three new colleagues join on Monday; please prepare accounts and laptops…',
        from: { name: 'People Ops', email: 'hr@example.com' },
        hasAttachments: false,
        isRead: true,
        bodyType: 'Text',
        body: 'Three new colleagues join on Monday; please prepare accounts and laptops.',
      },
      {
        subject: 'Weekly ops review moved to Thursday',
        preview: 'Thursday 15:00 in meeting room B; topics: release windows and alert noise…',
        from: { name: 'Wang Lei', email: 'wang.lei@example.com' },
        hasAttachments: false,
        isRead: true,
        bodyType: 'Text',
        body: 'Thursday 15:00 in meeting room B; topics: release windows and alert noise.',
      },
      {
        subject: 'Invoice INV-2048 approved',
        preview: 'The supplier invoice is approved; finance will pay it this week…',
        from: { name: 'Finance', email: 'finance@example.com' },
        hasAttachments: false,
        isRead: true,
        bodyType: 'Text',
        body: 'The supplier invoice is approved; finance will pay it this week.',
      },
      {
        subject: 'Design review: mailbox empty and error states',
        preview: 'Please review the copy for empty lists, load failures and attachment failures…',
        from: { name: 'Chen Yu', email: 'chen.yu@example.com' },
        hasAttachments: false,
        isRead: true,
        bodyType: 'Text',
        body: 'Please review the copy for empty lists, load failures and attachment failures.',
      },
      {
        subject: 'Quarterly access review',
        preview: 'Please confirm mailbox and shared-folder access for your team by Friday…',
        from: { name: 'Security', email: 'security@example.com' },
        hasAttachments: false,
        isRead: true,
        bodyType: 'Text',
        body: 'Please confirm mailbox and shared-folder access for your team by Friday.',
      },
      {
        subject: 'Lunch & learn: IMAP migration notes',
        preview: 'Next Wednesday at noon: notes from the IMAP/SMTP migration…',
        from: { name: 'Platform', email: 'platform@example.com' },
        hasAttachments: false,
        isRead: true,
        bodyType: 'Text',
        body: 'Next Wednesday at noon: notes from the IMAP/SMTP migration.',
      },
      {
        subject: 'Your expense report is ready',
        preview: 'This month’s travel report is ready; check the totals and submit it…',
        from: { name: 'Finance', email: 'finance@example.com' },
        hasAttachments: false,
        isRead: true,
        bodyType: 'Text',
        body: 'This month’s travel report is ready; check the totals and submit it.',
      },
      {
        subject: 'Office network maintenance on Saturday',
        preview: 'Saturday 09:00–12:00; VPN may briefly drop during the upgrade…',
        from: { name: 'IT', email: 'it@example.com' },
        hasAttachments: false,
        isRead: true,
        bodyType: 'Text',
        body: 'Saturday 09:00–12:00; VPN may briefly drop during the upgrade.',
      },
    ];
  }

  let demoCache = null;
  function demoMessages() {
    if (demoCache) return demoCache;
    const seed = demoSeed();
    demoCache = Array.from({ length: 47 }, (_, index) => {
      const item = seed[index % seed.length];
      return {
        ...item,
        id: `demo-${index + 1}`,
        subject: index < seed.length ? item.subject : `${item.subject} (${index + 1})`,
        receivedAt: new Date(Date.now() - index * 3600e3).toISOString(),
        isRead: index < 2 ? false : item.isRead,
      };
    });
    return demoCache;
  }

  function demoMatches(item) {
    const query = state.query.toLowerCase();
    if (query && !`${item.subject} ${item.from?.name || ''} ${item.from?.email || ''}`.toLowerCase().includes(query)) return false;
    if (state.filter === 'unread' && item.isRead) return false;
    if (state.filter === 'attach' && !item.hasAttachments) return false;
    return true;
  }

  // ── Setup / onboarding ───────────────────────────────────────────────────
  function providerInfo(id) {
    return state.providers.find((provider) => provider.id === id) || null;
  }

  function providerLabel(id) {
    return providerInfo(id)?.label || id || '';
  }

  function providerHint(id) {
    const key = `setup.hint.${id}`;
    const table = i18n.dictionaries[i18n.getLang()] || i18n.dictionaries.en;
    if (Object.hasOwn(table, key) || Object.hasOwn(i18n.dictionaries.en, key)) return t(key);
    return '';
  }

  function providerForEmail(email) {
    const domain = String(email || '').trim().toLowerCase().split('@')[1] || '';
    if (!domain || !domain.includes('.')) return '';
    return state.providers.find((provider) => (provider.domains || []).includes(domain))?.id || 'custom';
  }

  function renderAccountSwitcher() {
    const account = state.account || {};
    const email = account.email || '';
    $('#account-switch-label').textContent = email || account.displayName || t('account.choose');
    $('#account-switch-sub').textContent = account.configured
      ? account.providerLabel || 'IMAP / SMTP'
      : t('account.noAccount');
    $('#account-initial').textContent = initial(account.displayName, email);
  }

  function renderAccountMenu() {
    const menu = $('#account-menu');
    menu.replaceChildren();
    if (!state.accounts.length) {
      menu.append(el('div', 'menu-empty', t('account.noAccount')));
    }
    for (const account of state.accounts) {
      const button = el('button', 'menuitem');
      button.type = 'button';
      button.setAttribute('role', 'menuitemradio');
      button.setAttribute('aria-checked', String(account.id === state.activeId));
      if (account.id === state.activeId) button.classList.add('on');
      const mark = el('span', 'switchmark', initial(account.displayName, account.email));
      const meta = el('span', 'menu-meta');
      meta.append(el('strong', '', account.email || account.displayName || t('account.noAccount')), el('small', '', account.providerLabel || 'IMAP / SMTP'));
      button.append(mark, meta);
      if (account.id === state.activeId) button.append(icon('i-check'));
      button.addEventListener('click', () => selectAccount(account.id));
      menu.append(button);
    }
    menu.append(el('div', 'menusep'));
    const add = el('button', 'menuitem add');
    add.type = 'button';
    add.setAttribute('role', 'menuitem');
    add.append(icon('i-mail'), el('span', '', t('account.add')));
    add.addEventListener('click', () => {
      closeMenus();
      showSetup({}, { mode: 'add' });
    });
    menu.append(add);
  }

  function applySetupPayload(payload) {
    if (Array.isArray(payload?.accounts)) state.accounts = payload.accounts;
    if (typeof payload?.activeId === 'string') state.activeId = payload.activeId;
    if (Array.isArray(payload?.providers)) state.providers = payload.providers;
    if (payload && Object.hasOwn(payload, 'account')) state.account = payload.account;
    renderAccountSwitcher();
    renderAccountMenu();
  }

  function closeMenus({ restoreFocus = false } = {}) {
    let restoreButtonId = '';
    for (const [menuId, buttonId] of [
      ['account-menu', 'account-button'],
      ['provider-menu', 'provider-button'],
    ]) {
      const menu = $(`#${menuId}`);
      const button = $(`#${buttonId}`);
      if (menu && !menu.hidden) restoreButtonId = buttonId;
      if (menu) menu.hidden = true;
      if (button) button.setAttribute('aria-expanded', 'false');
    }
    if (restoreFocus && restoreButtonId) $(`#${restoreButtonId}`)?.focus();
  }

  function toggleMenu(menuId, buttonId) {
    const menu = $(`#${menuId}`);
    const button = $(`#${buttonId}`);
    if (!menu || !button) return;
    const open = menu.hidden;
    closeMenus();
    if (!open) return;
    menu.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    menu.querySelector('.menuitem')?.focus();
  }

  function handleMenuKeydown(event) {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const items = [...event.currentTarget.querySelectorAll('.menuitem')];
    if (!items.length) return;
    event.preventDefault();
    const index = items.indexOf(document.activeElement);
    let next = 0;
    if (event.key === 'End') next = items.length - 1;
    else if (event.key === 'ArrowUp') next = index < 0 ? items.length - 1 : (index - 1 + items.length) % items.length;
    else if (event.key === 'ArrowDown') next = index < 0 ? 0 : (index + 1) % items.length;
    items[next].focus();
  }

  function renderSetupFields() {
    const provider = providerInfo(state.setupProvider);
    const ews = provider?.kind === 'ews' || state.setupProvider === 'exchange';
    $('#ews-fields').hidden = !ews;
    $('#imap-fields').hidden = ews;
  }

  function setSetupProvider(id, manual = true) {
    clearSetupResult();
    state.setupProvider = id;
    if (manual) state.providerTouched = true;
    const provider = providerInfo(id);
    if (provider?.imap) {
      $('#s-imap-host').value = provider.imap.host;
      $('#s-imap-port').value = String(provider.imap.port);
    } else {
      $('#s-imap-host').value = '';
      $('#s-imap-port').value = '993';
    }
    if (provider?.smtp) {
      $('#s-smtp-host').value = provider.smtp.host;
      $('#s-smtp-port').value = String(provider.smtp.port);
    } else {
      $('#s-smtp-host').value = '';
      $('#s-smtp-port').value = '465';
    }
    renderSetupFields();
    renderProviderPicker();
  }

  function renderProviderPicker() {
    $('#provider-label').textContent = providerLabel(state.setupProvider) || t('setup.provider');
    $('#provider-hint').textContent = providerHint(state.setupProvider);
    const menu = $('#provider-menu');
    menu.replaceChildren();
    if (!state.providers.length) {
      menu.append(el('div', 'menu-empty', t('setup.provider')));
      return;
    }
    for (const provider of state.providers) {
      const button = el('button', 'menuitem');
      button.type = 'button';
      button.setAttribute('role', 'menuitemradio');
      button.setAttribute('aria-checked', String(provider.id === state.setupProvider));
      if (provider.id === state.setupProvider) button.classList.add('on');
      const meta = el('span', 'menu-meta');
      const detail = provider.kind === 'ews' ? 'EWS' : provider.domains?.length ? provider.domains.join(' · ') : 'IMAP / SMTP';
      meta.append(el('strong', '', provider.label || provider.id), el('small', '', detail));
      button.append(meta);
      if (provider.id === state.setupProvider) button.append(icon('i-check'));
      button.addEventListener('click', () => {
        closeMenus({ restoreFocus: true });
        setSetupProvider(provider.id, true);
      });
      menu.append(button);
    }
  }

  function renderSetupCopy() {
    const editing = state.setupMode === 'edit';
    $('#setup-title').textContent = t(editing ? 'setup.editTitle' : 'setup.connectTitle');
    $('#setup-lead').textContent = t('setup.lead');
    $('#s-password-hint').textContent = editing ? t('setup.keepPassword') : '';
    $('#s-reset').hidden = !editing || !state.setupAccount?.id || state.setupAccount.source === 'environment';
    $('#s-add').hidden = !editing;
    $('#s-cancel').hidden = state.accounts.length === 0;
    renderSetupFields();
    renderProviderPicker();
  }

  function showSetup(account, { mode } = {}) {
    state.setupAccount = account || {};
    state.setupMode = mode || (account?.id ? 'edit' : 'add');
    state.setupProvider = account?.provider || 'gmail';
    state.providerTouched = state.setupMode === 'edit' || Boolean(account?.provider);
    const provider = providerInfo(state.setupProvider);
    $('#setup').hidden = false;
    $('#mail-app').hidden = true;
    $('#s-email').value = account?.email || '';
    $('#s-password').value = '';
    $('#s-endpoint').value = account?.endpoint || '';
    $('#s-domain').value = account?.domain || '';
    $('#s-username').value = account?.username || '';
    $('#s-imap-host').value = account?.imapHost || provider?.imap?.host || '';
    $('#s-imap-port').value = String(account?.imapPort || provider?.imap?.port || 993);
    $('#s-smtp-host').value = account?.smtpHost || provider?.smtp?.host || '';
    $('#s-smtp-port').value = String(account?.smtpPort || provider?.smtp?.port || 465);
    $('#s-insecure').checked = Boolean(account?.insecureTls);
    renderSetupCopy();
    state.setupTestSeq += 1;
    setupStatus('');
    $('#s-email').focus();
  }

  function hideSetup() {
    $('#setup').hidden = true;
    $('#mail-app').hidden = false;
  }

  function setupStatus(message, kind) {
    const node = $('#setup-status');
    node.textContent = message || '';
    node.className = `setupstatus${kind ? ` ${kind}` : ''}`;
  }

  function clearSetupResult() {
    state.setupTestSeq += 1;
    setupStatus('');
  }

  function setupPayload() {
    return {
      id: state.setupMode === 'edit' ? state.setupAccount?.id || '' : '',
      email: $('#s-email').value.trim(),
      provider: state.setupProvider,
      password: $('#s-password').value,
      endpoint: $('#s-endpoint').value.trim(),
      domain: $('#s-domain').value.trim(),
      username: $('#s-username').value.trim(),
      imapHost: $('#s-imap-host').value.trim(),
      imapPort: Number.parseInt($('#s-imap-port').value.trim(), 10),
      smtpHost: $('#s-smtp-host').value.trim(),
      smtpPort: Number.parseInt($('#s-smtp-port').value.trim(), 10),
      insecureTls: $('#s-insecure').checked,
    };
  }

  function validateSetupPayload(payload, { requirePassword = true } = {}) {
    if (!payload.email || !payload.provider) return t('setup.needFieldsSave');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(payload.email)) return t('setup.invalidEmail');
    if (requirePassword && !payload.password && !(state.setupMode === 'edit' && state.setupAccount?.id)) {
      return t('setup.needPassword');
    }
    const provider = providerInfo(payload.provider);
    if (provider?.kind === 'ews' || payload.provider === 'exchange') {
      if (!/^https:\/\//.test(payload.endpoint)) return t('setup.needHttps');
      if (!payload.username || !payload.domain) return t('setup.needExchangeFields');
      return '';
    }
    if (!payload.imapHost || !payload.smtpHost) return t('setup.needServer');
    for (const port of [payload.imapPort, payload.smtpPort]) {
      if (!Number.isInteger(port) || port < 1 || port > 65535) return t('setup.invalidPort');
    }
    return '';
  }

  function resetMailboxView() {
    state.epoch += 1;
    state.listEpoch += 1;
    state.loading = false;
    state.loadingMore = false;
    state.listError = null;
    clearTimeout(searchTimer);
    state.folder = 'inbox';
    state.filter = 'all';
    state.query = '';
    state.items = [];
    state.total = 0;
    state.selectedId = '';
    state.message = null;
    state.status = null;
    state.connected = false;
    state.unread = 0;
    state.syncedAt = '';
    state.hasMore = true;
    $('#search').value = '';
    document.querySelectorAll('[data-folder]').forEach((node) => {
      const on = node.dataset.folder === 'inbox';
      node.classList.toggle('on', on);
      if (on) node.setAttribute('aria-current', 'page');
      else node.removeAttribute('aria-current');
    });
    document.querySelectorAll('[data-filter]').forEach((node) => {
      const on = node.dataset.filter === 'all';
      node.classList.toggle('on', on);
      node.setAttribute('aria-pressed', String(on));
    });
    showList();
    resetReader();
    skeleton();
    $('#listfoot .spin')?.removeAttribute('hidden');
    $('#listfoot-retry').hidden = true;
    $('#listfoot-text').textContent = t('list.loading');
    renderConnectingAccount();
  }

  function renderConnectingAccount() {
    renderAccount({ account: state.account || {}, connected: false, unreadCount: 0, syncedAt: '' });
    $('#account-line').textContent = t('app.connecting');
  }

  async function selectAccount(id) {
    closeMenus({ restoreFocus: true });
    if (!id || id === state.activeId) return;
    try {
      const session = demo
        ? (() => {
            const account = state.accounts.find((item) => item.id === id);
            return account ? { accounts: state.accounts, activeId: id, account, providers: state.providers } : null;
          })()
        : await api('accounts/select', { method: 'POST', body: JSON.stringify({ id }) });
      if (!session) return;
      applySetupPayload(session);
      hideSetup();
      resetMailboxView();
      await reloadMailbox();
      toast(t('toast.switched', { email: session.account?.email || '' }));
    } catch (error) {
      toast(localizeError(error), true);
    }
  }

  async function runSetupTest() {
    const payload = setupPayload();
    const problem = validateSetupPayload(payload, { requirePassword: true });
    if (problem) {
      setupStatus(problem, 'error');
      return;
    }
    const button = $('#s-test');
    const seq = ++state.setupTestSeq;
    button.disabled = true;
    setupStatus(t('setup.testing'));
    try {
      const result = await api('setup/test', { method: 'POST', body: JSON.stringify(payload) });
      if (seq !== state.setupTestSeq) return;
      setupStatus(
        t('setup.testOk', {
          folder: result.folder.displayName,
          total: result.folder.totalCount,
          unread: result.folder.unreadCount,
        }),
        'ok',
      );
    } catch (error) {
      if (seq !== state.setupTestSeq) return;
      setupStatus(t('setup.testFailed', { message: localizeError(error) }), 'error');
    } finally {
      button.disabled = false;
    }
  }

  async function saveSetup() {
    const payload = setupPayload();
    const problem = validateSetupPayload(payload, { requirePassword: true });
    if (problem) {
      setupStatus(problem, 'error');
      return;
    }
    const button = $('#s-save');
    button.disabled = true;
    setupStatus(t('setup.saving'));
    try {
      const saved = await api('setup/save', { method: 'POST', body: JSON.stringify(payload) });
      applySetupPayload(saved);
      hideSetup();
      resetMailboxView();
      toast(t('setup.saved'));
      await reloadMailbox();
    } catch (error) {
      setupStatus(t('setup.saveFailed', { message: localizeError(error) }), 'error');
    } finally {
      button.disabled = false;
    }
  }

  async function resetSetup() {
    const confirmed = await openDialog({
      title: t('setup.clearConfirm'),
      body: t('setup.clearBody'),
      confirm: t('setup.clear'),
      danger: true,
    });
    if (!confirmed) return;
    try {
      const payload = { id: state.setupMode === 'edit' ? state.setupAccount?.id || '' : '' };
      const session = await api('setup/reset', { method: 'POST', body: JSON.stringify(payload) });
      applySetupPayload(session);
      resetMailboxView();
      if (!session.account?.configured) {
        showSetup({}, { mode: 'add' });
      } else {
        hideSetup();
        await reloadMailbox();
      }
      toast(t('setup.cleared'));
    } catch (error) {
      setupStatus(t('setup.clearFailed', { message: localizeError(error) }), 'error');
    }
  }

  $('#account-button').addEventListener('click', () => toggleMenu('account-menu', 'account-button'));
  $('#provider-button').addEventListener('click', () => toggleMenu('provider-menu', 'provider-button'));
  $('#account-menu').addEventListener('keydown', handleMenuKeydown);
  $('#provider-menu').addEventListener('keydown', handleMenuKeydown);
  for (const [buttonId, menuId] of [
    ['account-button', 'account-menu'],
    ['provider-button', 'provider-menu'],
  ]) {
    $(`#${buttonId}`).addEventListener('keydown', (event) => {
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
      event.preventDefault();
      const menu = $(`#${menuId}`);
      if (menu.hidden) toggleMenu(menuId, buttonId);
      const items = [...menu.querySelectorAll('.menuitem')];
      if (items.length) items[event.key === 'ArrowUp' ? items.length - 1 : 0].focus();
    });
  }
  $('#s-email').addEventListener('input', () => {
    if (state.setupMode !== 'add' || state.providerTouched) return;
    const detected = providerForEmail($('#s-email').value);
    if (detected && detected !== state.setupProvider) setSetupProvider(detected, false);
  });
  $('#s-test').addEventListener('click', runSetupTest);
  $('#s-save').addEventListener('click', (event) => {
    event.preventDefault();
    saveSetup();
  });
  $('#s-reset').addEventListener('click', resetSetup);
  $('#s-add').addEventListener('click', () => showSetup({}, { mode: 'add' }));
  $('#s-cancel').addEventListener('click', () => {
    closeMenus();
    hideSetup();
  });
  $('#setup-form').addEventListener('submit', (event) => {
    event.preventDefault();
    saveSetup();
  });
  $('#setup-form').addEventListener('input', clearSetupResult);
  $('#open-settings').addEventListener('click', () => {
    showSetup(state.account || {}, { mode: state.account?.configured ? 'edit' : 'add' });
  });
  $('#setup-form').addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && event.target.tagName === 'INPUT') {
      event.preventDefault();
      saveSetup();
    }
  });

  // ---- Host messages and language switch -----------------------------------
  window.addEventListener('message', (event) => {
    if (event.origin !== location.origin) return;
    const data = event.data;
    if (!data || data.source !== 'dsh-exchange-mail-host') return;
    if (data.type === 'activate' || data.type === 'new-mail') {
      scheduleRefreshCheck();
      return;
    }
    if (data.theme === 'dark' || data.theme === 'light') {
      document.documentElement.dataset.themeLocked = '1';
      setTheme(data.theme);
    }
    if (data.lang && i18n.normalizeLang(data.lang) !== i18n.getLang()) {
      i18n.setLang(data.lang);
      document.title = t('app.title');
      renderAccount(state.status || { account: state.account || {}, connected: state.connected, unreadCount: state.unread, syncedAt: state.syncedAt });
      renderAccountMenu();
      renderSetupCopy();
      if (state.message) renderReader(state.message);
      if (demo) {
        demoCache = null;
        state.items = [];
        state.total = 0;
        state.selectedId = '';
        state.message = null;
        showList();
        resetReader();
        loadList();
      } else {
        renderList();
      }
    }
  });

  document.addEventListener('click', (event) => {
    if (event.target.closest('.accountswitch') || event.target.closest('#provider-picker')) return;
    closeMenus();
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && (!$('#account-menu').hidden || !$('#provider-menu').hidden)) {
      closeMenus({ restoreFocus: true });
      return;
    }
    if (event.key === 'Escape' && !$('#composer').hidden) {
      closeComposer();
      return;
    }
    if (event.key === '/' && document.activeElement?.tagName !== 'INPUT' && document.activeElement?.tagName !== 'TEXTAREA' && !document.activeElement?.isContentEditable) {
      if (!$('#dialog').hidden) return;
      event.preventDefault();
      $('#search').focus();
    }
  });

  // ── Boot ─────────────────────────────────────────────────────────────────
  (async () => {
    if (demo) {
      const demoProviders = [
        { id: 'exchange', label: 'Exchange (EWS)', kind: 'ews', domains: [], imap: null, smtp: null },
        { id: 'gmail', label: 'Gmail', kind: 'imap', domains: ['gmail.com', 'googlemail.com'], imap: { host: 'imap.gmail.com', port: 993, secure: true }, smtp: { host: 'smtp.gmail.com', port: 465, secure: true } },
        { id: 'qq', label: 'QQ 邮箱', kind: 'imap', domains: ['qq.com', 'foxmail.com'], imap: { host: 'imap.qq.com', port: 993, secure: true }, smtp: { host: 'smtp.qq.com', port: 465, secure: true } },
        { id: 'custom', label: '自定义 IMAP/SMTP', kind: 'imap', domains: [], imap: null, smtp: null },
      ];
      const accounts = [
        {
          id: 'demo',
          configured: true,
          provider: 'gmail',
          kind: 'imap',
          providerLabel: 'Gmail',
          email: 'demo@example.com',
          imapHost: 'imap.gmail.com',
          imapPort: 993,
          smtpHost: 'smtp.gmail.com',
          smtpPort: 465,
          active: true,
        },
        {
          id: 'demo-exchange',
          configured: true,
          provider: 'exchange',
          kind: 'ews',
          providerLabel: 'Exchange (EWS)',
          email: 'demo@company.com',
          endpoint: 'https://mail.company.com/EWS/Exchange.asmx',
          username: 'demo',
          domain: 'COMPANY',
          active: false,
        },
      ];
      applySetupPayload({ accounts, activeId: 'demo', account: accounts[0], providers: demoProviders });
      hideSetup();
      renderConnectingAccount();
      await reloadMailbox();
      const open = params.get('open');
      if (open) await selectMessage(open);
      return;
    }
    try {
      const setup = await api('setup');
      applySetupPayload(setup);
      if (!setup.account?.configured) {
        showSetup(setup.account, { mode: setup.account?.id ? 'edit' : 'add' });
        return;
      }
      hideSetup();
      renderConnectingAccount();
    } catch (error) {
      showSetup({}, { mode: 'add' });
      setupStatus(t('setup.connectionFailed', { message: localizeError(error) }), 'error');
      return;
    }
    await reloadMailbox();
    const open = params.get('open');
    if (open) await selectMessage(open);
  })();
})();
