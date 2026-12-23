// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin
// Modified 2026-12-23: concise Gmail/Outlook OAuth2 (authorization code + PKCE) built on oauth4webapi.

/**
 * Gmail / Outlook OAuth2 for IMAP + SMTP XOAUTH2 only (no Microsoft Graph).
 * The browser flow is an authorization-code flow with PKCE S256 and a local
 * loopback callback. Tokens live in data/oauth-tokens.json (0600 in a 0700
 * directory); refresh is single-flight per account and rotates the stored
 * refresh token when the provider issues a new one.
 */
import http from 'node:http';
import * as oauth from 'oauth4webapi';
import { MailError } from './errors.js';
import { createJsonStore } from './store.js';

const VERSION = 1;
const FLOW_TIMEOUT_MS = 10 * 60 * 1000;
const TOKEN_MARGIN_MS = 2 * 60 * 1000;
const tokenStore = createJsonStore({
  name: 'oauth-tokens',
  defaultValue: () => ({ version: VERSION, accounts: {} }),
  validate: (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value) && value.accounts && typeof value.accounts === 'object',
});
const pendingFlows = new Map();
const refreshing = new Map();

export const OAUTH_PROVIDERS = Object.freeze({
  gmail: {
    issuer: 'https://accounts.google.com',
    authorization_endpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
    token_endpoint: 'https://oauth2.googleapis.com/token',
    scope: 'openid email https://mail.google.com/',
    extraAuthorizationParams: { access_type: 'offline', prompt: 'consent' },
    label: 'Gmail',
  },
  outlook: {
    issuer: 'https://login.microsoftonline.com/common/v2.0',
    authorization_endpoint: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
    token_endpoint: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
    scope: 'offline_access https://outlook.office.com/IMAP.AccessAsUser.All https://outlook.office.com/SMTP.Send',
    extraAuthorizationParams: {},
    label: 'Outlook / Microsoft 365',
  },
});

export function oauthProviderId(account) {
  const provider = String(account?.provider || '');
  if (provider === 'gmail') return 'gmail';
  if (provider === 'outlook') return 'outlook';
  return '';
}

export function oauthProvider(account) {
  const id = oauthProviderId(account);
  return id ? OAUTH_PROVIDERS[id] : null;
}

function oauthError(message, code = 'OAUTH_ERROR', status = 400) {
  return new MailError(code, message, { status });
}

function validateOAuthAccount(account) {
  const config = oauthProvider(account);
  if (!config) throw oauthError('OAuth 仅支持 Gmail 与 Outlook (IMAP/SMTP XOAUTH2)', 'MAIL_UNSUPPORTED');
  const clientId = String(account?.oauthClientId || '').trim();
  if (!clientId) throw oauthError('请先在邮箱设置中填写 OAuth 客户端 ID');
  return { config, clientId, clientSecret: String(account?.oauthClientSecret || '') };
}

/** AuthorizationServer metadata for oauth4webapi; endpoints are fixed constants, no discovery needed. */
export function oauthServer(provider) {
  const config = typeof provider === 'string' ? OAUTH_PROVIDERS[provider] : provider;
  if (!config) throw oauthError('不支持的 OAuth 服务商', 'MAIL_UNSUPPORTED');
  return {
    issuer: config.issuer,
    authorization_endpoint: config.authorization_endpoint,
    token_endpoint: config.token_endpoint,
    response_types_supported: ['code'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['client_secret_post', 'none'],
  };
}

function tokenPatchFromResponse(document, previous = {}) {
  const accessToken = typeof document?.access_token === 'string' ? document.access_token : '';
  if (!accessToken) throw oauthError('OAuth 服务商未返回 access_token');
  const expiresIn = Number(document.expires_in);
  const refreshToken = typeof document.refresh_token === 'string' && document.refresh_token
    ? document.refresh_token
    : previous.refreshToken || '';
  return {
    accessToken,
    refreshToken,
    expiresAt: Date.now() + (Number.isFinite(expiresIn) ? Math.max(0, expiresIn) : 3600) * 1000,
    tokenType: typeof document.token_type === 'string' ? document.token_type : 'Bearer',
    scope: typeof document.scope === 'string' ? document.scope : previous.scope || '',
    updatedAt: new Date().toISOString(),
  };
}

async function readTokens() {
  const doc = await tokenStore.read();
  return doc?.accounts && typeof doc.accounts === 'object' ? doc.accounts : {};
}

export async function getOAuthToken(account) {
  const id = String(account?.id || '');
  if (!id) return null;
  return (await readTokens())[id] || null;
}

export async function hasOAuthToken(account) {
  const entry = await getOAuthToken(account);
  return Boolean(entry && (entry.refreshToken || entry.accessToken));
}

export async function removeOAuthToken(account) {
  const id = String(account?.id || '');
  if (!id) return false;
  let removed = false;
  await tokenStore.update((doc) => {
    const accounts = { ...(doc?.accounts || {}) };
    removed = Boolean(accounts[id]);
    delete accounts[id];
    return { version: VERSION, accounts };
  });
  return removed;
}

/** Build a PKCE authorization-code request; exported for tests and the loopback server. */
export async function createOAuthRequest(account, redirectUri, fetchImpl = fetch) {
  const { config, clientId, clientSecret } = validateOAuthAccount(account);
  const as = oauthServer(config);
  const client = { client_id: clientId };
  const clientAuth = clientSecret ? oauth.ClientSecretPost(clientSecret) : oauth.None();
  const codeVerifier = oauth.generateRandomCodeVerifier();
  const state = oauth.generateRandomState();
  const codeChallenge = await oauth.calculatePKCECodeChallenge(codeVerifier);
  const url = new URL(config.authorization_endpoint);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('scope', config.scope);
  url.searchParams.set('state', state);
  url.searchParams.set('code_challenge', codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  for (const [key, value] of Object.entries(config.extraAuthorizationParams || {})) url.searchParams.set(key, value);
  return { provider: oauthProviderId(account), config, as, client, clientAuth, redirectUri, codeVerifier, state, url: url.toString(), fetchImpl };
}

export async function exchangeOAuthCode(request, callbackUrl, fetchImpl = request.fetchImpl || fetch) {
  const params = oauth.validateAuthResponse(request.as, request.client, new URL(callbackUrl), request.state);
  const response = await oauth.authorizationCodeGrantRequest(
    request.as,
    request.client,
    request.clientAuth,
    params,
    request.redirectUri,
    request.codeVerifier,
    { [oauth.customFetch]: fetchImpl },
  );
  const document = await oauth.processAuthorizationCodeResponse(request.as, request.client, response, { requireIdToken: false });
  return tokenPatchFromResponse(document);
}

/**
 * Return a usable access token for the account, refreshing it when it is near
 * expiry. Concurrent refreshes for one account share a single in-flight request.
 */
export async function getOAuthAccessToken(account, { fetchImpl = fetch } = {}) {
  const { config, clientId, clientSecret } = validateOAuthAccount(account);
  const id = String(account?.id || '');
  if (!id) throw oauthError('OAuth 账号尚未保存');
  const entry = await getOAuthToken(account);
  if (!entry) throw oauthError('尚未完成 OAuth 授权，请在邮箱设置中点击“OAuth 授权”', 'OAUTH_REQUIRED', 401);
  if (entry.accessToken && Number(entry.expiresAt) - Date.now() > TOKEN_MARGIN_MS) return entry.accessToken;
  if (!entry.refreshToken) {
    throw oauthError('OAuth 登录已过期且没有刷新令牌，请重新授权', 'OAUTH_REQUIRED', 401);
  }
  if (refreshing.has(id)) return refreshing.get(id);
  const task = (async () => {
    try {
      const as = oauthServer(config);
      const client = { client_id: clientId };
      const clientAuth = clientSecret ? oauth.ClientSecretPost(clientSecret) : oauth.None();
      const response = await oauth.refreshTokenGrantRequest(as, client, clientAuth, entry.refreshToken, { [oauth.customFetch]: fetchImpl });
      const document = await oauth.processRefreshTokenResponse(as, client, response);
      const next = tokenPatchFromResponse(document, entry);
      await tokenStore.update((doc) => ({
        version: VERSION,
        accounts: { ...(doc?.accounts || {}), [id]: next },
      }));
      return next.accessToken;
    } catch (error) {
      if (error instanceof MailError) throw error;
      throw oauthError(`OAuth 刷新失败：${error?.message || '未知错误'}`, 'OAUTH_ERROR', 401);
    }
  })();
  refreshing.set(id, task);
  try {
    return await task;
  } finally {
    refreshing.delete(id);
  }
}

// ---- local loopback browser flow -------------------------------------------------

function respondHtml(response, status, title, text) {
  const body = `<!doctype html><meta charset="utf-8"><title>${title}</title><style>body{font-family:system-ui;padding:40px;line-height:1.6}code{background:#eee;padding:2px 5px;border-radius:4px}</style><h2>${title}</h2><p>${text}</p>`;
  response.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  response.end(body);
}

function closeFlow(flow, status = 'cancelled', error = '') {
  if (!flow) return;
  if (flow.timer) clearTimeout(flow.timer);
  try { flow.server.close(); } catch { /* already closed */ }
  flow.status = status;
  flow.error = error;
}

export async function startOAuthFlow(account, { fetchImpl = fetch } = {}) {
  const id = String(account?.id || '');
  if (!id) throw oauthError('OAuth 账号尚未保存');
  validateOAuthAccount(account);
  const previous = pendingFlows.get(id);
  if (previous) closeFlow(previous, 'cancelled');
  const server = http.createServer();
  const flow = { status: 'pending', error: '', url: '', createdAt: Date.now(), server, timer: null };
  pendingFlows.set(id, flow);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  }).catch((error) => {
    pendingFlows.delete(id);
    throw oauthError(`无法启动 OAuth 回调服务：${error?.message || '端口错误'}`);
  });
  flow.timer = setTimeout(() => closeFlow(flow, 'error', 'OAuth 授权超时，请重试'), FLOW_TIMEOUT_MS);
  flow.timer.unref?.();
  server.on('request', async (request, response) => {
      try {
        const url = new URL(request.url || '/', 'http://localhost');
        if (url.pathname !== '/oauth/callback') {
          respondHtml(response, 404, 'Not found', 'Invalid callback path.');
          return;
        }
        if (request.method !== 'GET') {
          respondHtml(response, 405, 'Method not allowed', 'Use GET.');
          return;
        }
        if (url.searchParams.get('error')) {
          const text = String(url.searchParams.get('error_description') || url.searchParams.get('error')).slice(0, 300);
          closeFlow(flow, 'error', text);
          respondHtml(response, 400, 'Authorization failed', text);
          return;
        }
        const tokens = await exchangeOAuthCode(flow.request, url.toString(), fetchImpl);
        await tokenStore.update((doc) => ({
          version: VERSION,
          accounts: { ...(doc?.accounts || {}), [id]: { ...tokens, provider: flow.request.provider, email: account.email || '' } },
        }));
        flow.status = 'authorized';
        closeFlow(flow, 'authorized');
        respondHtml(response, 200, 'Authorization complete', 'You can close this window and return to DeepSeek Harness.');
      } catch (error) {
        flow.status = 'error';
        flow.error = error?.message || 'OAuth 授权失败';
        respondHtml(response, 400, 'Authorization failed', flow.error.slice(0, 300));
      }
  });
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  const redirectUri = `http://localhost:${port}/oauth/callback`;
  try {
    flow.request = await createOAuthRequest(account, redirectUri, fetchImpl);
  } catch (error) {
    closeFlow(flow, 'error', error?.message || 'OAuth 配置无效');
    pendingFlows.delete(id);
    throw error;
  }
  flow.url = flow.request.url;
  return { url: flow.url, redirectUri, status: 'pending' };
}

export async function getOAuthFlowStatus(account) {
  const id = String(account?.id || '');
  const flow = id ? pendingFlows.get(id) : null;
  const hasToken = await hasOAuthToken(account);
  if (!flow) return { status: hasToken ? 'authorized' : 'none', hasToken, url: '', error: '' };
  return { status: flow.status, hasToken, url: flow.url || '', error: flow.error || '' };
}

export function cancelOAuthFlow(accountId = '') {
  const key = String(accountId || '');
  const flow = key ? pendingFlows.get(key) : null;
  if (flow) closeFlow(flow, 'cancelled');
  if (key) pendingFlows.delete(key);
}

export function closeOAuthFlows() {
  for (const [id, flow] of pendingFlows) {
    closeFlow(flow, 'cancelled');
    pendingFlows.delete(id);
  }
}
