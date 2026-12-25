// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin

/**
 * Local account store. Exchange/EWS and IMAP/SMTP mailboxes live in one JSON
 * file, with one account selected at a time. Legacy single-Exchange configs
 * are migrated on first read. The file is written atomically with 0600
 * permissions; no API response ever includes a stored password.
 */
import { randomUUID } from 'node:crypto';
import { chmod, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { MailError } from './errors.js';
import { PROVIDERS, inferProvider } from './providers.js';

const CONFIG_FILE = 'config.json';
const CONFIG_VERSION = 3;
const MAX_DISPLAY_NAME = 120;
const REMOVED_OAUTH_PROBLEM = '原 OAuth2 登录已移除，请改用应用专用密码重新保存账号，或删除该账号';

const ENV_KEYS = {
  endpoint: 'FLASH_MAIL_ENDPOINT',
  username: 'FLASH_MAIL_USERNAME',
  password: 'FLASH_MAIL_PASSWORD',
  domain: 'FLASH_MAIL_DOMAIN',
  email: 'FLASH_MAIL_EMAIL',
  displayName: 'FLASH_MAIL_DISPLAY_NAME',
  insecureTls: 'FLASH_MAIL_INSECURE_TLS',
};

export function homeDirectory() {
  const value = process.env.FLASH_MAIL_HOME || process.env.DSH_FLASH_MAIL_HOME || '';
  return String(value).trim() || join(homedir(), '.dsh-flash-mail');
}

export function configPath() {
  return join(homeDirectory(), CONFIG_FILE);
}

function text(value, maximum = 400) {
  return String(value ?? '').trim().slice(0, maximum);
}

function env(name) {
  const value = process.env[ENV_KEYS[name]];
  return typeof value === 'string' ? value.trim() : '';
}

function envIsSet(name) {
  return env(name) !== '';
}

function parseBoolean(value) {
  if (value === true) return true;
  const raw = String(value ?? '').trim().toLowerCase();
  return raw === 'true' || raw === '1' || raw === 'yes' || raw === 'on';
}

function parsePort(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const port = Number.parseInt(String(value), 10);
  return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : NaN;
}

export function normalizeAccount(input = {}, { passwordFallback = '' } = {}) {
  const email = text(input.email).toLowerCase();
  const providerId = text(input.provider).toLowerCase() || inferProvider(email);
  const provider = PROVIDERS[providerId];
  if (!provider) throw new MailError('INVALID_CONFIG', `不支持的邮箱服务商：${providerId}`);

  const password = String(input.password ?? '') || passwordFallback || '';
  if (provider.kind === 'ews') {
    return {
      id: text(input.id, 100),
      provider: 'exchange',
      kind: 'ews',
      email,
      displayName: text(input.displayName, MAX_DISPLAY_NAME),
      password,
      endpoint: text(input.endpoint).replace(/\/+$/, ''),
      username: text(input.username),
      domain: text(input.domain),
      insecureTls: parseBoolean(input.insecureTls),
    };
  }

  const imapInput = input.imap && typeof input.imap === 'object' ? input.imap : {};
  const smtpInput = input.smtp && typeof input.smtp === 'object' ? input.smtp : {};
  const pop3Input = input.pop3 && typeof input.pop3 === 'object' ? input.pop3 : {};
  const imapHost = text(input.imapHost ?? imapInput.host) || provider.imap?.host || '';
  const smtpHost = text(input.smtpHost ?? smtpInput.host) || provider.smtp?.host || '';
  const pop3Host = text(input.pop3Host ?? pop3Input.host) || provider.pop3?.host || '';
  const imapPort = parsePort(input.imapPort ?? imapInput.port, provider.imap?.port ?? 993);
  const smtpPort = parsePort(input.smtpPort ?? smtpInput.port, provider.smtp?.port ?? 465);
  const pop3Port = parsePort(input.pop3Port ?? pop3Input.port, provider.pop3?.port ?? 995);
  const imapSecureInput = input.imapSecure ?? imapInput.secure;
  const smtpSecureInput = input.smtpSecure ?? smtpInput.secure;
  const pop3SecureInput = input.pop3Secure ?? pop3Input.secure;
  const receiveProtocol = input.receiveProtocol === 'pop3' ? 'pop3' : 'imap';

  return {
    id: text(input.id, 100),
    provider: provider.id,
    kind: 'imap',
    email,
    displayName: text(input.displayName, MAX_DISPLAY_NAME),
    password,
    receiveProtocol,
    imapHost,
    imapPort,
    imapSecure: imapSecureInput === undefined ? imapPort === 993 : parseBoolean(imapSecureInput),
    smtpHost,
    smtpPort,
    smtpSecure: smtpSecureInput === undefined ? smtpPort === 465 : parseBoolean(smtpSecureInput),
    pop3Host,
    pop3Port,
    pop3Secure: pop3SecureInput === undefined ? pop3Port === 995 : parseBoolean(pop3SecureInput),
    insecureTls: parseBoolean(input.insecureTls),
  };
}

export function validateAccount(account) {
  const problems = [];
  if (account.provider === 'exchange' || account.kind === 'ews') {
    if (!account.endpoint) problems.push('EWS 地址不能为空');
    else if (!/^https:\/\/[^\s]+$/i.test(account.endpoint)) problems.push('EWS 地址必须使用 https://');
    if (!account.username) problems.push('用户名不能为空');
    if (!account.domain) problems.push('域名不能为空');
    if (!account.password) problems.push('密码不能为空');
    return problems;
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(account.email)) problems.push('邮箱地址格式不正确');
  if (!account.provider || !PROVIDERS[account.provider]) problems.push('邮箱服务商无效');
  if (!account.password) problems.push('密码或授权码不能为空');
  if (account.receiveProtocol === 'pop3') {
    if (!account.pop3Host || /[\s/]/.test(account.pop3Host)) problems.push('POP3 服务器地址无效');
    if (!Number.isInteger(account.pop3Port)) problems.push('POP3 端口无效');
    if (account.pop3Secure === false) problems.push('POP3 仅支持隐式 TLS');
  } else {
    if (!account.imapHost || /[\s/]/.test(account.imapHost)) problems.push('IMAP 服务器地址无效');
    if (!Number.isInteger(account.imapPort)) problems.push('IMAP 端口无效');
  }
  if (!account.smtpHost || /[\s/]/.test(account.smtpHost)) problems.push('SMTP 服务器地址无效');
  if (!Number.isInteger(account.smtpPort)) problems.push('SMTP 端口无效');
  return problems;
}

function emptyStore() {
  return { configVersion: CONFIG_VERSION, activeId: '', accounts: [] };
}

function isLegacyExchange(parsed) {
  return Boolean(parsed && typeof parsed === 'object' && !Array.isArray(parsed?.accounts)) &&
    ['endpoint', 'username', 'password', 'domain'].some((key) => typeof parsed[key] === 'string' && parsed[key].trim());
}

function legacyToStore(parsed) {
  const account = {
    id: randomUUID(),
    provider: 'exchange',
    email: text(parsed.email),
    displayName: text(parsed.displayName, MAX_DISPLAY_NAME),
    password: String(parsed.password ?? ''),
    endpoint: text(parsed.endpoint).replace(/\/+$/, ''),
    username: text(parsed.username),
    domain: text(parsed.domain),
    insecureTls: parseBoolean(parsed.insecureTls),
    updatedAt: new Date().toISOString(),
  };
  return { store: { configVersion: CONFIG_VERSION, activeId: account.id, accounts: [account] }, migrated: true };
}

function normalizeStore(parsed) {
  let migrated = parsed?.configVersion !== CONFIG_VERSION;
  const accounts = (Array.isArray(parsed?.accounts) ? parsed.accounts : [])
    .filter((account) => account && typeof account === 'object' && !Array.isArray(account))
    .map((stored) => {
      const account = { ...stored };
      const removedOAuth = account.authKind === 'oauth2' || account.removedAuth === 'oauth2';
      for (const key of ['authKind', 'oauthClientId', 'oauthClientSecret', 'oauth']) {
        if (Object.hasOwn(account, key)) {
          delete account[key];
          migrated = true;
        }
      }
      if (removedOAuth) {
        // OAuth accounts were never password accounts. Drop unused credentials
        // and leave a marker so the UI can ask the user to set up a fresh one.
        for (const key of ['password', 'removedAuth']) {
          if (Object.hasOwn(account, key) && account[key] !== (key === 'removedAuth' ? 'oauth2' : '')) {
            migrated = true;
          }
        }
        account.password = '';
        account.removedAuth = 'oauth2';
      } else if (Object.hasOwn(account, 'removedAuth')) {
        delete account.removedAuth;
        migrated = true;
      }
      return account;
    });
  const activeId = accounts.some((account) => account.id === parsed?.activeId)
    ? parsed.activeId
    : accounts[0]?.id || '';
  return { store: { configVersion: CONFIG_VERSION, activeId, accounts }, migrated };
}

/** OAuth is gone, so remove its token document even when no account remains. */
async function removeOAuthTokens() {
  await rm(join(homeDirectory(), 'data', 'oauth-tokens.json'), { force: true }).catch(() => {});
}

async function readStored() {
  const file = configPath();
  let raw;
  try {
    raw = await readFile(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return { store: emptyStore(), migrated: false };
    throw new MailError('INVALID_CONFIG', `无法读取配置文件 ${file}：${error.message}`, { cause: error });
  }
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed?.accounts)) return normalizeStore(parsed);
    if (isLegacyExchange(parsed)) return legacyToStore(parsed);
    return { store: emptyStore(), migrated: false };
  } catch (error) {
    throw new MailError('INVALID_CONFIG', `配置文件 ${file} 不是合法 JSON：${error.message}`, { cause: error });
  }
}

async function fileExists(file) {
  try {
    return (await stat(file)).isFile();
  } catch {
    return false;
  }
}

async function writeStored(store) {
  const directory = homeDirectory();
  const file = configPath();
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const payload = {
    configVersion: CONFIG_VERSION,
    activeId: store.activeId,
    accounts: store.accounts,
    updatedAt: new Date().toISOString(),
  };
  const temporary = `${file}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  await writeFile(temporary, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 });
  await chmod(temporary, 0o600).catch(() => {});
  await rename(temporary, file);
  await chmod(file, 0o600).catch(() => {});
}

function findInStore(store, selector) {
  const wanted = text(selector);
  if (!wanted) {
    return store.accounts.find((account) => account.id === store.activeId) || null;
  }
  return (
    store.accounts.find((account) => account.id === wanted) ||
    store.accounts.find((account) => String(account.email || '').toLowerCase() === wanted.toLowerCase()) ||
    null
  );
}

function accountFromStored(stored, source) {
  const account = normalizeAccount(stored);
  if (stored.removedAuth === 'oauth2') {
    return {
      ...account,
      id: String(stored.id || ''),
      configured: false,
      problems: [REMOVED_OAUTH_PROBLEM],
      removedAuth: 'oauth2',
      source,
    };
  }
  const problems = validateAccount(account);
  return {
    ...account,
    id: String(stored.id || ''),
    configured: problems.length === 0,
    problems,
    source,
  };
}

function envAccount(base) {
  const anyEnv = Object.keys(ENV_KEYS).some((name) => envIsSet(name));
  if (!anyEnv) return null;
  return normalizeAccount({
    id: base?.id && base.id !== 'env' ? base.id : 'env',
    provider: 'exchange',
    email: env('email') || base?.email || '',
    displayName: env('displayName') || base?.displayName || '',
    endpoint: env('endpoint') || base?.endpoint || '',
    username: env('username') || base?.username || '',
    password: env('password') || base?.password || '',
    domain: env('domain') || base?.domain || '',
    insecureTls: envIsSet('insecureTls') ? env('insecureTls') : base?.insecureTls,
  });
}

/** All accounts with the effective active selection, plus the active account. */
export async function loadConfig() {
  const { store, migrated } = await readStored();
  if (migrated) await writeStored(store);
  await removeOAuthTokens();
  const source = (await fileExists(configPath())) ? 'file' : 'none';
  let accounts = store.accounts.map((stored) => accountFromStored(stored, source));
  let activeId = store.activeId;
  const base = accounts.find((account) => account.id === activeId && account.provider === 'exchange') ||
    accounts.find((account) => account.provider === 'exchange') ||
    null;
  const fromEnv = envAccount(base);
  if (fromEnv) {
    const info = { ...fromEnv, configured: validateAccount(fromEnv).length === 0, problems: validateAccount(fromEnv), source: 'environment' };
    const index = accounts.findIndex((account) => account.id === info.id);
    if (index >= 0) accounts[index] = info;
    else accounts.push(info);
    activeId = info.id;
  }
  const active = accounts.find((account) => account.id === activeId) || accounts[0] || null;
  if (!activeId && active) activeId = active.id;
  return {
    activeId: active?.id || '',
    accounts,
    active,
    source: fromEnv ? 'environment' : source,
  };
}

/** Resolve a selector (id or email) or the saved active account. */
export async function loadAccount(selector = '') {
  const config = await loadConfig();
  if (!selector) {
    return config.active || { configured: false, problems: [], source: 'none', accounts: config.accounts, activeId: config.activeId };
  }
  const wanted = String(selector).trim();
  const account = config.accounts.find((item) => item.id === wanted) ||
    config.accounts.find((item) => item.email && item.email.toLowerCase() === wanted.toLowerCase());
  if (!account) throw new MailError('ACCOUNT_NOT_FOUND', '找不到指定的邮箱账号', { status: 404 });
  return account;
}

/**
 * Add or update an account. A missing password keeps the saved password for an
 * existing account. Newly saved accounts become the active mailbox.
 */
export async function saveAccount(input = {}, { activate = true } = {}) {
  const { store } = await readStored();
  const requestedId = text(input.id, 100) === 'env' ? '' : text(input.id, 100);
  let existing = requestedId ? store.accounts.find((account) => account.id === requestedId) : null;
  if (requestedId && !existing) throw new MailError('ACCOUNT_NOT_FOUND', '要修改的邮箱账号不存在', { status: 404 });

  const email = text(input.email).toLowerCase();
  const providerId = text(input.provider).toLowerCase() || inferProvider(email);
  if (!existing) {
    existing =
      store.accounts.find((account) => String(account.email || '').toLowerCase() === email && account.provider === providerId) || null;
  }
  const account = normalizeAccount(
    { ...input, id: existing?.id || '', provider: providerId },
    { passwordFallback: existing?.removedAuth === 'oauth2' ? '' : existing?.password || '' },
  );
  const problems = validateAccount(account);
  if (problems.length) throw new MailError('INVALID_CONFIG', problems.join('；'));
  if (!account.id) account.id = randomUUID();

  const stored = {
    id: account.id,
    provider: account.provider,
    email: account.email,
    displayName: account.displayName,
    password: account.password,
    receiveProtocol: account.receiveProtocol,
    insecureTls: account.insecureTls,
    updatedAt: new Date().toISOString(),
  };
  if (account.kind === 'ews') {
    Object.assign(stored, {
      endpoint: account.endpoint,
      username: account.username,
      domain: account.domain,
    });
  } else {
    Object.assign(stored, {
      imapHost: account.imapHost,
      imapPort: account.imapPort,
      imapSecure: account.imapSecure,
      smtpHost: account.smtpHost,
      smtpPort: account.smtpPort,
      smtpSecure: account.smtpSecure,
      pop3Host: account.pop3Host,
      pop3Port: account.pop3Port,
      pop3Secure: account.pop3Secure,
    });
  }
  const index = store.accounts.findIndex((item) => item.id === account.id);
  if (index >= 0) store.accounts[index] = stored;
  else store.accounts.push(stored);
  if (activate || !store.activeId) store.activeId = account.id;
  await writeStored(store);
  return loadConfig();
}

export async function selectAccount(selector) {
  const { store } = await readStored();
  const account = findInStore(store, selector);
  if (!account) throw new MailError('ACCOUNT_NOT_FOUND', '找不到指定的邮箱账号', { status: 404 });
  store.activeId = account.id;
  await writeStored(store);
  return loadConfig();
}

/** Delete the selected account and make the first remaining account active. */
export async function deleteAccount(selector = '') {
  const { store } = await readStored();
  const account = findInStore(store, selector);
  if (!account) throw new MailError('ACCOUNT_NOT_FOUND', '找不到指定的邮箱账号', { status: 404 });
  store.accounts = store.accounts.filter((item) => item.id !== account.id);
  store.activeId = store.accounts[0]?.id || '';
  await writeStored(store);
  return loadConfig();
}

export function publicAccount(account, activeId = '') {
  const email = account.email || '';
  const maskedEmail = email
    ? email.replace(/^([^@]{1,2})[^@]*(@.*)$/, (_, head, tail) => `${head}***${tail}`)
    : '';
  const info = {
    id: account.id || '',
    configured: Boolean(account.configured),
    provider: account.provider || '',
    providerLabel: PROVIDERS[account.provider]?.label || '',
    kind: account.provider === 'exchange' || account.kind === 'ews' ? 'ews' : 'imap',
    email,
    maskedEmail,
    displayName: account.displayName || email.split('@')[0] || (account.kind === 'ews' ? account.username || '' : ''),
    insecureTls: Boolean(account.insecureTls),
    hasPassword: Boolean(account.password),
    receiveProtocol: account.receiveProtocol === 'pop3' ? 'pop3' : 'imap',
    removedAuth: account.removedAuth === 'oauth2' ? 'oauth2' : '',
    configPath: configPath(),
    source: account.source || 'none',
    active: Boolean(account.id) && account.id === activeId,
    problems: Array.isArray(account.problems) ? account.problems : [],
  };
  if (info.kind === 'ews') {
    Object.assign(info, {
      endpoint: account.endpoint || '',
      username: account.username || '',
      usernameHint: account.username ? `${account.username.slice(0, 2)}***` : '',
      domain: account.domain || '',
    });
  } else {
    Object.assign(info, {
      imapHost: account.imapHost || '',
      imapPort: account.imapPort || 0,
      imapSecure: Boolean(account.imapSecure),
      smtpHost: account.smtpHost || '',
      smtpPort: account.smtpPort || 0,
      smtpSecure: Boolean(account.smtpSecure),
      pop3Host: account.pop3Host || '',
      pop3Port: account.pop3Port || 0,
      pop3Secure: account.pop3Secure !== false,
    });
  }
  return info;
}

export function publicConfig(config) {
  return {
    activeId: config.activeId || '',
    account: config.active ? publicAccount(config.active, config.activeId) : null,
    accounts: config.accounts.map((account) => publicAccount(account, config.activeId)),
  };
}

export { CONFIG_VERSION, ENV_KEYS };
