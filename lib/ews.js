// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin
// Modified 2026-12-21: BccRecipients on send, explicit rejection of attachments, messageId placeholder on read.
// Modified 2026-12-22: structured search restrictions (from/subject/since/until; body search unsupported).
// Modified 2026-12-22: folder management is explicitly unsupported; custom folders rejected on list.
// Modified 2026-12-22: starred API/filter/folder are explicitly unsupported; summaries report isStarred false.
// Modified 2026-12-27: custom Inbox child folders via FindFolder / FolderId; move targets accept those folders.

// EWS client: NTLM handshake plus SOAP calls, implemented in pure Node with no Python or native modules.
import http from 'node:http';
import https from 'node:https';
import { MailError } from './errors.js';
import { ATTACHMENT_ARCHIVE_LIMITS } from './attachments-archive.js';
import { buildNegotiateMessage, buildAuthenticateMessage, parseChallengeMessage, ntlmTimestamp } from './ntlm.js';
import { searchDateBoundary } from './search.js';
import { escapeXml, parseXml, child, children, path, textOf, faultOf } from './xml.js';

const EWS_VERSION = 'Exchange2013_SP1';
const REQUEST_TIMEOUT_MS = 20000;
const MAX_RESPONSE_BYTES = 64 * 1024 * 1024;

const ACTIONS = {
  FindItem: 'http://schemas.microsoft.com/exchange/services/2006/messages/FindItem',
  FindFolder: 'http://schemas.microsoft.com/exchange/services/2006/messages/FindFolder',
  GetItem: 'http://schemas.microsoft.com/exchange/services/2006/messages/GetItem',
  GetFolder: 'http://schemas.microsoft.com/exchange/services/2006/messages/GetFolder',
  CreateItem: 'http://schemas.microsoft.com/exchange/services/2006/messages/CreateItem',
  UpdateItem: 'http://schemas.microsoft.com/exchange/services/2006/messages/UpdateItem',
  GetAttachment: 'http://schemas.microsoft.com/exchange/services/2006/messages/GetAttachment',
  DeleteItem: 'http://schemas.microsoft.com/exchange/services/2006/messages/DeleteItem',
  MoveItem: 'http://schemas.microsoft.com/exchange/services/2006/messages/MoveItem',
  EmptyFolder: 'http://schemas.microsoft.com/exchange/services/2006/messages/EmptyFolder',
};

function soapEnvelope(action, bodyXml) {
  return `<?xml version="1.0" encoding="utf-8"?>
<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"
  xmlns:t="http://schemas.microsoft.com/exchange/services/2006/types"
  xmlns:m="http://schemas.microsoft.com/exchange/services/2006/messages">
  <soap:Header><t:RequestServerVersion Version="${EWS_VERSION}"/></soap:Header>
  <soap:Body>${bodyXml}</soap:Body>
</soap:Envelope>`;
}

function request(agent, endpoint, { authorization, body, action }) {
  return new Promise((resolve, reject) => {
    const url = new URL(endpoint);
    const transport = url.protocol === 'https:' ? https : http;
    const payload = Buffer.isBuffer(body) ? body : Buffer.from(body ?? '', 'utf8');
    const headers = {
      'content-type': 'text/xml; charset=utf-8',
      'content-length': payload.length,
      connection: 'keep-alive',
      accept: 'text/xml, application/xml',
    };
    if (authorization) headers.authorization = authorization;
    if (action) headers.soapaction = `"${action}"`;

    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(value);
    };

    const req = transport.request(
      {
        method: 'POST',
        hostname: url.hostname,
        port: url.port || (url.protocol === 'https:' ? 443 : 80),
        path: `${url.pathname}${url.search}`,
        headers,
        agent,
      },
      (res) => {
        const chunks = [];
        let size = 0;
        res.on('data', (chunk) => {
          size += chunk.length;
          if (size > MAX_RESPONSE_BYTES) {
            res.destroy(new MailError('EWS_HTTP', 'Exchange 响应超过 64 MB，已中止'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => finish(resolve, { status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
        res.on('error', (error) => finish(reject, error));
        res.on('aborted', () => finish(reject, new MailError('EWS_HTTP', 'Exchange 中断了响应')));
      },
    );

    const timer = setTimeout(() => req.destroy(new MailError('EWS_TIMEOUT', '连接 Exchange 超时')), REQUEST_TIMEOUT_MS);
    req.on('error', (error) => finish(reject, error));
    if (payload.length) req.write(payload);
    req.end();
  });
}

function challengeToken(headers) {
  const raw = headers['www-authenticate'];
  const values = Array.isArray(raw) ? raw : raw ? [raw] : [];
  for (const value of values) {
    const match = /(?:^|,)\s*NTLM\s+([A-Za-z0-9+/=]+)/i.exec(String(value));
    if (match) return Buffer.from(match[1], 'base64');
  }
  return null;
}

/**
 * NTLM authenticates the connection, so Type1 and Type3 must travel over the same TCP/TLS socket.
 * We therefore pin maxSockets=1 with keep-alive and force HTTP/1.1, which NTLM requires.
 */
async function authenticatedRequest({ endpoint, account, body, action, insecureTls = false }) {
  const url = new URL(endpoint);
  const secure = url.protocol === 'https:';
  const Agent = secure ? https.Agent : http.Agent;
  const agentOptions = { keepAlive: true, maxSockets: 1, maxFreeSockets: 1 };
  if (secure) {
    agentOptions.ALPNProtocols = ['http/1.1'];
    agentOptions.rejectUnauthorized = !insecureTls;
  }
  const agent = new Agent(agentOptions);
  try {
    const negotiate = await request(agent, endpoint, {
      authorization: `NTLM ${buildNegotiateMessage().toString('base64')}`,
      body: Buffer.alloc(0),
    });
    if (negotiate.status === 200 || negotiate.status === 500) {
      return negotiate;
    }
    const token = challengeToken(negotiate.headers);
    if (negotiate.status !== 401 || !token) {
      throw new MailError('EWS_AUTH', `Exchange 未返回 NTLM 挑战（HTTP ${negotiate.status}）`);
    }
    const challenge = parseChallengeMessage(token);
    const authenticate = buildAuthenticateMessage(challenge, {
      username: account.username,
      password: account.password,
      domain: account.domain,
      workstation: account.workstation || '',
      timestamp: timestampFromTargetInfo(challenge.targetInfo),
    });
    const response = await request(agent, endpoint, {
      authorization: `NTLM ${authenticate.toString('base64')}`,
      body,
      action,
    });
    if (response.status === 401) {
      throw new MailError('EWS_CREDENTIALS', 'Exchange 拒绝了当前凭据，请检查设置页里的账号与密码');
    }
    return response;
  } finally {
    agent.destroy();
  }
}

// Reuse the server-provided AV_TIMESTAMP when present; some Exchange builds reject replays otherwise.
function timestampFromTargetInfo(targetInfo) {
  let offset = 0;
  while (offset + 4 <= targetInfo.length) {
    const id = targetInfo.readUInt16LE(offset);
    const length = targetInfo.readUInt16LE(offset + 2);
    if (id === 0) break;
    if (id === 7 && length === 8) return targetInfo.readBigUInt64LE(offset + 4);
    offset += 4 + length;
  }
  return ntlmTimestamp();
}

function parseSoap(buffer) {
  const document = parseXml(buffer.toString('utf8'));
  const fault = faultOf(document);
  if (fault) throw new MailError('EWS_FAULT', fault);
  return document;
}

function responseMessage(document, name) {
  const body = path(document, 'Envelope', 'Body');
  const response = body ? child(body, `${name}Response`) : null;
  if (!response) throw new MailError('EWS_FAULT', 'Exchange 响应缺少消息体');
  // EWS nests results under ResponseMessages; a few versions answer directly.
  const container = child(response, 'ResponseMessages') || response;
  const message = child(container, `${name}ResponseMessage`);
  if (!message) throw new MailError('EWS_FAULT', 'Exchange 响应缺少消息体');
  return message;
}

function ensureSuccess(messageNode, actionLabel) {
  const responseClass = messageNode?.attrs?.ResponseClass;
  if (responseClass && responseClass !== 'Success') {
    const code = textOf(path(messageNode, 'MessageText')) || `${actionLabel} 失败`;
    throw new MailError('EWS_FAULT', code);
  }
}

function fieldUri(uri) {
  return `<t:FieldURI FieldURI="${uri}"/>`;
}

// Equality restriction used for server-side filters: FieldURI plus FieldURIOrConstant.
function isEqualConst(uri, value) {
  return `<t:IsEqualTo>${fieldUri(uri)}<t:FieldURIOrConstant><t:Constant Value="${value}"/></t:FieldURIOrConstant></t:IsEqualTo>`;
}

// Substring containment restriction used for from/subject/query searches.
function containsConst(uri, value) {
  return `<t:Contains ContainmentMode="Substring" ContainmentComparison="IgnoreCase">${fieldUri(uri)}<t:Constant Value="${escapeXml(value)}"/></t:Contains>`;
}

// Date comparison restriction (GreaterThanOrEqual / LessThan) for received time.
function compareDateConst(operator, uri, value) {
  return `<t:${operator}>${fieldUri(uri)}<t:FieldURIOrConstant><t:Constant Value="${escapeXml(value)}"/></t:FieldURIOrConstant></t:${operator}>`;
}

function mailboxOf(node) {
  return {
    name: textOf(child(node, 'Name')),
    email: textOf(child(node, 'EmailAddress')),
  };
}

function parseAddress(node) {
  const mailbox = path(node, 'Mailbox');
  return mailbox ? mailboxOf(mailbox) : null;
}

function pageNumber(value, fallback, minimum, maximum) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.max(minimum, Math.min(maximum, Math.trunc(number)));
}

function parseMessageSummary(node) {
  const from = parseAddress(child(node, 'From'));
  return {
    id: child(node, 'ItemId')?.attrs?.Id ?? '',
    subject: textOf(child(node, 'Subject')),
    preview: textOf(child(node, 'Preview')),
    receivedAt: textOf(child(node, 'DateTimeReceived')),
    isRead: textOf(child(node, 'IsRead')) === 'true',
    isStarred: false,
    hasAttachments: textOf(child(node, 'HasAttachments')) === 'true',
    from,
  };
}

const FOLDER_IDS = {
  inbox: 'inbox',
  sentitems: 'sentitems',
  drafts: 'drafts',
  deleteditems: 'deleteditems',
};
const FOLDER_KEY_PREFIX = 'ewsfolder:';

// Exchange folder ids are opaque and can contain XML-special characters. The
// plugin's folder key wraps one in a compact, opaque token for API/UI use.
function encodeFolderKey(folderId) {
  return `${FOLDER_KEY_PREFIX}${Buffer.from(String(folderId), 'utf8').toString('base64url')}`;
}

function decodeFolderKey(value) {
  const key = String(value || '');
  if (!key.startsWith(FOLDER_KEY_PREFIX)) return null;
  try {
    const folderId = Buffer.from(key.slice(FOLDER_KEY_PREFIX.length), 'base64url').toString('utf8');
    return folderId || null;
  } catch {
    return null;
  }
}

/** Build the EWS folder reference used by FindItem / MoveItem. */
function folderTargetXml(value) {
  const standard = Object.hasOwn(FOLDER_IDS, value) ? FOLDER_IDS[value] : null;
  if (standard) return `<t:DistinguishedFolderId Id="${standard}"/>`;
  const customId = decodeFolderKey(value);
  if (customId) return `<t:FolderId Id="${escapeXml(customId)}"/>`;
  return '';
}

class ExchangeClient {
  constructor({ endpoint, username, password, domain, insecureTls = false }) {
    this.endpoint = endpoint;
    this.account = { username, password, domain };
    this.insecureTls = insecureTls;
  }

  async call(action, bodyXml) {
    const response = await authenticatedRequest({
      endpoint: this.endpoint,
      account: this.account,
      body: soapEnvelope(action, bodyXml),
      action: ACTIONS[action],
      insecureTls: this.insecureTls,
    });
    if (response.status >= 400 && response.status !== 500) {
      throw new MailError('EWS_HTTP', `Exchange 返回 HTTP ${response.status}`);
    }
    const document = parseSoap(response.body);
    if (response.status === 500) {
      const faultText = faultOf(parseXml(response.body.toString('utf8')));
      if (faultText) throw new MailError('EWS_FAULT', faultText);
    }
    return document;
  }

  async verify() {
    const document = await this.call(
      'GetFolder',
      `<m:GetFolder><m:FolderShape><t:BaseShape>Default</t:BaseShape></m:FolderShape>
        <m:FolderIds><t:DistinguishedFolderId Id="inbox"/></m:FolderIds></m:GetFolder>`,
    );
    const messageNode = responseMessage(document, 'GetFolder');
    ensureSuccess(messageNode, '读取收件箱');
    const folder = path(messageNode, 'Folders', 'Folder');
    return {
      displayName: textOf(child(folder, 'DisplayName')) || '收件箱',
      unreadCount: Number(textOf(child(folder, 'UnreadCount')) || 0),
      totalCount: Number(textOf(child(folder, 'TotalCount')) || 0),
    };
  }

  async listMessages(
    {
      folder = 'inbox',
      offset = 0,
      limit = 30,
      query = '',
      filter = 'all',
      from = '',
      to = '',
      subject = '',
      body = '',
      text = '',
      attachmentName = '',
      since = '',
      until = '',
    } = {},
  ) {
    if (body) {
      throw new MailError('MAIL_UNSUPPORTED', 'Exchange EWS 暂不支持正文搜索', { status: 400 });
    }
    if (text) {
      throw new MailError('MAIL_UNSUPPORTED', 'Exchange EWS 暂不支持全文搜索', { status: 400 });
    }
    if (attachmentName) {
      throw new MailError('MAIL_UNSUPPORTED', 'Exchange EWS 暂不支持附件名搜索', { status: 400 });
    }
    if (to) {
      throw new MailError('MAIL_UNSUPPORTED', 'Exchange EWS 暂不支持收件人搜索', { status: 400 });
    }
    if (folder === 'starred') {
      throw new MailError('MAIL_UNSUPPORTED', 'Exchange (EWS) 暂不支持星标文件夹', { status: 400 });
    }
    if (filter === 'starred') {
      throw new MailError('MAIL_UNSUPPORTED', 'Exchange (EWS) 暂不支持星标筛选', { status: 400 });
    }
    const folderTarget = folderTargetXml(folder);
    if (!folderTarget) throw new MailError('FOLDER_NOT_FOUND', '邮箱中找不到对应的文件夹', { status: 404 });
    const safeOffset = pageNumber(offset, 0, 0, 100000);
    const safeLimit = pageNumber(limit, 30, 1, 100);
    const conditions = [];
    if (query) {
      conditions.push(`<t:Or>
          ${containsConst('item:Subject', query)}
          ${containsConst('message:From', query)}
        </t:Or>`);
    }
    if (from) conditions.push(containsConst('message:From', from));
    if (subject) conditions.push(containsConst('item:Subject', subject));
    const sinceDate = searchDateBoundary(since);
    if (sinceDate) conditions.push(compareDateConst('IsGreaterThanOrEqualTo', 'item:DateTimeReceived', sinceDate.toISOString()));
    const untilDate = searchDateBoundary(until, { until: true });
    if (untilDate) conditions.push(compareDateConst('IsLessThan', 'item:DateTimeReceived', untilDate.toISOString()));
    if (filter === 'unread') conditions.push(isEqualConst('message:IsRead', 'false'));
    if (filter === 'attach') conditions.push(isEqualConst('item:HasAttachments', 'true'));
    const restriction = conditions.length
      ? `<m:Restriction>${conditions.length === 1 ? conditions[0] : `<t:And>${conditions.join('')}</t:And>`}</m:Restriction>`
      : '';
    const document = await this.call(
      'FindItem',
      `<m:FindItem Traversal="Shallow">
        <m:ItemShape><t:BaseShape>IdOnly</t:BaseShape>
          <t:AdditionalProperties>${fieldUri('item:Subject')}${fieldUri('item:DateTimeReceived')}${fieldUri('message:IsRead')}${fieldUri('item:HasAttachments')}${fieldUri('item:Preview')}${fieldUri('message:From')}</t:AdditionalProperties>
        </m:ItemShape>
        <m:IndexedPageItemView MaxEntriesReturned="${safeLimit}" Offset="${safeOffset}" BasePoint="Beginning"/>
        <m:SortOrder><t:FieldOrder Order="Descending">${fieldUri('item:DateTimeReceived')}</t:FieldOrder></m:SortOrder>
        ${restriction}
        <m:ParentFolderIds>${folderTarget}</m:ParentFolderIds>
      </m:FindItem>`,
    );
    const messageNode = responseMessage(document, 'FindItem');
    ensureSuccess(messageNode, '读取邮件列表');
    const root = child(messageNode, 'RootFolder');
    const items = children(path(root, 'Items'), 'Message').map(parseMessageSummary);
    const total = Number(root?.attrs?.TotalItemsInView ?? items.length);
    return { items, total, offset: safeOffset, limit: safeLimit };
  }

  /**
   * Discover selectable child folders directly under the Inbox. These are
   * returned as opaque `ewsfolder:` keys; folder management stays unsupported.
   */
  async listFolders() {
    const document = await this.call(
      'FindFolder',
      `<m:FindFolder Traversal="Shallow">
        <m:FolderShape><t:BaseShape>IdOnly</t:BaseShape>
          <t:AdditionalProperties>${fieldUri('folder:DisplayName')}${fieldUri('folder:TotalCount')}${fieldUri('folder:UnreadCount')}</t:AdditionalProperties>
        </m:FolderShape>
        <m:ParentFolderIds><t:DistinguishedFolderId Id="inbox"/></m:ParentFolderIds>
      </m:FindFolder>`,
    );
    const messageNode = responseMessage(document, 'FindFolder');
    ensureSuccess(messageNode, '读取文件夹');
    const folders = children(path(messageNode, 'RootFolder', 'Folders'), 'Folder')
      .map((node) => {
        const id = child(node, 'FolderId')?.attrs?.Id ?? '';
        const name = textOf(child(node, 'DisplayName'));
        if (!id || !name) return null;
        const key = encodeFolderKey(id);
        return {
          key,
          path: key,
          name,
          unreadCount: Math.max(0, Number(textOf(child(node, 'UnreadCount')) || 0)),
          totalCount: Math.max(0, Number(textOf(child(node, 'TotalCount')) || 0)),
        };
      })
      .filter(Boolean);
    return { folders, delimiter: '/' };
  }

  /** Starring is an IMAP-only MVP feature; EWS stays frozen and never sends a request. */
  async setStarred() {
    throw new MailError('MAIL_UNSUPPORTED', 'Exchange (EWS) 暂不支持星标', { status: 400 });
  }

  async getMessage(id, { inlineImages = false, attachmentUrl = null } = {}) {
    const document = await this.call(
      'GetItem',
      `<m:GetItem>
        <m:ItemShape><t:BaseShape>IdOnly</t:BaseShape><t:BodyType>HTML</t:BodyType>
          <t:AdditionalProperties>${fieldUri('item:Subject')}${fieldUri('item:DateTimeReceived')}${fieldUri('message:IsRead')}${fieldUri('item:HasAttachments')}${fieldUri('message:From')}${fieldUri('message:ToRecipients')}${fieldUri('message:CcRecipients')}${fieldUri('item:Body')}${fieldUri('item:Attachments')}</t:AdditionalProperties>
        </m:ItemShape>
        <m:ItemIds><t:ItemId Id="${escapeXml(id)}"/></m:ItemIds>
      </m:GetItem>`,
    );
    const messageNode = responseMessage(document, 'GetItem');
    ensureSuccess(messageNode, '读取邮件');
    const message = path(messageNode, 'Items', 'Message');
    if (!message) throw new MailError('EWS_NOT_FOUND', '邮件不存在或已被移动');
    const bodyNode = child(message, 'Body');
    const attachments = children(path(message, 'Attachments'), 'FileAttachment').map((node) => ({
      id: child(node, 'AttachmentId')?.attrs?.Id ?? '',
      name: textOf(child(node, 'Name')),
      contentType: textOf(child(node, 'ContentType')),
      size: Number(textOf(child(node, 'Size')) || 0),
      contentId: textOf(child(node, 'ContentId')),
      isInline: textOf(child(node, 'IsInline')) === 'true',
    }));
    const result = {
      ...parseMessageSummary(message),
      messageId: '',
      bodyType: bodyNode?.attrs?.BodyType ?? 'HTML',
      body: bodyNode?.text ?? '',
      to: children(path(message, 'ToRecipients'), 'Mailbox').map(mailboxOf),
      cc: children(path(message, 'CcRecipients'), 'Mailbox').map(mailboxOf),
      attachments: attachments.filter((item) => !item.isInline),
      inlineImages: attachments.filter((item) => item.isInline && /^image\//i.test(item.contentType)).length,
    };
    if (inlineImages) result.body = await this.embedInlineImages(result, attachments, { asUrl: inlineImages === 'url', attachmentUrl });
    return result;
  }

  // Rewrite cid: inline images into loadable sources:
  // - asUrl=true yields the attachment endpoint (small HTML, images load in parallel);
  // - otherwise the bytes are inlined as data: URLs (used by the CLI --inline flag). 2 MB/image, 4 MB total.
  async embedInlineImages(message, attachments, { asUrl = false, attachmentUrl = null } = {}) {
    const inline = attachments.filter((item) => item.isInline && /^image\//i.test(item.contentType) && item.contentId);
    if (!inline.length) return message.body;
    let body = message.body;
    let total = 0;
    for (const file of inline.slice(0, 8)) {
      if (total > 4 * 1024 * 1024) break;
      try {
        let replacement;
        if (asUrl && typeof attachmentUrl === 'function') {
          replacement = attachmentUrl(file);
        } else {
          const content = await this.getAttachment(message.id, file.id);
          if (!content.content.length || content.content.length > 2 * 1024 * 1024) continue;
          total += content.content.length;
          replacement = `data:${content.contentType || file.contentType};base64,${content.content.toString('base64')}`;
        }
        for (const cid of [file.contentId, encodeURIComponent(file.contentId)]) {
          body = body.split(`cid:${cid}`).join(replacement);
        }
      } catch {
        // A single failed image must not break the message body.
      }
    }
    return body;
  }

  async markRead(id, isRead = true) {
    const document = await this.call(
      'UpdateItem',
      `<m:UpdateItem MessageDisposition="SaveOnly" ConflictResolution="AlwaysOverwrite">
        <m:ItemChanges><t:ItemChange><t:ItemId Id="${escapeXml(id)}"/>
          <t:Updates><t:SetItemField>${fieldUri('message:IsRead')}
            <t:Message><t:IsRead>${isRead ? 'true' : 'false'}</t:IsRead></t:Message>
          </t:SetItemField></t:Updates>
        </t:ItemChange></m:ItemChanges>
      </m:UpdateItem>`,
    );
    const messageNode = responseMessage(document, 'UpdateItem');
    ensureSuccess(messageNode, '更新已读状态');
    return true;
  }

  async sendMessage({ to = [], cc = [], bcc = [], subject = '', text = '', html = '', attachments = [] } = {}) {
    if (Array.isArray(attachments) && attachments.length) {
      throw new MailError('MAIL_UNSUPPORTED', 'Exchange/EWS 暂不支持发送附件', { status: 400 });
    }
    const listOf = (value) => (Array.isArray(value) ? value : String(value || '').split(/[,;，；\s]+/));
    const recipients = (value) =>
      listOf(value)
        .filter(Boolean)
        .map((address) => `<t:Mailbox><t:EmailAddress>${escapeXml(address)}</t:EmailAddress></t:Mailbox>`)
        .join('');
    const toXml = recipients(to);
    const ccXml = recipients(cc);
    const bccXml = recipients(bcc);
    if (!toXml && !ccXml && !bccXml) throw new MailError('EWS_INVALID', '缺少收件人');
    const bodyType = html ? 'HTML' : 'Text';
    const bodyValue = html || text;
    const document = await this.call(
      'CreateItem',
      `<m:CreateItem MessageDisposition="SendAndSaveCopy">
        <m:SavedItemFolderId><t:DistinguishedFolderId Id="sentitems"/></m:SavedItemFolderId>
        <m:Items><t:Message>
          <t:Subject>${escapeXml(subject)}</t:Subject>
          <t:Body BodyType="${bodyType}">${escapeXml(bodyValue)}</t:Body>
          ${toXml ? `<t:ToRecipients>${toXml}</t:ToRecipients>` : ''}
          ${ccXml ? `<t:CcRecipients>${ccXml}</t:CcRecipients>` : ''}
          ${bccXml ? `<t:BccRecipients>${bccXml}</t:BccRecipients>` : ''}
        </t:Message></m:Items>
      </m:CreateItem>`,
    );
    const messageNode = responseMessage(document, 'CreateItem');
    ensureSuccess(messageNode, '发送邮件');
    return true;
  }

  folderUnsupported() {
    throw new MailError('MAIL_UNSUPPORTED', 'Exchange (EWS) 暂不支持文件夹管理', { status: 400 });
  }

  async createFolder() {
    return this.folderUnsupported();
  }

  async renameFolder() {
    return this.folderUnsupported();
  }

  async deleteFolder() {
    return this.folderUnsupported();
  }

  async emptyFolder() {
    return this.folderUnsupported();
  }

  // Normal delete uses MoveToDeletedItems so the message really shows up in Deleted Items.
  // Deleting from that folder uses HardDelete (Exchange SoftDelete only moves to the dumpster).
  async deleteMessage(id, { hard = false } = {}) {
    const document = await this.call(
      'DeleteItem',
      `<m:DeleteItem DeleteType="${hard ? 'HardDelete' : 'MoveToDeletedItems'}" SendMeetingCancellations="SendToNone" AffectedTaskOccurrences="AllOccurrences">
        <m:ItemIds><t:ItemId Id="${escapeXml(id)}"/></m:ItemIds>
      </m:DeleteItem>`,
    );
    const messageNode = responseMessage(document, 'DeleteItem');
    ensureSuccess(messageNode, '删除邮件');
    return true;
  }

  /** Move a message to a distinguished folder or a discovered custom Inbox folder. */
  async moveMessage(id, { to = 'inbox' } = {}) {
    const folderTarget = folderTargetXml(to);
    if (!folderTarget) throw new MailError('FOLDER_NOT_FOUND', '邮箱中找不到对应的文件夹', { status: 404 });
    const document = await this.call(
      'MoveItem',
      `<m:MoveItem>
        <m:ToFolderId>${folderTarget}</m:ToFolderId>
        <m:ItemIds><t:ItemId Id="${escapeXml(id)}"/></m:ItemIds>
      </m:MoveItem>`,
    );
    const messageNode = responseMessage(document, 'MoveItem');
    ensureSuccess(messageNode, '移动邮件');
    const moved = path(messageNode, 'Items', 'Message');
    const newId = moved ? child(moved, 'ItemId')?.attrs?.Id || '' : '';
    return { moved: true, rawId: newId, folder: to };
  }

  /** Permanently remove everything in Deleted Items with EWS EmptyFolder. */
  async emptyTrash() {
    const document = await this.call(
      'EmptyFolder',
      `<m:EmptyFolder DeleteType="HardDelete" DeleteSubfolders="false">
        <m:FolderIds><t:DistinguishedFolderId Id="deleteditems"/></m:FolderIds>
      </m:EmptyFolder>`,
    );
    const messageNode = responseMessage(document, 'EmptyFolder');
    ensureSuccess(messageNode, '清空已删除文件夹');
    return true;
  }

  async getAttachment(itemId, attachmentId) {
    const document = await this.call(
      'GetAttachment',
      `<m:GetAttachment><m:AttachmentIds><t:AttachmentId Id="${escapeXml(attachmentId)}"/></m:AttachmentIds></m:GetAttachment>`,
    );
    const messageNode = responseMessage(document, 'GetAttachment');
    ensureSuccess(messageNode, '下载附件');
    const file = path(messageNode, 'Attachments', 'FileAttachment');
    if (!file) throw new MailError('EWS_NOT_FOUND', '附件不存在');
    return {
      name: textOf(child(file, 'Name')) || 'attachment',
      contentType: textOf(child(file, 'ContentType')) || 'application/octet-stream',
      content: Buffer.from(textOf(child(file, 'Content')), 'base64'),
    };
  }

  /**
   * Reuse one message metadata read, then download only its visible files.
   * EWS has no batch-content operation, so GetAttachment remains per file.
   */
  async getAttachments(itemId, { signal } = {}) {
    const message = await this.getMessage(itemId);
    signal?.throwIfAborted();
    const attachments = [];
    let rawBytes = 0;
    for (const file of message.attachments || []) {
      if (attachments.length >= ATTACHMENT_ARCHIVE_LIMITS.maxEntries)
        throw new MailError('ATTACHMENT_ARCHIVE_TOO_LARGE', '附件数量超过打包限制，请分别下载', { status: 413 });
      const content = await this.getAttachment(itemId, file.id);
      signal?.throwIfAborted();
      // Enforce the budget after every file; declared message sizes are not trusted.
      rawBytes += content.content?.length || 0;
      if (rawBytes > ATTACHMENT_ARCHIVE_LIMITS.maxRawBytes)
        throw new MailError('ATTACHMENT_ARCHIVE_TOO_LARGE', '附件合计超过 100 MiB，当前无法一次打包', { status: 413 });
      attachments.push({
        name: content.name || file.name,
        contentType: content.contentType || file.contentType,
        content: content.content,
      });
    }
    return { subject: message.subject || '', attachments };
  }
}

export { ExchangeClient, MailError, FOLDER_IDS, encodeFolderKey, decodeFolderKey };
