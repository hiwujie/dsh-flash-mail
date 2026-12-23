// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin

/**
 * Built-in provider presets. Exchange/EWS and IMAP/SMTP accounts share the same
 * account list; these entries only supply transport kind, server names and
 * ports for common providers.
 */
export const PROVIDERS = {
  exchange: {
    id: 'exchange',
    label: 'Exchange (EWS)',
    kind: 'ews',
    domains: [],
    imap: null,
    smtp: null,
  },
  gmail: {
    id: 'gmail',
    label: 'Gmail',
    kind: 'imap',
    domains: ['gmail.com', 'googlemail.com'],
    imap: { host: 'imap.gmail.com', port: 993, secure: true },
    pop3: { host: 'pop.gmail.com', port: 995, secure: true },
    smtp: { host: 'smtp.gmail.com', port: 465, secure: true },
  },
  qq: {
    id: 'qq',
    label: 'QQ 邮箱',
    kind: 'imap',
    domains: ['qq.com', 'foxmail.com'],
    imap: { host: 'imap.qq.com', port: 993, secure: true },
    pop3: { host: 'pop.qq.com', port: 995, secure: true },
    smtp: { host: 'smtp.qq.com', port: 465, secure: true },
  },
  '163': {
    id: '163',
    label: '163 邮箱',
    kind: 'imap',
    domains: ['163.com'],
    imap: { host: 'imap.163.com', port: 993, secure: true },
    pop3: { host: 'pop.163.com', port: 995, secure: true },
    smtp: { host: 'smtp.163.com', port: 465, secure: true },
  },
  '126': {
    id: '126',
    label: '126 邮箱',
    kind: 'imap',
    domains: ['126.com'],
    imap: { host: 'imap.126.com', port: 993, secure: true },
    pop3: { host: 'pop.126.com', port: 995, secure: true },
    smtp: { host: 'smtp.126.com', port: 465, secure: true },
  },
  yeah: {
    id: 'yeah',
    label: 'Yeah 邮箱',
    kind: 'imap',
    domains: ['yeah.net'],
    imap: { host: 'imap.yeah.net', port: 993, secure: true },
    pop3: { host: 'pop.yeah.net', port: 995, secure: true },
    smtp: { host: 'smtp.yeah.net', port: 465, secure: true },
  },
  outlook: {
    id: 'outlook',
    label: 'Outlook',
    kind: 'imap',
    domains: ['outlook.com', 'hotmail.com', 'live.com', 'msn.com'],
    imap: { host: 'outlook.office365.com', port: 993, secure: true },
    pop3: { host: 'pop-mail.outlook.com', port: 995, secure: true },
    smtp: { host: 'smtp.office365.com', port: 587, secure: false },
  },
  icloud: {
    id: 'icloud',
    label: 'iCloud 邮箱',
    kind: 'imap',
    domains: ['icloud.com', 'me.com', 'mac.com'],
    imap: { host: 'imap.mail.me.com', port: 993, secure: true },
    pop3: { host: 'pop.mail.me.com', port: 995, secure: true },
    smtp: { host: 'smtp.mail.me.com', port: 587, secure: false },
  },
  yahoo: {
    id: 'yahoo',
    label: 'Yahoo 邮箱',
    kind: 'imap',
    domains: ['yahoo.com', 'ymail.com'],
    imap: { host: 'imap.mail.yahoo.com', port: 993, secure: true },
    pop3: { host: 'pop.mail.yahoo.com', port: 995, secure: true },
    smtp: { host: 'smtp.mail.yahoo.com', port: 465, secure: true },
  },
  custom: {
    id: 'custom',
    label: '自定义 IMAP/SMTP',
    kind: 'imap',
    domains: [],
    imap: null,
    smtp: null,
  },
};

export function listProviders() {
  return Object.values(PROVIDERS).map((provider) => ({
    id: provider.id,
    label: provider.label,
    kind: provider.kind,
    domains: [...provider.domains],
    imap: provider.imap ? { ...provider.imap } : null,
    pop3: provider.pop3 ? { ...provider.pop3 } : null,
    smtp: provider.smtp ? { ...provider.smtp } : null,
  }));
}

export function emailDomain(email) {
  const value = String(email ?? '').trim().toLowerCase();
  const at = value.lastIndexOf('@');
  return at > 0 ? value.slice(at + 1) : '';
}

/** Provider id implied by an email domain, or `custom` when nothing matches. */
export function inferProvider(email) {
  const domain = emailDomain(email);
  if (!domain) return 'custom';
  for (const provider of Object.values(PROVIDERS)) {
    if (provider.domains.includes(domain)) return provider.id;
  }
  return 'custom';
}
