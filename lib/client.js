// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin

/**
 * Host sidebar entry for the Exchange mailbox. The panel itself is a plain
 * same-origin page; this module only mounts the iframe, forwards the Host theme
 * and language, and re-registers the sidebar label when the language changes.
 */
window.__ModuleLoader__.load({
  id: 'dsh-exchange-mail',
  factory(require) {
    let React = require('react');
    if (!React.useEffect && React.default) React = React.default;
    const h = React.createElement;

    const NS = 'dsh-exchange-mail';
    const FRAME_ID = 'dsh-exchange-mail-frame';
    const PANEL_PATH = '/dsh-exchange-mail/panel/';
    const MESSAGES = {
      zh: { 'sidebar.label': '邮件', 'badge.unread': '未读 {count} 封' },
      en: { 'sidebar.label': 'Mail', 'badge.unread': '{count} unread' },
    };
    const UNREAD_URL = new URL('/dsh-exchange-mail/api/unread', location.origin);
    const UNREAD_POLL_MS = 60 * 1000;

    let activeLang = 'en';
    let translate = (key, params) => {
      const template = MESSAGES.en[key] ?? key;
      if (!params) return template;
      return template.replace(/\{(\w+)\}/g, (match, name) => (name in params ? String(params[name]) : match));
    };

    const badgeStyle = {
      position: 'absolute',
      top: -7,
      right: -5,
      minWidth: 14,
      height: 14,
      padding: '0 3px',
      boxSizing: 'border-box',
      borderRadius: 7,
      background: 'var(--dsw-alias-state-business-primary, #4168df)',
      color: 'var(--dsw-alias-label-primary-inverted, #fff)',
      font: '600 9px/14px ui-sans-serif, system-ui, sans-serif',
      textAlign: 'center',
      whiteSpace: 'nowrap',
      pointerEvents: 'none',
    };

    function currentTheme() {
      return document.body.hasAttribute('data-ds-dark-theme') ||
        document.documentElement.dataset.theme === 'dark'
        ? 'dark'
        : 'light';
    }

    function panelUrl() {
      const url = new URL(PANEL_PATH, location.origin);
      url.searchParams.set('theme', currentTheme());
      url.searchParams.set('lang', activeLang);
      return url.href;
    }

    function syncFrame() {
      const frame = document.getElementById(FRAME_ID);
      if (!frame) return;
      frame.title = translate('sidebar.label');
      frame.contentWindow?.postMessage(
        { source: 'dsh-exchange-mail-host', theme: currentTheme(), lang: activeLang },
        location.origin,
      );
    }

    function MailPanel() {
      const frame = React.useRef(null);
      const [src] = React.useState(panelUrl);

      React.useEffect(() => {
        const sync = () => syncFrame();
        const observer = new MutationObserver(sync);
        observer.observe(document.body, { attributes: true, attributeFilter: ['data-ds-dark-theme', 'class'] });
        observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class'] });
        const node = frame.current;
        node?.addEventListener('load', sync);
        sync();
        return () => {
          observer.disconnect();
          node?.removeEventListener('load', sync);
        };
      }, []);

      return h(
        'div',
        {
          style: {
            display: 'flex',
            flexDirection: 'column',
            width: '100%',
            height: '100%',
            minWidth: 0,
            minHeight: 0,
            flex: 1,
          },
        },
        h('iframe', {
          ref: frame,
          id: FRAME_ID,
          src,
          title: translate('sidebar.label'),
          referrerPolicy: 'no-referrer',
          style: {
            border: 0,
            display: 'block',
            width: '100%',
            height: '100%',
            flex: 1,
            minHeight: 0,
            colorScheme: currentTheme(),
          },
        }),
      );
    }

    function Icon({ size = 16 }) {
      const [unread, setUnread] = React.useState(0);
      React.useEffect(() => {
        let disposed = false;
        const applyCount = (value) => {
          const count = Number(value);
          if (disposed || !Number.isFinite(count)) return;
          setUnread(count > 0 ? Math.floor(count) : 0);
        };
        const load = async (force) => {
          try {
            const url = new URL(UNREAD_URL);
            if (force) url.searchParams.set('refresh', '1');
            const response = await fetch(url, {
              cache: 'no-store',
              credentials: 'same-origin',
              headers: { accept: 'application/json' },
            });
            if (!response.ok) return;
            const payload = await response.json();
            applyCount(payload?.connected === false ? 0 : payload?.unreadCount);
          } catch {
            // Keep the last known count while offline or while Exchange is unstable.
          }
        };
        void load(false);
        const timer = setInterval(() => void load(false), UNREAD_POLL_MS);
        const onFocus = () => void load(true);
        const onVisibility = () => {
          if (document.visibilityState === 'visible') onFocus();
        };
        const onMessage = (event) => {
          if (event.origin !== location.origin) return;
          const data = event.data;
          if (data?.source === 'dsh-exchange-mail-panel' && data.type === 'unread') applyCount(data.count);
        };
        window.addEventListener('focus', onFocus);
        document.addEventListener('visibilitychange', onVisibility);
        window.addEventListener('message', onMessage);
        return () => {
          disposed = true;
          clearInterval(timer);
          window.removeEventListener('focus', onFocus);
          document.removeEventListener('visibilitychange', onVisibility);
          window.removeEventListener('message', onMessage);
        };
      }, []);
      const label = translate('badge.unread', { count: unread });
      return h(
        'span',
        {
          style: {
            position: 'relative',
            display: 'inline-flex',
            width: size,
            height: size,
            alignItems: 'center',
            justifyContent: 'center',
          },
        },
        h(
          'svg',
          {
            width: size,
            height: size,
            viewBox: '0 0 24 24',
            fill: 'none',
            stroke: 'currentColor',
            strokeWidth: 1.5,
            'aria-hidden': true,
          },
          h('rect', { x: 3, y: 5, width: 18, height: 14, rx: 3 }),
          h('path', { d: 'm4 7.5 8 5.5 8-5.5' }),
        ),
        unread > 0 &&
          h(
            'span',
            { style: badgeStyle, title: label, 'aria-label': label },
            unread > 99 ? '99+' : String(unread),
          ),
      );
    }

    function registerLocale(ctx) {
      const locale = ctx.locale;
      activeLang = locale.getSnapshot().active;
      translate = locale.bind(NS);

      ctx.effect(() => {
        try {
          return locale.register(NS, MESSAGES);
        } catch (error) {
          console.warn('[dsh-exchange-mail] locale dictionary already registered', error);
          return () => {};
        }
      }, 'dsh-exchange-mail: locale dictionary');

      ctx.effect(() => {
        let sidebar;
        const mount = () => {
          sidebar?.();
          sidebar = ctx.slots.inject('sidebar.panellist', () =>
            ctx.slots.register(
              {
                name: 'sidebar.panellist',
                id: 'dsh-exchange-mail',
                order: 46,
                label: locale.bind(NS)('sidebar.label'),
              },
              Icon,
            ),
          );
        };
        mount();
        const unsubscribe = locale.subscribe(() => {
          activeLang = locale.getSnapshot().active;
          translate = locale.bind(NS);
          mount();
          syncFrame();
        });
        return () => {
          unsubscribe();
          sidebar?.();
        };
      }, 'dsh-exchange-mail: sidebar entry');
    }

    function apply(ctx) {
      registerLocale(ctx);
      ctx.effect(
        () =>
          ctx.slots.inject('main', () =>
            ctx.slots.register({ name: 'main', key: 'dsh-exchange-mail' }, MailPanel),
          ),
        'dsh-exchange-mail: panel',
      );
    }

    return { apply, inject: ['slots', 'locale'], MailPanel };
  },
});
