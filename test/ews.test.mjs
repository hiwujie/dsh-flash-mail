// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ExchangeClient, MailError, encodeFolderKey, decodeFolderKey } from '../lib/ews.js';
import * as mail from '../lib/mail.js';
import { parseXml } from '../lib/xml.js';

function clientWith(responses) {
  const calls = [];
  const client = new ExchangeClient({ endpoint: 'https://example/EWS/Exchange.asmx', username: 'u', password: 'p', domain: 'D' });
  client.call = async (action, bodyXml) => {
    calls.push({ action, bodyXml });
    const xml = typeof responses[action] === 'function' ? responses[action](bodyXml) : responses[action];
    if (!xml) throw new Error(`未提供 ${action} 的响应`);
    return parseXml(xml);
  };
  client.calls = calls;
  return client;
}

const FIND_ITEM_OK = `<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body>
<m:FindItemResponse xmlns:m="m"><m:ResponseMessages><m:FindItemResponseMessage ResponseClass="Success">
  <m:RootFolder TotalItemsInView="128"><t:Items xmlns:t="t">
    <t:Message>
      <t:ItemId Id="ID-1" ChangeKey="CK-1"/>
      <t:Subject>上线通知</t:Subject>
      <t:Preview>今晚 20:00 发布</t:Preview>
      <t:DateTimeReceived>2026-12-09T07:01:25Z</t:DateTimeReceived>
      <t:IsRead>false</t:IsRead>
      <t:HasAttachments>true</t:HasAttachments>
      <t:From><t:Mailbox><t:Name>张伟</t:Name><t:EmailAddress>zhang.wei@example.com</t:EmailAddress></t:Mailbox></t:From>
    </t:Message>
    <t:Message>
      <t:ItemId Id="ID-2"/>
      <t:Subject>值班安排</t:Subject>
      <t:DateTimeReceived>2026-12-08T02:00:00Z</t:DateTimeReceived>
      <t:IsRead>true</t:IsRead>
      <t:HasAttachments>false</t:HasAttachments>
    </t:Message>
  </t:Items></m:RootFolder>
</m:FindItemResponseMessage></m:ResponseMessages></m:FindItemResponse>
</soap:Body></soap:Envelope>`;

test('FindItem：解析摘要、总数与发件人', async () => {
  const client = clientWith({ FindItem: FIND_ITEM_OK });
  const result = await client.listMessages({ folder: 'inbox', limit: 30 });
  assert.equal(result.total, 128);
  assert.equal(result.items.length, 2);
  assert.deepEqual(result.items[0], {
    id: 'ID-1',
    subject: '上线通知',
    preview: '今晚 20:00 发布',
    receivedAt: '2026-12-09T07:01:25Z',
    isRead: false,
    isStarred: false,
    hasAttachments: true,
    from: { name: '张伟', email: 'zhang.wei@example.com' },
  });
  assert.equal(result.items[1].from, null);
  assert.match(client.calls[0].bodyXml, /DistinguishedFolderId Id="inbox"/);
  assert.match(client.calls[0].bodyXml, /MaxEntriesReturned="30"/);
});

test('FindItem：搜索词被转义，避免注入 SOAP', async () => {
  const client = clientWith({ FindItem: FIND_ITEM_OK });
  await client.listMessages({ query: '<x>"&' });
  const xml = client.calls[0].bodyXml;
  assert.ok(xml.includes('&lt;x&gt;&quot;&amp;'));
  assert.ok(!xml.includes('<t:Constant Value="<x>'));
});

test('FindItem：未读与附件筛选走服务端 Restriction', async () => {
  const client = clientWith({ FindItem: FIND_ITEM_OK });
  await client.listMessages({ filter: 'unread' });
  assert.match(client.calls[0].bodyXml, /<t:IsEqualTo><t:FieldURI FieldURI="message:IsRead"\/><t:FieldURIOrConstant><t:Constant Value="false"\/>/);
  await client.listMessages({ filter: 'attach', query: '发布' });
  assert.match(client.calls[1].bodyXml, /<t:And>/);
  assert.match(client.calls[1].bodyXml, /FieldURI="item:HasAttachments"\/><t:FieldURIOrConstant><t:Constant Value="true"\/>/);
});

test('FindItem：结构化 from/subject/since/until 走 Restriction，正文搜索明确不支持', async () => {
  const client = clientWith({ FindItem: FIND_ITEM_OK });
  await client.listMessages({
    from: 'alice@example.com',
    subject: 'Report <Q4>',
    since: '2026-12-01',
    until: '2026-12-22',
    filter: 'unread',
  });
  const xml = client.calls[0].bodyXml;
  assert.match(xml, /<t:And>/);
  assert.match(
    xml,
    /<t:Contains ContainmentMode="Substring" ContainmentComparison="IgnoreCase"><t:FieldURI FieldURI="message:From"\/><t:Constant Value="alice@example\.com"\/><\/t:Contains>/,
  );
  assert.match(xml, /<t:FieldURI FieldURI="item:Subject"\/><t:Constant Value="Report &lt;Q4&gt;"\/>/);
  assert.match(
    xml,
    /<t:IsGreaterThanOrEqualTo><t:FieldURI FieldURI="item:DateTimeReceived"\/><t:FieldURIOrConstant><t:Constant Value="2026-12-01T00:00:00\.000Z"\/><\/t:FieldURIOrConstant><\/t:IsGreaterThanOrEqualTo>/,
  );
  assert.match(
    xml,
    /<t:IsLessThan><t:FieldURI FieldURI="item:DateTimeReceived"\/><t:FieldURIOrConstant><t:Constant Value="2026-12-23T00:00:00\.000Z"\/><\/t:FieldURIOrConstant><\/t:IsLessThan>/,
  );
  assert.match(xml, /FieldURI="message:IsRead"\/><t:FieldURIOrConstant><t:Constant Value="false"\/>/);

  const callsBefore = client.calls.length;
  await assert.rejects(
    () => client.listMessages({ body: 'total <q>' }),
    (error) => error.code === 'MAIL_UNSUPPORTED' && error.status === 400 && /正文搜索/.test(error.message),
  );
  assert.equal(client.calls.length, callsBefore, 'body search must be rejected before any SOAP request');

  await client.listMessages({ query: '发布', from: 'bob@example.com' });
  const combined = client.calls[client.calls.length - 1].bodyXml;
  assert.match(combined, /<t:And>/);
  assert.match(combined, /<t:Or>/);
  assert.match(combined, /FieldURI="message:From"\/><t:Constant Value="bob@example\.com"\/>/);
});

test('FindItem：分页参数写入 IndexedPageItemView', async () => {
  const client = clientWith({ FindItem: FIND_ITEM_OK });
  await client.listMessages({ offset: 60, limit: 30 });
  assert.match(client.calls[0].bodyXml, /MaxEntriesReturned="30" Offset="60"/);
});

test('FindFolder：发现 Inbox 子文件夹并编码为 ewsfolder 键', async () => {
  const FIND_FOLDER_OK = `<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body>
<m:FindFolderResponse xmlns:m="m"><m:ResponseMessages><m:FindFolderResponseMessage ResponseClass="Success">
  <m:RootFolder TotalItemsInView="2"><t:Folders xmlns:t="t">
    <t:Folder><t:FolderId Id="FOLDER-ID/1"/><t:DisplayName>项目 Alpha</t:DisplayName><t:UnreadCount>3</t:UnreadCount><t:TotalCount>10</t:TotalCount></t:Folder>
    <t:Folder><t:FolderId Id="F-2"/><t:DisplayName>空文件夹</t:DisplayName></t:Folder>
  </t:Folders></m:RootFolder>
</m:FindFolderResponseMessage></m:ResponseMessages></m:FindFolderResponse>
</soap:Body></soap:Envelope>`;
  const client = clientWith({ FindFolder: FIND_FOLDER_OK });
  const result = await client.listFolders();
  const key = encodeFolderKey('FOLDER-ID/1');
  assert.equal(client.calls[0].action, 'FindFolder');
  assert.match(client.calls[0].bodyXml, /DistinguishedFolderId Id="inbox"/);
  assert.match(client.calls[0].bodyXml, /folder:DisplayName/);
  assert.equal(result.delimiter, '/');
  assert.deepEqual(result.folders[0], {
    key,
    path: key,
    name: '项目 Alpha',
    unreadCount: 3,
    totalCount: 10,
  });
  assert.equal(result.folders[1].unreadCount, 0);
  assert.equal(result.folders[1].totalCount, 0);
  assert.deepEqual(decodeFolderKey(key), 'FOLDER-ID/1');
  assert.equal(decodeFolderKey('bogus'), null);
  assert.equal(decodeFolderKey('ewsfolder:'), null);
});

test('文件夹管理：EWS 仍拒绝创建/重命名/删除/清空；自定义文件夹可列读、搜索与移动', async () => {
  const folderKey = encodeFolderKey('CUSTOM & <ID>');
  const MOVE_OK = `<soap:Envelope xmlns:s="s"><s:Body><m:MoveItemResponse xmlns:m="m"><m:ResponseMessages>
    <m:MoveItemResponseMessage ResponseClass="Success"><m:Items><t:Message xmlns:t="t"><t:ItemId Id="NEW-ID" ChangeKey="CK2"/></t:Message></m:Items></m:MoveItemResponseMessage>
  </m:ResponseMessages></m:MoveItemResponse></s:Body></s:Envelope>`;
  const client = clientWith({ FindItem: FIND_ITEM_OK, MoveItem: MOVE_OK });
  for (const method of ['createFolder', 'renameFolder', 'deleteFolder', 'emptyFolder']) {
    await assert.rejects(
      () => client[method]({ name: 'X', path: 'Archive', newName: 'Y' }),
      (error) =>
        error.code === 'MAIL_UNSUPPORTED' &&
        error.status === 400 &&
        error.message === 'Exchange (EWS) 暂不支持文件夹管理',
      method,
    );
  }
  await assert.rejects(
    () => client.listMessages({ folder: 'Archive/2026' }),
    (error) => error.code === 'FOLDER_NOT_FOUND' && error.status === 404,
  );
  await assert.rejects(
    () => client.listMessages({ folder: 'INBOX' }),
    (error) => error.code === 'FOLDER_NOT_FOUND' && error.status === 404,
  );
  assert.equal(client.calls.length, 0, 'unsupported folder operations and rejected folders must not send SOAP requests');

  await client.listMessages({ folder: folderKey, filter: 'attach', query: '发布' });
  assert.equal(client.calls[0].action, 'FindItem');
  assert.match(client.calls[0].bodyXml, /<m:ParentFolderIds><t:FolderId Id="CUSTOM &amp; &lt;ID&gt;"\/><\/m:ParentFolderIds>/);
  assert.doesNotMatch(client.calls[0].bodyXml, /DistinguishedFolderId/);

  const moved = await client.moveMessage('ID-1', { to: folderKey });
  assert.deepEqual(moved, { moved: true, rawId: 'NEW-ID', folder: folderKey });
  assert.equal(client.calls[1].action, 'MoveItem');
  assert.match(client.calls[1].bodyXml, /<m:ToFolderId><t:FolderId Id="CUSTOM &amp; &lt;ID&gt;"\/><\/m:ToFolderId>/);
  await assert.rejects(
    () => client.moveMessage('ID-1', { to: 'Archive' }),
    (error) => error.code === 'FOLDER_NOT_FOUND' && error.status === 404,
  );
  assert.equal(client.calls.length, 2, 'an unknown move target must not send SOAP');

  await client.listMessages({ folder: 'sentitems' });
  assert.match(client.calls[2].bodyXml, /DistinguishedFolderId Id="sentitems"/);
});

test('FindItem：ResponseClass 非 Success 时抛出可读错误', async () => {
  const client = clientWith({
    FindItem: `<s:Envelope xmlns:s="s"><s:Body><m:FindItemResponse xmlns:m="m"><m:ResponseMessages>
      <m:FindItemResponseMessage ResponseClass="Error"><m:MessageText>邮箱不可用</m:MessageText></m:FindItemResponseMessage>
      </m:ResponseMessages></m:FindItemResponse></s:Body></s:Envelope>`,
  });
  await assert.rejects(() => client.listMessages({}), (error) => error instanceof MailError && /邮箱不可用/.test(error.message));
});

test('星标：EWS 的 setStarred/filter/folder 明确返回 MAIL_UNSUPPORTED 且不发 SOAP 请求', async () => {
  const client = clientWith({});
  await assert.rejects(
    () => client.setStarred('ID-1', true),
    (error) =>
      error instanceof MailError &&
      error.code === 'MAIL_UNSUPPORTED' &&
      error.status === 400 &&
      error.message === 'Exchange (EWS) 暂不支持星标',
  );
  await assert.rejects(
    () => client.listMessages({ folder: 'inbox', filter: 'starred' }),
    (error) => error.code === 'MAIL_UNSUPPORTED' && error.status === 400,
  );
  await assert.rejects(
    () => client.listMessages({ folder: 'starred' }),
    (error) => error.code === 'MAIL_UNSUPPORTED' && error.status === 400,
  );
  assert.equal(client.calls.length, 0, 'unsupported star operations must not send requests');
});

test('mail dispatch reports EWS star/filter/folder as MAIL_UNSUPPORTED without any request', async () => {
  const account = {
    id: 'ews-star-1',
    provider: 'exchange',
    kind: 'ews',
    email: 'carol@example.com',
    password: 'exchange-password',
    endpoint: 'https://mail.example.com/EWS/Exchange.asmx',
    username: 'carol',
    domain: 'EXAMPLE',
  };
  await assert.rejects(
    () => mail.setStarred(account, 'any-id', true),
    (error) =>
      error instanceof MailError &&
      error.code === 'MAIL_UNSUPPORTED' &&
      error.status === 400 &&
      error.message === 'Exchange (EWS) 暂不支持星标',
  );
  await assert.rejects(
    () => mail.listMessages(account, { folder: 'inbox', filter: 'starred' }),
    (error) => error.code === 'MAIL_UNSUPPORTED' && error.status === 400,
  );
  await assert.rejects(
    () => mail.listMessages(account, { folder: 'starred' }),
    (error) => error.code === 'MAIL_UNSUPPORTED' && error.status === 400,
  );
});

test('GetItem：解析 HTML 正文、收件人与附件', async () => {
  const client = clientWith({
    GetItem: `<s:Envelope xmlns:s="s"><s:Body><m:GetItemResponse xmlns:m="m"><m:ResponseMessages>
      <m:GetItemResponseMessage ResponseClass="Success"><m:Items><t:Message xmlns:t="t">
        <t:ItemId Id="ID-1"/><t:Subject>上线通知</t:Subject>
        <t:DateTimeReceived>2026-12-09T07:01:25Z</t:DateTimeReceived>
        <t:IsRead>false</t:IsRead><t:HasAttachments>true</t:HasAttachments>
        <t:From><t:Mailbox><t:Name>张伟</t:Name><t:EmailAddress>zhang.wei@example.com</t:EmailAddress></t:Mailbox></t:From>
        <t:ToRecipients><t:Mailbox><t:EmailAddress>me@example.com</t:EmailAddress></t:Mailbox></t:ToRecipients>
        <t:Body BodyType="HTML"><![CDATA[<p>各位好</p><p>今晚发布</p>]]></t:Body>
        <t:Attachments><t:FileAttachment>
          <t:AttachmentId Id="ATT-1"/><t:Name>发布单.md</t:Name><t:Size>12288</t:Size><t:ContentType>text/markdown</t:ContentType>
        </t:FileAttachment></t:Attachments>
      </t:Message></m:Items></m:GetItemResponseMessage>
    </m:ResponseMessages></m:GetItemResponse></m:Body></s:Envelope>`,
  });
  const message = await client.getMessage('ID-1');
  assert.equal(message.bodyType, 'HTML');
  assert.equal(message.messageId, '');
  assert.equal(message.isStarred, false);
  assert.equal(message.body, '<p>各位好</p><p>今晚发布</p>');
  assert.equal(message.to[0].email, 'me@example.com');
  assert.deepEqual(message.attachments.map((item) => item.name), ['发布单.md']);
  assert.match(client.calls[0].bodyXml, /BodyType>HTML</);
  // Exchange omits attachments unless item:Attachments is requested explicitly.
  assert.match(client.calls[0].bodyXml, /FieldURI FieldURI="item:Attachments"/);
});

test('GetFolder：返回未读与总数，用于角标', async () => {
  const client = clientWith({
    GetFolder: `<s:Envelope xmlns:s="s"><s:Body><m:GetFolderResponse xmlns:m="m"><m:ResponseMessages>
      <m:GetFolderResponseMessage ResponseClass="Success"><m:Folders><t:Folder xmlns:t="t">
        <t:DisplayName>收件箱</t:DisplayName><t:UnreadCount>2</t:UnreadCount><t:TotalCount>128</t:TotalCount>
      </t:Folder></m:Folders></m:GetFolderResponseMessage>
    </m:ResponseMessages></m:GetFolderResponse></m:Body></s:Envelope>`,
  });
  const folder = await client.verify();
  assert.deepEqual(folder, { displayName: '收件箱', unreadCount: 2, totalCount: 128 });
});

test('CreateItem：收件人、主题、正文都按 SOAP 转义', async () => {
  const client = clientWith({
    CreateItem: `<s:Envelope xmlns:s="s"><s:Body><m:CreateItemResponse xmlns:m="m"><m:ResponseMessages>
      <m:CreateItemResponseMessage ResponseClass="Success"><m:Items><t:Message xmlns:t="t"><t:ItemId Id="NEW"/></t:Message></m:Items>
      </m:CreateItemResponseMessage></m:ResponseMessages></m:CreateItemResponse></s:Body></s:Envelope>`,
  });
  await client.sendMessage({ to: ['a@example.com'], cc: ['b@example.com'], subject: 'A&B <test>', text: '1 < 2' });
  const xml = client.calls[0].bodyXml;
  assert.match(xml, /MessageDisposition="SendAndSaveCopy"/);
  assert.match(xml, /<t:EmailAddress>a@example.com<\/t:EmailAddress>/);
  assert.match(xml, /A&amp;B &lt;test&gt;/);
  assert.match(xml, /1 &lt; 2/);
});

test('CreateItem：没有收件人直接拒绝，不发请求', async () => {
  const client = clientWith({});
  await assert.rejects(() => client.sendMessage({ to: [], subject: 'x', text: 'y' }), /缺少收件人/);
  assert.equal(client.calls.length, 0);
});

test('CreateItem：BccRecipients 独立发送，支持仅密送，且不混入可见收件人', async () => {
  const ok = `<s:Envelope xmlns:s="s"><s:Body><m:CreateItemResponse xmlns:m="m"><m:ResponseMessages>
    <m:CreateItemResponseMessage ResponseClass="Success"><m:Items><t:Message xmlns:t="t"><t:ItemId Id="NEW"/></t:Message></m:Items>
    </m:CreateItemResponseMessage></m:ResponseMessages></m:CreateItemResponse></s:Body></s:Envelope>`;
  const client = clientWith({ CreateItem: ok });
  await client.sendMessage({
    to: ['a@example.com'],
    cc: ['b@example.com'],
    bcc: ['secret@example.com'],
    subject: 'Hi',
    text: 'Body',
  });
  const xml = client.calls[0].bodyXml;
  assert.match(
    xml,
    /<t:BccRecipients><t:Mailbox><t:EmailAddress>secret@example\.com<\/t:EmailAddress><\/t:Mailbox><\/t:BccRecipients>/,
  );
  const visible = xml.replace(/<t:BccRecipients>[\s\S]*?<\/t:BccRecipients>/, '');
  assert.equal(visible.includes('secret@example.com'), false, 'Bcc recipients must not appear in visible fields');

  await client.sendMessage({ bcc: ['only@example.com'], subject: 'Hi', text: 'Body' });
  const bccOnly = client.calls[1].bodyXml;
  assert.match(bccOnly, /<t:BccRecipients>[\s\S]*only@example\.com/);
  assert.equal(bccOnly.includes('<t:ToRecipients>'), false);
});

test('CreateItem：EWS 不支持附件时返回 MAIL_UNSUPPORTED 且不发请求', async () => {
  const client = clientWith({});
  await assert.rejects(
    () =>
      client.sendMessage({
        to: ['a@example.com'],
        subject: 'x',
        text: 'y',
        attachments: [{ filename: 'a.txt', content: Buffer.from('x'), contentType: 'text/plain' }],
      }),
    (error) => error.code === 'MAIL_UNSUPPORTED' && error.status === 400,
  );
  assert.equal(client.calls.length, 0);
});

test('DeleteItem：普通删除移到「已删除」，--hard 才是彻底删除', async () => {
  const ok = `<s:Envelope xmlns:s="s"><s:Body><m:DeleteItemResponse xmlns:m="m"><m:ResponseMessages>
    <m:DeleteItemResponseMessage ResponseClass="Success"/></m:ResponseMessages></m:DeleteItemResponse></s:Body></s:Envelope>`;
  const client = clientWith({ DeleteItem: ok });
  await client.deleteMessage('ID-1');
  assert.match(client.calls[0].bodyXml, /DeleteType="MoveToDeletedItems"/);
  await client.deleteMessage('ID-1', { hard: true });
  assert.match(client.calls[1].bodyXml, /DeleteType="HardDelete"/);
});

test('内嵌图片：cid 被替换成 data URL，且有体积上限', async () => {
  const client = clientWith({});
  const attachments = [
    { id: 'A1', name: 'logo.png', contentType: 'image/png', size: 100, contentId: 'logo@01D', isInline: true },
    { id: 'A2', name: 'big.png', contentType: 'image/png', size: 5_000_000, contentId: 'big@01D', isInline: true },
  ];
  client.getAttachment = async (_item, id) =>
    id === 'A1'
      ? { name: 'logo.png', contentType: 'image/png', content: Buffer.from('PNGDATA') }
      : { name: 'big.png', contentType: 'image/png', content: Buffer.alloc(3 * 1024 * 1024, 1) };
  const message = { id: 'M1', body: '<p><img src="cid:logo@01D"><img src="cid:big@01D"></p>' };
  const body = await client.embedInlineImages(message, attachments);
  assert.match(body, /src="data:image\/png;base64,[A-Za-z0-9+/=]+"/);
  assert.ok(body.includes('cid:big@01D'), '超过 2MB 的图片保持原样，不撑爆响应');
});

test('UpdateItem：未读转已读', async () => {
  const client = clientWith({
    UpdateItem: `<s:Envelope xmlns:s="s"><s:Body><m:UpdateItemResponse xmlns:m="m"><m:ResponseMessages>
      <m:UpdateItemResponseMessage ResponseClass="Success"><m:Items><t:Message xmlns:t="t"><t:ItemId Id="ID-1"/></t:Message></m:Items>
      </m:UpdateItemResponseMessage></m:ResponseMessages></m:UpdateItemResponse></s:Body></s:Envelope>`,
  });
  assert.equal(await client.markRead('ID-1', true), true);
  assert.match(client.calls[0].bodyXml, /<t:IsRead>true<\/t:IsRead>/);
});


test('分页参数做整数与上下界收敛，避免生成非法 SOAP 属性', async () => {
  const client = clientWith({ FindItem: FIND_ITEM_OK });
  const result = await client.listMessages({ offset: Number.NaN, limit: Number.NaN });
  assert.equal(result.offset, 0);
  assert.equal(result.limit, 30);
  assert.match(client.calls[0].bodyXml, /MaxEntriesReturned="30" Offset="0"/);
  await client.listMessages({ offset: -5, limit: 999 });
  assert.match(client.calls[1].bodyXml, /MaxEntriesReturned="100" Offset="0"/);
});

test('EWS archive reads message metadata once and downloads only the visible files', async () => {
  const client = clientWith({});
  let metadataReads = 0;
  const downloaded = [];
  client.getMessage = async (id) => {
    metadataReads += 1;
    assert.equal(id, 'ID-1');
    return {
      id, subject: '合同', attachments: [
        { id: 'A1', name: '合同.docx', contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
        { id: 'A2', name: '附件.txt', contentType: 'text/plain' },
      ],
    };
  };
  client.getAttachment = async (_id, attachment) => {
    downloaded.push(attachment);
    return attachment === 'A1'
      ? { name: '合同.docx', contentType: 'application/docx', content: Buffer.from([80, 75, 1]) }
      : { name: '附件.txt', contentType: 'text/plain', content: Buffer.from('EWS bytes') };
  };
  const result = await client.getAttachments('ID-1');
  assert.equal(metadataReads, 1);
  assert.deepEqual(downloaded, ['A1', 'A2']);
  assert.equal(result.subject, '合同');
  assert.deepEqual(result.attachments.map((file) => file.content), [Buffer.from([80, 75, 1]), Buffer.from('EWS bytes')]);
});

test('EWS archive cancellation does not start another attachment download', async () => {
  const client = clientWith({});
  const controller = new AbortController();
  const downloaded = [];
  client.getMessage = async () => ({
    id: 'ID-1', subject: 'x', attachments: [
      { id: 'A1', name: 'one.txt', contentType: 'text/plain' },
      { id: 'A2', name: 'two.txt', contentType: 'text/plain' },
    ],
  });
  client.getAttachment = async (_id, attachment) => {
    downloaded.push(attachment);
    controller.abort();
    return { name: 'one.txt', contentType: 'text/plain', content: Buffer.from('one') };
  };
  await assert.rejects(() => client.getAttachments('ID-1', { signal: controller.signal }), (error) => error.name === 'AbortError');
  assert.deepEqual(downloaded, ['A1']);
});
