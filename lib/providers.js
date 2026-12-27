// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin
// Modified 2026-12-27: expanded tested provider presets (Tencent Exmail, Aliyun,
// Sina, Sohu, 139/189/188, Fastmail, Zoho, Yandex, AOL, GMX, WEB.DE, mail.com,
// Mail.ru, Naver, Daum, Titan, Orange, T-Online, Seznam, WP.pl, Proton Bridge)
// and subdomain-aware inference.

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
  exmail: {
    id: 'exmail',
    label: '腾讯企业邮箱',
    kind: 'imap',
    domains: ['exmail.qq.com'],
    imap: { host: 'imap.exmail.qq.com', port: 993, secure: true },
    smtp: { host: 'smtp.exmail.qq.com', port: 465, secure: true },
  },
  aliyun: {
    id: 'aliyun',
    label: '阿里邮箱',
    kind: 'imap',
    domains: ['aliyun.com'],
    imap: { host: 'imap.aliyun.com', port: 993, secure: true },
    smtp: { host: 'smtp.aliyun.com', port: 465, secure: true },
  },
  sina: {
    id: 'sina',
    label: '新浪邮箱',
    kind: 'imap',
    domains: ['sina.com', 'sina.cn'],
    imap: { host: 'imap.sina.com', port: 993, secure: true },
    smtp: { host: 'smtp.sina.com', port: 465, secure: true },
  },
  sohu: {
    id: 'sohu',
    label: '搜狐邮箱',
    kind: 'imap',
    domains: ['sohu.com'],
    imap: { host: 'imap.sohu.com', port: 993, secure: true },
    smtp: { host: 'smtp.sohu.com', port: 465, secure: true },
  },
  '139': {
    id: '139',
    label: '中国移动 139 邮箱',
    kind: 'imap',
    domains: ['139.com'],
    imap: { host: 'imap.139.com', port: 993, secure: true },
    smtp: { host: 'smtp.139.com', port: 465, secure: true },
  },
  '189': {
    id: '189',
    label: '中国电信 189 邮箱',
    kind: 'imap',
    domains: ['189.cn'],
    imap: { host: 'imap.189.cn', port: 993, secure: true },
    smtp: { host: 'smtp.189.cn', port: 465, secure: true },
  },
  '188': {
    id: '188',
    label: '网易 188 邮箱',
    kind: 'imap',
    domains: ['188.com'],
    imap: { host: 'imap.188.com', port: 993, secure: true },
    smtp: { host: 'smtp.188.com', port: 465, secure: true },
  },
  fastmail: {
    id: 'fastmail',
    label: 'Fastmail',
    kind: 'imap',
    domains: ['fastmail.com', 'fastmail.fm'],
    imap: { host: 'imap.fastmail.com', port: 993, secure: true },
    smtp: { host: 'smtp.fastmail.com', port: 465, secure: true },
  },
  zoho: {
    id: 'zoho',
    label: 'Zoho Mail',
    kind: 'imap',
    domains: ['zoho.com'],
    imap: { host: 'imap.zoho.com', port: 993, secure: true },
    smtp: { host: 'smtp.zoho.com', port: 465, secure: true },
  },
  yandex: {
    id: 'yandex',
    label: 'Yandex Mail',
    kind: 'imap',
    domains: ['yandex.com', 'yandex.ru'],
    imap: { host: 'imap.yandex.com', port: 993, secure: true },
    smtp: { host: 'smtp.yandex.com', port: 465, secure: true },
  },
  aol: {
    id: 'aol',
    label: 'AOL Mail',
    kind: 'imap',
    domains: ['aol.com'],
    imap: { host: 'imap.aol.com', port: 993, secure: true },
    smtp: { host: 'smtp.aol.com', port: 465, secure: true },
  },
  gmx: {
    id: 'gmx',
    label: 'GMX',
    kind: 'imap',
    domains: ['gmx.com', 'gmx.net', 'gmx.de'],
    imap: { host: 'imap.gmx.com', port: 993, secure: true },
    smtp: { host: 'smtp.gmx.com', port: 587, secure: false },
  },
  webde: {
    id: 'webde',
    label: 'WEB.DE',
    kind: 'imap',
    domains: ['web.de'],
    imap: { host: 'imap.web.de', port: 993, secure: true },
    smtp: { host: 'smtp.web.de', port: 587, secure: false },
  },
  mailcom: {
    id: 'mailcom',
    label: 'mail.com',
    kind: 'imap',
    domains: ['mail.com'],
    imap: { host: 'imap.mail.com', port: 993, secure: true },
    smtp: { host: 'smtp.mail.com', port: 587, secure: false },
  },
  mailru: {
    id: 'mailru',
    label: 'Mail.ru',
    kind: 'imap',
    domains: ['mail.ru'],
    imap: { host: 'imap.mail.ru', port: 993, secure: true },
    smtp: { host: 'smtp.mail.ru', port: 465, secure: true },
  },
  naver: {
    id: 'naver',
    label: 'Naver Mail',
    kind: 'imap',
    domains: ['naver.com'],
    imap: { host: 'imap.naver.com', port: 993, secure: true },
    smtp: { host: 'smtp.naver.com', port: 465, secure: true },
  },
  daum: {
    id: 'daum',
    label: 'Daum / Kakao Mail',
    kind: 'imap',
    domains: ['daum.net', 'kakao.com', 'hanmail.net'],
    imap: { host: 'imap.daum.net', port: 993, secure: true },
    smtp: { host: 'smtp.daum.net', port: 465, secure: true },
  },
  titan: {
    id: 'titan',
    label: 'Titan Email',
    kind: 'imap',
    domains: ['titan.email'],
    imap: { host: 'imap.titan.email', port: 993, secure: true },
    smtp: { host: 'smtp.titan.email', port: 587, secure: false },
  },
  orange: {
    id: 'orange',
    label: 'Orange Mail',
    kind: 'imap',
    domains: ['orange.fr', 'wanadoo.fr'],
    imap: { host: 'imap.orange.fr', port: 993, secure: true },
    smtp: { host: 'smtp.orange.fr', port: 587, secure: false },
  },
  tonline: {
    id: 'tonline',
    label: 'T-Online',
    kind: 'imap',
    domains: ['t-online.de'],
    imap: { host: 'secureimap.t-online.de', port: 993, secure: true },
    smtp: { host: 'securesmtp.t-online.de', port: 587, secure: false },
  },
  seznam: {
    id: 'seznam',
    label: 'Seznam Mail',
    kind: 'imap',
    domains: ['seznam.cz'],
    imap: { host: 'imap.seznam.cz', port: 993, secure: true },
    smtp: { host: 'smtp.seznam.cz', port: 587, secure: false },
  },
  wp: {
    id: 'wp',
    label: 'WP.pl Mail',
    kind: 'imap',
    domains: ['wp.pl'],
    imap: { host: 'imap.wp.pl', port: 993, secure: true },
    smtp: { host: 'smtp.wp.pl', port: 465, secure: true },
  },
  proton: {
    id: 'proton',
    label: 'Proton Mail (Bridge)',
    kind: 'imap',
    domains: ['proton.me', 'protonmail.com', 'pm.me'],
    imap: { host: '127.0.0.1', port: 1143, secure: false },
    smtp: { host: '127.0.0.1', port: 1025, secure: false },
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
    if (provider.domains.some((candidate) => domain === candidate || domain.endsWith(`.${candidate}`))) return provider.id;
  }
  return 'custom';
}
